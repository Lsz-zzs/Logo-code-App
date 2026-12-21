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
const _ = db.command

/** cloud://env.bucket/path → path（用于校验客户端回传 fileId 与票据 cloudPath 一致，P1-10） */
const cloudPathOf = C.cloudPathOf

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

/** 下载完整文件（仅用于 ≤1MB 的同步图片检测），超过上限立即中断 */
function fetchFileBuffer(url, maxBytes) {
  return new Promise((resolve, reject) => {
    const lib = /^http:\/\//.test(url) ? http : https
    const req = lib.get(url, { timeout: 15000 }, (res) => {
      if (res.statusCode !== 200) {
        res.resume()
        reject(new Error(`下载图片失败：${res.statusCode}`))
        return
      }
      const chunks = []
      let size = 0
      res.on('data', (chunk) => {
        size += chunk.length
        if (size > maxBytes) {
          req.destroy(new Error('图片超过同步检测上限'))
          return
        }
        chunks.push(chunk)
      })
      res.on('end', () => resolve(Buffer.concat(chunks)))
      res.on('error', reject)
    })
    req.on('timeout', () => req.destroy(new Error('下载图片超时')))
    req.on('error', reject)
    req.setTimeout(15000)
  })
}

/**
 * P1-6 图片内容安全：
 * 1) ≤1MB 优先同步 imgSecCheck，命中 87014 直接拒绝本次上传（文件删除、票据置 rejected）；
 * 2) 超过上限或同步接口不可用时退回 mediaCheckAsync，状态 pending（有回调时回写，无回调则 24h 降级 unknown）；
 * 3) pending/unknown 图片对管理员列表与导出不可见，仅上传者与“图片复核”通道可见。
 */
async function checkImageMedia(fileId, openid, ext, size) {
  const url = await getTempUrl(fileId)
  if (size > 0 && size <= C.LIMITS.imgSecCheckMaxBytes) {
    try {
      const buffer = await fetchFileBuffer(url, C.LIMITS.imgSecCheckMaxBytes)
      const res = await cloud.openapi.security.imgSecCheck({
        media: { contentType: C.mimeOfExt(ext), value: buffer }
      })
      const code = (res && (res.errCode || res.errcode)) || 0
      return code === 87014 ? 'rejected_risk' : 'pass'
    } catch (err) {
      const code = err && (err.errCode || err.errcode)
      if (code === 87014) return 'rejected_risk'
      console.warn('[fileSvc] 同步图片检测不可用，降级异步+待审：', err && err.message)
    }
  }
  try {
    await cloud.openapi.security.mediaCheckAsync({
      mediaUrl: url,
      mediaType: 2,
      version: 2,
      scene: 1,
      openid
    })
    return 'pending'
  } catch (err) {
    console.warn('[fileSvc] 图片内容安全异步检测调用失败，转为待人工复核：', err && err.message)
    return 'unknown'
  }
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
async function recomputeSubmission(submissionId, options) {
  const opts = options || {}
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
  // 删除附件也算一次版本变更（AC-F-01）：已提交/已截止已提交时版本 +1 并刷新提交时间
  if (opts.bumpVersion && (sub.status === 'submitted' || sub.status === 'submitted_locked')) {
    patch.version = (sub.version || 0) + 1
    patch.submittedAt = new Date(now)
    patch.submittedAtMs = now
    patch.firstSubmittedAt = sub.firstSubmittedAt || new Date(now)
    patch.firstSubmittedAtMs = sub.firstSubmittedAtMs || now
  }
  // P1-B：只要附件变化导致 satisfied 改变，就把 raw status 回写成有效状态，
  // 覆盖 submitted_locked / overdue / revision_expired，避免统计与详情/导出不一致
  const nextStatus = C.nextStatusAfterRecompute(task, sub, satisfied, now)
  if (nextStatus && nextStatus !== sub.status && C.isRecomputableStatus(nextStatus)) {
    patch.status = nextStatus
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
  const submissionId = `${taskId}__${openid}`
  const submission = await C.getDoc(db.collection(C.COLLECTIONS.SUBMISSIONS), submissionId)
  if (!submission) throw new C.AppError(C.ERR.E_FORBIDDEN, '你不在该任务的收集范围内')

  // P0-1：截止后仍在退回修改窗口内时允许开票；其余已截止/超期态才拒绝
  C.assertOperableSubmission(task, submission, now)
  const rule = (task.rules || []).find((item) => item.key === ruleKey)
  if (!rule) throw new C.AppError(C.ERR.E_RULE_VIOLATION, '附件分组不存在')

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
  // P1-10：客户端回传 fileId 的实际云存储路径必须与票据 cloudPath 完全一致
  const actualPath = cloudPathOf(fileId)
  if (!actualPath || actualPath !== String(ticket.cloudPath || '') || actualPath.indexOf(`/${openid}/`) < 0) {
    await markRejected(ticket, 'path_mismatch', '上传路径与票据不一致', fileId)
    throw new C.AppError(C.ERR.E_FORBIDDEN, '上传路径不合法')
  }

  const task = await loadTask(ticket.taskId)
  const rule = (task.rules || []).find((item) => item.key === ticket.ruleKey)
  if (!rule) throw new C.AppError(C.ERR.E_RULE_VIOLATION, '附件分组不存在')

  // P1-02：票据只在开票时校验一次，确认时可能已截止/作废/修改超期（TTL 2h），
  // 必须用状态机重新判定；不可操作则清理已上传对象并拒绝写入 active。
  const current = await C.getDoc(db.collection(C.COLLECTIONS.SUBMISSIONS), ticket.submissionId)
  if (!current) {
    await markRejected(ticket, 'not_found', '提交记录不存在', fileId)
    throw new C.AppError(C.ERR.E_NOT_FOUND, '提交记录不存在')
  }
  try {
    C.assertOperableSubmission(task, current, Date.now())
  } catch (err) {
    const reason = (err.detail && err.detail.reason) || 'deadline_passed'
    await markRejected(ticket, reason, err.message, fileId)
    throw err
  }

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
    mediaCheck = await checkImageMedia(fileId, openid, ext, realSize)
    if (mediaCheck === 'rejected_risk') {
      await markRejected(ticket, 'media_risk', '图片内容存在风险，请重新上传', fileId)
      throw new C.AppError(C.ERR.E_CONTENT_RISK, '图片内容存在风险，请重新上传')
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
  if (!submission) throw new C.AppError(C.ERR.E_NOT_FOUND, '提交记录不存在')
  // P0-1：与上传/提交共用同一判定，截止后的退回修改窗口内允许删除
  C.assertOperableSubmission(task, submission, now)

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
  // AC-F-01：删除已提交附件同样产生新版本并刷新提交时间
  const updated = await recomputeSubmission(file.submissionId, { bumpVersion: true })
  return C.success(
    {
      submission: updated
        ? {
            status: updated.status,
            version: updated.version || 0,
            fileCount: updated.fileCount,
            ruleCounts: updated.ruleCounts,
            satisfied: updated.satisfied,
            submittedAt: updated.submittedAtMs ? C.formatDateTime(updated.submittedAtMs) : ''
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
  // Y4：统一走 media.js 口径；管理员可见待审文件并带状态，与提交详情一致
  const files = (res.data || []).map((file) =>
    Object.assign(
      {
        id: file._id,
        ruleKey: file.ruleKey,
        fileName: file.fileName,
        fileId: file.fileId,
        size: file.size,
        sizeText: C.formatSize(file.size),
        ext: file.ext,
        uploadedAt: file.uploadedAt ? C.formatDateTime(file.uploadedAt) : ''
      },
      C.decorateFile(file)
    )
  )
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
  // Y4：统一走 media.js 口径；未出检测结果的图片仅上传者或显式复核通道可看
  const reviewPurpose = role === 'admin' && payload.purpose === 'media_review'
  if (C.isReviewNeeded(file) && file.userId !== openid && !reviewPurpose) {
    throw new C.AppError(C.ERR.E_FORBIDDEN, '图片待审核，暂不可查看')
  }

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
      // P2-17/P2-8：与云存储临时链接 2 小时有效期一致；expireAt 与 exportSvc 统一为字符串并附毫秒值
      expireAt: C.formatDateTime(Date.now() + C.LIMITS.tempUrlTtlMs),
      expireAtMs: Date.now() + C.LIMITS.tempUrlTtlMs,
      linkExpireAt: C.formatDateTime(Date.now() + C.LIMITS.tempUrlTtlMs),
      fileName: file.fileName,
      ext: file.ext,
      mime: file.mime || C.mimeOfExt(file.ext)
    },
    traceId
  )
}

/** 人工复核：列出待复核图片（P1-6：异步检测无回调时的人工兜底入口） */
async function listMediaPending(ctx, payload) {
  const taskId = payload.taskId
  if (!taskId) throw new C.AppError(C.ERR.E_RULE_VIOLATION, '缺少 taskId')
  const res = await db
    .collection(C.COLLECTIONS.SUBMISSION_FILES)
    .where({ taskId, status: 'active', mediaCheck: _.in(['pending', 'unknown']) })
    .orderBy('uploadedAtMs', 'asc')
    .limit(50)
    .get()
  const files = res.data || []
  const submissionIds = Array.from(new Set(files.map((file) => file.submissionId)))
  const nameMap = {}
  for (const group of C.chunk(submissionIds, 20)) {
    // eslint-disable-next-line no-await-in-loop
    const subs = await db.collection(C.COLLECTIONS.SUBMISSIONS).where({ _id: _.in(group) }).get()
    ;(subs.data || []).forEach((sub) => {
      nameMap[sub._id] = (sub.userSnapshot && sub.userSnapshot.name) || ''
    })
  }
  return C.success({
    items: files.map((file) => ({
      id: file._id,
      taskId: file.taskId,
      userId: file.userId,
      userName: nameMap[file.submissionId] || '',
      fileName: file.fileName,
      fileId: file.fileId,
      ruleKey: file.ruleKey,
      mediaCheck: file.mediaCheck || 'unknown',
      sizeText: C.formatSize(file.size),
      uploadedAt: file.uploadedAt ? C.formatDateTime(file.uploadedAt) : ''
    }))
  })
}

/** 人工复核结论：passed 通过 / rejected 下架并重算提交（P1-6） */
async function reviewMedia(ctx, payload, traceId) {
  const id = payload.fileId
  if (!id) throw new C.AppError(C.ERR.E_RULE_VIOLATION, '缺少 fileId')
  const result = payload.result === 'rejected' ? 'rejected' : 'passed'
  const file = await C.getDoc(db.collection(C.COLLECTIONS.SUBMISSION_FILES), id)
  if (!file) throw new C.AppError(C.ERR.E_NOT_FOUND, '文件不存在')
  if (file.status !== 'active') throw new C.AppError(C.ERR.E_CONFLICT, '该文件已处理')
  if (file.mediaCheck !== 'pending' && file.mediaCheck !== 'unknown') {
    throw new C.AppError(C.ERR.E_TASK_STATE, '该文件无需复核')
  }
  const now = Date.now()
  const patch = {
    mediaCheck: result,
    mediaReviewedBy: ctx.openid,
    mediaReviewedByName: ctx.user.name || '',
    mediaReviewedAt: new Date(now),
    mediaReviewedAtMs: now,
    updatedAt: new Date(now),
    updatedAtMs: now
  }
  if (result === 'rejected') {
    patch.status = 'rejected'
    patch.rejectCode = 'media_risk'
    patch.rejectMsg = '图片内容存在风险，请重新上传'
  }
  await db.collection(C.COLLECTIONS.SUBMISSION_FILES).doc(id).update({ data: patch })
  const submission = result === 'rejected' ? await recomputeSubmission(file.submissionId, { bumpVersion: true }) : null
  await C.writeAudit(db, {
    operatorId: ctx.openid,
    operatorName: ctx.user.name || '',
    action: 'media_review',
    targetType: 'submission_file',
    targetId: id,
    detail: { taskId: file.taskId, ownerId: file.userId, result },
    traceId
  })
  return C.success(
    {
      fileId: id,
      mediaCheck: result,
      submission: submission
        ? {
            status: submission.status,
            version: submission.version || 0,
            fileCount: submission.fileCount,
            satisfied: submission.satisfied
          }
        : null
    },
    traceId
  )
}

exports.main = async function main(event) {
  const traceId = C.newTraceId()
  try {
    const { OPENID } = cloud.getWXContext()
    if (!OPENID) throw new C.AppError(C.ERR.E_AUTH_REQUIRED)
    const config = await C.loadAppConfig(db)
    // P1-7：角色以 adminWhitelist 实时判定，users.role 仅作展示缓存
    const actor = await C.resolveActor(db, OPENID, config)
    const user = actor.user
    C.assertProfile(user)
    const role = actor.role
    const action = (event && event.action) || ''
    C.assertActionAllowed('fileSvc', action, role)
    const payload = (event && event.payload) || {}
    const ctx = { openid: OPENID, user, role, config, displayName: user.name || '' }

    if (action === 'createUploadTicket') return await createUploadTicket(ctx, payload)
    if (action === 'confirmUpload') return await confirmUpload(ctx, payload)
    if (action === 'deleteFile') return await deleteFile(ctx, payload)
    if (action === 'listFiles') return await listFiles(ctx, payload)
    if (action === 'getFileUrl') return await getFileUrl(ctx, payload, traceId)
    if (action === 'listMediaPending') return await listMediaPending(ctx, payload)
    if (action === 'reviewMedia') return await reviewMedia(ctx, payload, traceId)
    throw new C.AppError(C.ERR.E_UNKNOWN_ACTION)
  } catch (err) {
    return C.failure(err, traceId)
  }
}
