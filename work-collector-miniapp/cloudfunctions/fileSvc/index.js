'use strict'

/**
 * 云函数 fileSvc：附件两阶段直传（开票据 → 客户端 uploadFile → confirmUpload 校验）、删除、取链接。
 * 服务端为唯一可信校验层：真实大小、魔数、扩展名、数量、命名、归属（架构 4.3 / 5.3）。
 */
const https = require('https')
const http = require('http')
const cloud = require('wx-server-sdk')
const C = require('@collector/common')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()

function randomId(len) {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789'
  let out = ''
  for (let i = 0; i < (len || 6); i += 1) {
    out += chars[Math.floor(Math.random() * chars.length)]
  }
  return out
}

/** 取临时链接后读取文件头与前 64 字节，同时拿到真实大小（Range 请求） */
function fetchFileHead(url) {
  return new Promise((resolve, reject) => {
    const lib = /^http:\/\//.test(url) ? http : https
    const req = lib.get(
      url,
      { headers: { Range: 'bytes=0-63' }, timeout: 10000 },
      (res) => {
        const chunks = []
        let received = 0
        let settled = false
        const finish = () => {
          if (settled) return
          settled = true
          let size = Number(res.headers['content-length']) || 0
          const range = String(res.headers['content-range'] || '')
          const match = /\/(\d+)$/.exec(range)
          if (match) size = Number(match[1])
          resolve({
            statusCode: res.statusCode,
            size,
            contentType: String(res.headers['content-type'] || ''),
            bytes: Buffer.concat(chunks).slice(0, 64)
          })
          req.destroy()
        }
        res.on('data', (chunk) => {
          if (received < 64) {
            chunks.push(chunk)
            received += chunk.length
          }
          if (received >= 64) finish()
        })
        res.on('end', finish)
        res.on('error', (error) => {
          if (!settled) reject(error)
        })
      }
    )
    req.on('timeout', () => req.destroy(new Error('读取文件头超时')))
    req.on('error', reject)
    req.setTimeout(10000)
  })
}

async function getTempUrl(fileId) {
  const res = await cloud.getTempFileURL({ fileList: [fileId] })
  const item = res && res.fileList && res.fileList[0]
  if (!item || !item.tempFileURL) throw new C.AppError(C.ERR.E_NOT_FOUND, '文件不可访问')
  return item.tempFileURL
}

async function loadTask(taskId) {
  const task = await C.getDoc(db.collection(C.COLLECTIONS.TASKS), taskId)
  if (!task) throw new C.AppError(C.ERR.E_NOT_FOUND)
  return task
}

async function countFiles(submissionId, status) {
  const res = await db
    .collection(C.COLLECTIONS.SUBMISSION_FILES)
    .where({ submissionId, status })
    .count()
  return (res && res.total) || 0
}

async function countRuleFiles(submissionId, ruleKey, status) {
  const res = await db
    .collection(C.COLLECTIONS.SUBMISSION_FILES)
    .where({ submissionId, ruleKey, status })
    .count()
  return (res && res.total) || 0
}

/** 重算 submission 的 fileCount / ruleCounts / satisfied；不满足必填且原为已提交则回退 pending */
async function recomputeSubmission(submissionId) {
  const sub = await C.getDoc(db.collection(C.COLLECTIONS.SUBMISSIONS), submissionId)
  if (!sub) return null
  const res = await db
    .collection(C.COLLECTIONS.SUBMISSION_FILES)
    .where({ submissionId, status: 'active' })
    .limit(100)
    .get()
  const files = res.data || []
  const counts = {}
  files.forEach((file) => {
    counts[file.ruleKey] = (counts[file.ruleKey] || 0) + 1
  })
  const task = await C.getDoc(db.collection(C.COLLECTIONS.TASKS), sub.taskId)
  const satisfied = task ? C.isSatisfied(task.rules || [], counts) : false
  const now = Date.now()
  const patch = {
    ruleCounts: counts,
    fileCount: files.length,
    satisfied,
    updatedAt: new Date(now),
    updatedAtMs: now
  }
  if (!satisfied && sub.status === 'submitted') {
    patch.status = 'pending'
  }
  await db.collection(C.COLLECTIONS.SUBMISSIONS).doc(submissionId).update({ data: patch })
  return Object.assign({}, sub, patch)
}

async function createUploadTicket(ctx, payload) {
  const { openid, user, config } = ctx
  const taskId = payload.taskId
  const ruleKey = payload.ruleKey
  const fileName = String(payload.fileName || '').trim()
  const size = Number(payload.size) || 0
  if (!taskId || !ruleKey || !fileName) throw new C.AppError(C.ERR.E_RULE_VIOLATION, '缺少必要参数')
  if (fileName.length > C.LIMITS.fileNameMaxLength) {
    throw new C.AppError(C.ERR.E_FILE_NAME, '文件名不能超过 100 字')
  }

  const task = await loadTask(taskId)
  const now = Date.now()
  if (task.status !== 'published' || C.isTaskClosed(task, now)) {
    throw new C.AppError(
      C.ERR.E_DEADLINE_PASSED,
      `该任务已于 ${C.formatDateTime(task.deadlineMs)} 截止，无法再提交，如需补交请联系管理员`
    )
  }
  const rule = (task.rules || []).find((item) => item.key === ruleKey)
  if (!rule) throw new C.AppError(C.ERR.E_RULE_VIOLATION, '附件分组不存在')

  const submissionId = `${taskId}__${openid}`
  const submission = await C.getDoc(db.collection(C.COLLECTIONS.SUBMISSIONS), submissionId)
  if (!submission) throw new C.AppError(C.ERR.E_FORBIDDEN, '你不在该任务的收集范围内')

  const activeCount = await countRuleFiles(submissionId, ruleKey, 'active')
  const uploadingCount = await countRuleFiles(submissionId, ruleKey, 'uploading')
  const totalActive = await countFiles(submissionId, 'active')
  const totalUploading = await countFiles(submissionId, 'uploading')

  const check = C.validateFileAgainstRule({
    fileName,
    sizeBytes: size,
    rule,
    user,
    nowMs: now,
    activeCount,
    uploadingCount,
    totalCount: totalActive + totalUploading
  })
  if (!check.ok) throw new C.AppError(check.code, check.message, { example: rule.naming && rule.naming.example })

  const ext = C.normalizeExt(fileName)
  const env = (config && config.env) || 'test'
  const cloudPath = `attachments/${env}/${taskId}/${openid}/${ruleKey}/${now}-${randomId(6)}.${ext}`
  const ticketId = `f_${taskId}_${now}_${randomId(8)}`
  const ttl = C.LIMITS.uploadTicketTtlMs

  await C.addIfAbsent(db.collection(C.COLLECTIONS.SUBMISSION_FILES), {
    _id: ticketId,
    submissionId,
    taskId,
    userId: openid,
    ruleKey,
    fileName,
    cloudPath,
    fileId: '',
    size: size,
    ext,
    mime: C.mimeOfExt(ext),
    magicOk: false,
    status: 'uploading',
    mediaCheck: 'pending',
    ticketExpireAt: new Date(now + ttl),
    ticketExpireAtMs: now + ttl,
    createdAt: new Date(now),
    createdAtMs: now,
    updatedAt: new Date(now),
    updatedAtMs: now
  })

  return C.success({
    ticketId,
    cloudPath,
    expireAt: now + ttl,
    ruleKey,
    ext,
    serverTime: now
  })
}

async function markRejected(ticket, code, message, fileId) {
  const now = Date.now()
  try {
    if (fileId) await cloud.deleteFile({ fileList: [fileId] })
  } catch (err) {
    console.warn('[fileSvc] 删除非法文件失败', err && err.message)
  }
  await db
    .collection(C.COLLECTIONS.SUBMISSION_FILES)
    .doc(ticket._id)
    .update({
      data: {
        status: 'rejected',
        rejectCode: code,
        rejectMsg: message,
        fileId: fileId || ticket.fileId || '',
        updatedAt: new Date(now),
        updatedAtMs: now
      }
    })
}

async function confirmUpload(ctx, payload) {
  const { openid, user } = ctx
  const ticketId = payload.ticketId
  const fileId = payload.fileId
  if (!ticketId || !fileId) throw new C.AppError(C.ERR.E_RULE_VIOLATION, '缺少必要参数')

  const ticket = await C.getDoc(db.collection(C.COLLECTIONS.SUBMISSION_FILES), ticketId)
  if (!ticket || ticket.userId !== openid) throw new C.AppError(C.ERR.E_NOT_FOUND, '上传票据不存在')
  if (ticket.status !== 'uploading') throw new C.AppError(C.ERR.E_CONFLICT, '该文件已处理')
  if (ticket.ticketExpireAtMs && Date.now() > ticket.ticketExpireAtMs) {
    await markRejected(ticket, 'ticket_expired', '上传凭证已过期，请重新上传', fileId)
    throw new C.AppError(C.ERR.E_FILE_TYPE, '上传凭证已过期，请重新上传')
  }
  if (String(ticket.cloudPath || '').indexOf(`/${openid}/`) < 0) {
    await markRejected(ticket, 'path_mismatch', '上传路径不合法', fileId)
    throw new C.AppError(C.ERR.E_FORBIDDEN, '上传路径不合法')
  }

  const task = await loadTask(ticket.taskId)
  const rule = (task.rules || []).find((item) => item.key === ticket.ruleKey)
  if (!rule) throw new C.AppError(C.ERR.E_RULE_VIOLATION, '附件分组不存在')

  let head
  try {
    const url = await getTempUrl(fileId)
    head = await fetchFileHead(url)
  } catch (err) {
    // 读取文件头失败时降级为“扩展名 + 声明大小”，并标记 magicOk=false（架构 R3）
    console.warn('[fileSvc] 读取文件头失败，降级校验：', err && err.message)
    head = { size: Number(payload.size) || ticket.size, bytes: Buffer.alloc(0), contentType: '' }
  }

  const realSize = Number(head.size) || 0
  const ext = C.normalizeExt(ticket.fileName)
  const sizeCheck = C.validateFileSize(realSize, rule.maxSizeMB)
  if (!sizeCheck.ok) {
    await markRejected(ticket, sizeCheck.code, sizeCheck.message, fileId)
    throw new C.AppError(sizeCheck.code, sizeCheck.message)
  }
  const extCheck = C.validateFileExt(ticket.fileName, rule)
  if (!extCheck.ok) {
    await markRejected(ticket, extCheck.code, extCheck.message, fileId)
    throw new C.AppError(extCheck.code, extCheck.message)
  }
  const magic = C.checkMagic(head.bytes, ext)
  if (magic === 'mismatch') {
    const message = '文件不合法，请重新选择'
    await markRejected(ticket, 'E_FILE_TYPE', message, fileId)
    throw new C.AppError(C.ERR.E_FILE_TYPE, message)
  }
  const nameCheck = C.validateFileName(ticket.fileName, rule.naming, user, Date.now())
  if (!nameCheck.ok) {
    await markRejected(ticket, nameCheck.code, nameCheck.message, fileId)
    throw new C.AppError(nameCheck.code, nameCheck.message)
  }

  const now = Date.now()
  let mediaCheck = 'pass'
  if (rule.fileType === 'image') {
    mediaCheck = 'pending'
    try {
      const url = await getTempUrl(fileId)
      await cloud.openapi.security.mediaCheckAsync({
        mediaUrl: url,
        mediaType: 2,
        version: 2,
        scene: 1,
        openid
      })
    } catch (err) {
      console.warn('[fileSvc] 图片内容安全异步检测调用失败，标记待复核：', err && err.message)
    }
  }

  await db
    .collection(C.COLLECTIONS.SUBMISSION_FILES)
    .doc(ticketId)
    .update({
      data: {
        status: 'active',
        fileId,
        size: realSize,
        ext,
        mime: C.mimeOfExt(ext),
        magicOk: magic === 'ok',
        mediaCheck,
        uploadedAt: new Date(now),
        uploadedAtMs: now,
        updatedAt: new Date(now),
        updatedAtMs: now
      }
    })

  const submission = await recomputeSubmission(ticket.submissionId)
  return C.success(
    {
      file: {
        id: ticketId,
        ruleKey: ticket.ruleKey,
        fileName: ticket.fileName,
        fileId,
        size: realSize,
        sizeText: C.formatSize(realSize),
        ext,
        mediaCheck
      },
      submission: submission
        ? {
            fileCount: submission.fileCount,
            ruleCounts: submission.ruleCounts,
            satisfied: submission.satisfied,
            status: submission.status
          }
        : null,
      serverTime: now
    },
    undefined
  )
}

async function deleteFile(ctx, payload) {
  const { openid } = ctx
  const id = payload.fileId
  if (!id) throw new C.AppError(C.ERR.E_RULE_VIOLATION, '缺少 fileId')
  let file = await C.getDoc(db.collection(C.COLLECTIONS.SUBMISSION_FILES), id)
  if (!file) {
    const res = await db
      .collection(C.COLLECTIONS.SUBMISSION_FILES)
      .where({ fileId: id, userId: openid })
      .limit(1)
      .get()
    file = (res.data || [])[0] || null
  }
  if (!file || file.userId !== openid) throw new C.AppError(C.ERR.E_NOT_FOUND, '文件不存在')
  if (file.status !== 'active') throw new C.AppError(C.ERR.E_CONFLICT, '该文件已删除')

  const task = await loadTask(file.taskId)
  const now = Date.now()
  const submission = await C.getDoc(db.collection(C.COLLECTIONS.SUBMISSIONS), file.submissionId)
  const inRevisionWindow =
    submission &&
    submission.status === 'need_revision' &&
    submission.revisionDeadlineMs &&
    now < submission.revisionDeadlineMs
  if (!inRevisionWindow && (task.status !== 'published' || C.isTaskClosed(task, now))) {
    throw new C.AppError(
      C.ERR.E_DEADLINE_PASSED,
      `该任务已于 ${C.formatDateTime(task.deadlineMs)} 截止，无法再修改，如需补交请联系管理员`
    )
  }

  await db
    .collection(C.COLLECTIONS.SUBMISSION_FILES)
    .doc(file._id)
    .update({
      data: {
        status: 'deleted',
        deletedAt: new Date(now),
        deletedAtMs: now,
        updatedAt: new Date(now),
        updatedAtMs: now
      }
    })
  const updated = await recomputeSubmission(file.submissionId)
  return C.success(
    {
      submission: updated
        ? {
            status: updated.status,
            fileCount: updated.fileCount,
            ruleCounts: updated.ruleCounts,
            satisfied: updated.satisfied
          }
        : null,
      serverTime: now
    },
    undefined
  )
}

async function listFiles(ctx, payload) {
  const { openid, role } = ctx
  const taskId = payload.taskId
  const userId = payload.userId || openid
  if (!taskId) throw new C.AppError(C.ERR.E_RULE_VIOLATION, '缺少 taskId')
  if (userId !== openid && role !== 'admin') throw new C.AppError(C.ERR.E_FORBIDDEN)

  const submissionId = `${taskId}__${userId}`
  const res = await db
    .collection(C.COLLECTIONS.SUBMISSION_FILES)
    .where({ submissionId, status: 'active' })
    .orderBy('uploadedAtMs', 'asc')
    .limit(100)
    .get()
  const files = (res.data || []).map((file) => ({
    id: file._id,
    ruleKey: file.ruleKey,
    fileName: file.fileName,
    fileId: file.fileId,
    size: file.size,
    sizeText: C.formatSize(file.size),
    ext: file.ext,
    mediaCheck: file.mediaCheck || 'pass',
    uploadedAt: file.uploadedAt ? C.formatDateTime(file.uploadedAt) : ''
  }))
  return C.success({ files })
}

async function getFileUrl(ctx, payload, traceId) {
  const { openid, role, displayName } = ctx
  const id = payload.fileId
  if (!id) throw new C.AppError(C.ERR.E_RULE_VIOLATION, '缺少 fileId')
  let file = await C.getDoc(db.collection(C.COLLECTIONS.SUBMISSION_FILES), id)
  if (!file) {
    const res = await db
      .collection(C.COLLECTIONS.SUBMISSION_FILES)
      .where({ fileId: id })
      .limit(1)
      .get()
    file = (res.data || [])[0] || null
  }
  if (!file || file.status !== 'active') throw new C.AppError(C.ERR.E_NOT_FOUND, '文件不存在')
  if (file.userId !== openid && role !== 'admin') throw new C.AppError(C.ERR.E_FORBIDDEN)

  const url = await getTempUrl(file.fileId || id)
  if (role === 'admin' && file.userId !== openid) {
    await C.writeAudit(db, {
      operatorId: openid,
      operatorName: displayName,
      action: 'file_download',
      targetType: 'submission_file',
      targetId: file._id,
      detail: { taskId: file.taskId, ownerId: file.userId, purpose: payload.purpose || 'download' },
      traceId
    })
  }
  return C.success(
    {
      url,
      expireAt: Date.now() + 24 * 3600 * 1000,
      fileName: file.fileName,
      ext: file.ext,
      mime: file.mime || C.mimeOfExt(file.ext)
    },
    traceId
  )
}

exports.main = async function main(event) {
  const traceId = C.newTraceId()
  try {
    const { OPENID } = cloud.getWXContext()
    if (!OPENID) throw new C.AppError(C.ERR.E_AUTH_REQUIRED)
    const user = await C.loadUser(db, OPENID)
    C.assertActive(user)
    C.assertProfile(user)
    const config = await C.loadAppConfig(db)
    const role = C.roleOf(user)
    const action = (event && event.action) || ''
    C.assertActionAllowed('fileSvc', action, role)
    const payload = (event && event.payload) || {}
    const ctx = { openid: OPENID, user, role, config, displayName: user.name || '' }

    if (action === 'createUploadTicket') return await createUploadTicket(ctx, payload)
    if (action === 'confirmUpload') return await confirmUpload(ctx, payload)
    if (action === 'deleteFile') return await deleteFile(ctx, payload)
    if (action === 'listFiles') return await listFiles(ctx, payload)
    if (action === 'getFileUrl') return await getFileUrl(ctx, payload, traceId)
    throw new C.AppError(C.ERR.E_UNKNOWN_ACTION)
  } catch (err) {
    return C.failure(err, traceId)
  }
}
