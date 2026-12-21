'use strict'

/**
 * 云函数 exportSvc：ExcelJS 生成 xlsx（csv 兜底）→ 云存储 → 前端轮询 get 后下载转发。
 * create 内同步完成生成，get 供前端 1s 轮询（架构 4.10）。
 */
const cloud = require('wx-server-sdk')
const ExcelJS = require('exceljs')
const C = require('@collector/common')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command
const COLL = C.COLLECTIONS
/** 超过该时长仍为 processing 视为僵死（进程被超时杀死时 catch 不会执行） */
const EXPORT_STALE_MS = C.LIMITS.exportStaleMs

async function loadTask(taskId) {
  const task = await C.getDoc(db.collection(COLL.TASKS), taskId)
  if (!task) throw new C.AppError(C.ERR.E_NOT_FOUND)
  return task
}

async function scanSubmissions(taskId) {
  const scan = await C.pagedScan({
    pageSize: 100,
    maxScan: C.LIMITS.maxExportRows,
    fetchPage: async (cursor, limit) => {
      // P0-2：复合游标，避免同毫秒行被 _.gt 跳过
      const where = C.cursorWhere(_, { taskId }, cursor, 'updatedAtMs', 'asc')
      const res = await db
        .collection(COLL.SUBMISSIONS)
        .where(where)
        .orderBy('updatedAtMs', 'asc')
        .orderBy('_id', 'asc')
        .limit(limit)
        .get()
      const rows = res.data || []
      const last = rows[rows.length - 1]
      return { items: rows, nextCursor: rows.length === limit && last ? C.compositeCursor(last, 'updatedAtMs') : null }
    }
  })
  return scan.items
}

async function scanFiles(taskId) {
  const map = {}
  const scan = await C.pagedScan({
    pageSize: 100,
    // P2-1：2000 人 × 30 个文件 = 60000，扫描上限必须覆盖最坏情况，不能静默截断
    maxScan: Math.min(C.LIMITS.maxParticipants * C.LIMITS.maxFilesPerTask, 100000),
    fetchPage: async (cursor, limit) => {
      const where = C.cursorWhere(_, { taskId, status: 'active' }, cursor, 'uploadedAtMs', 'asc')
      const res = await db
        .collection(COLL.SUBMISSION_FILES)
        .where(where)
        .orderBy('uploadedAtMs', 'asc')
        .orderBy('_id', 'asc')
        .limit(limit)
        .get()
      const rows = res.data || []
      const last = rows[rows.length - 1]
      return { items: rows, nextCursor: rows.length === limit && last ? C.compositeCursor(last, 'uploadedAtMs') : null }
    }
  })
  scan.items.forEach((file) => {
    // P1-A：待审核图片保留在导出清单中并标注“待审核”，保证文件数与提交/统计一致
    if (!map[file.submissionId]) map[file.submissionId] = []
    map[file.submissionId].push(file)
  })
  return map
}

function columnWidth(header, index) {
  if (header[index] === '提交状态') return 18
  if (header[index] === '文件清单') return 60
  if (header[index] === '退回原因') return 30
  if (/时间$/.test(header[index])) return 20
  if (/\(个\)$/.test(header[index])) return 16
  return 14
}

async function buildXlsx(header, rows) {
  const workbook = new ExcelJS.Workbook()
  workbook.creator = '收集管家'
  workbook.created = new Date()
  const sheet = workbook.addWorksheet('材料清单')
  sheet.addRow(header)
  rows.forEach((row) => sheet.addRow(row))
  sheet.getRow(1).font = { bold: true }
  sheet.getRow(1).alignment = { vertical: 'middle' }
  sheet.views = [{ state: 'frozen', ySplit: 1 }]
  header.forEach((title, index) => {
    const column = sheet.getColumn(index + 1)
    column.width = columnWidth(header, index)
    if (title === '文件清单' || title === '退回原因') {
      column.alignment = { wrapText: true, vertical: 'top' }
    }
  })
  const buffer = await workbook.xlsx.writeBuffer()
  return Buffer.from(buffer)
}

async function create(ctx, payload, traceId) {
  const task = await loadTask(payload.taskId)
  if (task.rosterState !== 'ready') throw new C.AppError(C.ERR.E_TASK_STATE, '名单生成中，完成后可导出')
  if ((task.rosterCount || 0) > C.LIMITS.maxExportRows) {
    throw new C.AppError(C.ERR.E_QUOTA, '数据量较大，请分批导出')
  }
  const format = payload.format === 'csv' ? 'csv' : 'xlsx'
  const now = Date.now()

  // 60s 内复用最近一次导出，避免连点
  const recentRes = await db
    .collection(COLL.EXPORTS)
    .where({ taskId: task._id, format, createdAtMs: _.gt(now - C.LIMITS.exportDedupeMs) })
    .orderBy('createdAtMs', 'desc')
    .limit(1)
    .get()
  const recent = (recentRes.data || [])[0]
  if (recent) {
    const touchedMs = recent.updatedAtMs || recent.createdAtMs || 0
    const staleProcessing = recent.status === 'processing' && now - touchedMs > EXPORT_STALE_MS
    if (staleProcessing) {
      // P1-11：僵死记录标记失败，允许本次重新生成
      await db
        .collection(COLL.EXPORTS)
        .doc(recent._id)
        .update({
          data: {
            status: 'failed',
            errorMsg: '生成超时，请重试',
            updatedAt: new Date(now),
            updatedAtMs: now
          }
        })
    } else if (recent.status === 'processing' || recent.status === 'done') {
      return C.success({ exportId: recent._id, status: recent.status, reused: true }, traceId)
    }
  }

  const exportDoc = {
    taskId: task._id,
    operatorId: ctx.openid,
    operatorName: ctx.user.name || '',
    format,
    fileId: '',
    cloudPath: '',
    fileName: '',
    rowCount: 0,
    size: 0,
    status: 'processing',
    progress: 0,
    errorMsg: '',
    expireAt: new Date(now + C.LIMITS.exportExpireMs),
    expireAtMs: now + C.LIMITS.exportExpireMs,
    createdAt: new Date(now),
    createdAtMs: now,
    updatedAt: new Date(now),
    updatedAtMs: now
  }
  const addRes = await db.collection(COLL.EXPORTS).add({ data: exportDoc })
  const exportId = addRes._id
  const exportRef = db.collection(COLL.EXPORTS).doc(exportId)

  try {
    const submissions = await scanSubmissions(task._id)
    await exportRef.update({ data: { progress: 40, rowCount: submissions.length, updatedAt: new Date(), updatedAtMs: Date.now() } })
    const filesBySubmission = await scanFiles(task._id)
    const header = C.buildExportHeader(task)
    const rows = C.buildExportRows({ task, submissions, filesBySubmission, nowMs: now })

    let buffer
    let fileName
    if (format === 'csv') {
      buffer = Buffer.from(C.buildCsv(header, rows), 'utf8')
      fileName = `收集清单_${C.formatDateDigit(now)}_${task._id.slice(-6)}.csv`
    } else {
      buffer = await buildXlsx(header, rows)
      fileName = `收集清单_${C.formatDateDigit(now)}_${task._id.slice(-6)}.xlsx`
    }

    const env = (ctx.config && ctx.config.env) || 'test'
    const cloudPath = `exports/${env}/${task._id}/${exportId}.${format}`
    const upload = await cloud.uploadFile({ cloudPath, fileContent: buffer })
    const fileId = upload.fileID
    await exportRef.update({
      data: {
        status: 'done',
        progress: 100,
        fileId,
        cloudPath,
        fileName,
        size: buffer.length,
        rowCount: rows.length,
        updatedAt: new Date(),
        updatedAtMs: Date.now()
      }
    })
    await C.writeAudit(db, {
      operatorId: ctx.openid,
      operatorName: ctx.user.name || '',
      action: 'export',
      targetType: 'task',
      targetId: task._id,
      detail: { exportId, format, rowCount: rows.length, size: buffer.length },
      traceId
    })
    return C.success({ exportId, status: 'done', rowCount: rows.length, size: buffer.length, format }, traceId)
  } catch (err) {
    console.error('[exportSvc] 生成失败', err && err.stack)
    await exportRef.update({
      data: {
        status: 'failed',
        errorMsg: (err && err.message) || '导出失败',
        updatedAt: new Date(),
        updatedAtMs: Date.now()
      }
    })
    throw new C.AppError(C.ERR.E_INTERNAL, '导出失败，请重试或改用 csv')
  }
}

async function get(payload) {
  let doc = await C.getDoc(db.collection(COLL.EXPORTS), payload.exportId)
  if (!doc) throw new C.AppError(C.ERR.E_NOT_FOUND)
  const now = Date.now()
  // P1-11：读取时发现僵死 processing，直接判失败，前端可立即重试
  if (doc.status === 'processing' && now - (doc.updatedAtMs || doc.createdAtMs || 0) > EXPORT_STALE_MS) {
    await db
      .collection(COLL.EXPORTS)
      .doc(doc._id)
      .update({ data: { status: 'failed', errorMsg: '生成超时，请重试', updatedAt: new Date(now), updatedAtMs: now } })
    doc = Object.assign({}, doc, { status: 'failed', errorMsg: '生成超时，请重试' })
  }
  const expired = doc.status === 'done' && doc.expireAtMs && now > doc.expireAtMs
  return C.success({
    exportId: doc._id,
    status: expired ? 'expired' : doc.status,
    progress: doc.progress || 0,
    fileId: doc.fileId || '',
    fileName: doc.fileName || '',
    format: doc.format,
    rowCount: doc.rowCount || 0,
    size: doc.size || 0,
    errorMsg: doc.errorMsg || '',
    expireAt: doc.expireAtMs ? C.formatDateTime(doc.expireAtMs) : '',
    expireAtMs: doc.expireAtMs || 0,
    serverTime: Date.now()
  })
}

async function list(payload) {
  const pageSize = C.normalizePageSize(payload.pageSize, 20, 50)
  const res = await db
    .collection(COLL.EXPORTS)
    .where({ taskId: payload.taskId })
    .orderBy('createdAtMs', 'desc')
    .limit(pageSize)
    .get()
  return C.success({
    items: (res.data || []).map((doc) => ({
      exportId: doc._id,
      format: doc.format,
      status: doc.status,
      rowCount: doc.rowCount || 0,
      size: doc.size || 0,
      operatorName: doc.operatorName || '',
      createdAt: C.formatDateTime(doc.createdAtMs),
      expireAt: doc.expireAtMs ? C.formatDateTime(doc.expireAtMs) : ''
    }))
  })
}

async function fileUrl(payload) {
  const doc = await C.getDoc(db.collection(COLL.EXPORTS), payload.exportId)
  if (!doc || !doc.fileId) throw new C.AppError(C.ERR.E_NOT_FOUND)
  if (doc.expireAtMs && Date.now() > doc.expireAtMs) {
    throw new C.AppError(C.ERR.E_NOT_FOUND, '文件已过期，请重新导出')
  }
  const res = await cloud.getTempFileURL({ fileList: [doc.fileId] })
  const item = res && res.fileList && res.fileList[0]
  if (!item || !item.tempFileURL) throw new C.AppError(C.ERR.E_NOT_FOUND, '文件不可用，请重新导出')
  return C.success({
    url: item.tempFileURL,
    fileName: doc.fileName,
    // P2-17：链接 2 小时有效；文件本身按 expireAtMs 保留 7 天，可重新生成链接
    linkExpireAt: C.formatDateTime(Date.now() + C.LIMITS.tempUrlTtlMs),
    expireAt: C.formatDateTime(doc.expireAtMs),
    size: doc.size || 0
  })
}

exports.main = async function main(event) {
  const traceId = C.newTraceId()
  try {
    const { OPENID } = cloud.getWXContext()
    if (!OPENID) throw new C.AppError(C.ERR.E_AUTH_REQUIRED)
    const config = await C.loadAppConfig(db)
    // P1-7：admin 角色实时取自白名单
    const actor = await C.resolveActor(db, OPENID, config)
    const role = actor.role
    const action = (event && event.action) || ''
    C.assertActionAllowed('exportSvc', action, role)
    const payload = (event && event.payload) || {}
    const ctx = { openid: OPENID, user: actor.user || {}, config, role }

    if (action === 'create') return await create(ctx, payload, traceId)
    if (action === 'get') return await get(payload)
    if (action === 'list') return await list(payload)
    if (action === 'fileUrl') return await fileUrl(payload)
    throw new C.AppError(C.ERR.E_UNKNOWN_ACTION)
  } catch (err) {
    return C.failure(err, traceId)
  }
}
