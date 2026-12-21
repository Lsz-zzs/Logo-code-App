'use strict'

/**
 * 云函数 taskUser：普通用户的“我的任务 / 任务详情 / 我的提交”。
 * 管理员调用 myTasks 返回空集 + roleHint（AC-A-05 双保险）。
 */
const cloud = require('wx-server-sdk')
const C = require('@collector/common')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command

function clip(text, max) {
  const value = String(text || '')
  return value.length > max ? value.slice(0, max) : value
}

async function loadTasks(ids) {
  const map = {}
  const unique = Array.from(new Set(ids.filter(Boolean)))
  const groups = C.chunk(unique, 20)
  for (const group of groups) {
    // eslint-disable-next-line no-await-in-loop
    const res = await db
      .collection(C.COLLECTIONS.TASKS)
      .where({ _id: _.in(group) })
      .get()
    ;(res.data || []).forEach((task) => {
      map[task._id] = task
    })
  }
  return map
}

function buildCard(row, task) {
  const effectiveStatus = C.deriveSubmissionStatus(row, task, Date.now())
  const progress = C.computeRequiredProgress(task.rules, row.ruleCounts)
  return {
    taskId: task._id,
    title: task.title,
    deadline: C.formatDateTime(task.deadlineMs),
    deadlineMs: task.deadlineMs,
    taskStatus: task.status,
    effectiveStatus,
    statusLabel: C.SUBMISSION_STATUS_LABELS[effectiveStatus] || '',
    requiredDone: progress.requiredDone,
    requiredTotal: progress.requiredTotal,
    version: row.version || 0,
    revisionDeadline: row.revisionDeadline ? C.formatDateTime(row.revisionDeadline) : '',
    revisionDeadlineMs: row.revisionDeadlineMs || null,
    reviewNote: clip(row.reviewNote, 40),
    submittedAt: row.submittedAt ? C.formatDateTime(row.submittedAt) : '',
    firstSubmittedAt: row.firstSubmittedAt ? C.formatDateTime(row.firstSubmittedAt) : '',
    fileCount: row.fileCount || 0,
    ruleCounts: row.ruleCounts || {},
    satisfied: !!row.satisfied,
    updatedAtMs: row.updatedAtMs || 0,
    sortMs:
      effectiveStatus === 'need_revision' ? row.revisionDeadlineMs || task.deadlineMs : task.deadlineMs
  }
}

async function myTasks(openid, role, traceId, payload) {
  if (role === 'admin') {
    return C.success(
      {
        items: [],
        nextCursor: null,
        counts: { pending: 0, need_revision: 0, submitted: 0, closed: 0 },
        roleHint: 'admin',
        serverTime: Date.now()
      },
      traceId
    )
  }

  const tabKey = payload.tab || 'pending'
  const pageSize = C.normalizePageSize(payload.pageSize, 20, 50)
  const cursor = C.decodeCursor(payload.cursor)
  const offset = cursor && Number(cursor.offset) > 0 ? Number(cursor.offset) : 0

  const scan = await C.pagedScan({
    pageSize: 100,
    maxScan: 500,
    fetchPage: async (scanCursor, limit) => {
      // P0-2：使用 (updatedAtMs, _id) 复合游标，避免同一毫秒的记录被漏掉
      const where = C.cursorWhere(_, { userId: openid }, scanCursor, 'updatedAtMs', 'desc')
      const res = await db
        .collection(C.COLLECTIONS.SUBMISSIONS)
        .where(where)
        .orderBy('updatedAtMs', 'desc')
        .orderBy('_id', 'desc')
        .limit(limit)
        .get()
      const rows = res.data || []
      const last = rows[rows.length - 1]
      return {
        items: rows,
        nextCursor: rows.length === limit && last ? C.compositeCursor(last, 'updatedAtMs') : null
      }
    }
  })

  const taskMap = await loadTasks(scan.items.map((row) => row.taskId))
  const cards = []
  const counts = { pending: 0, need_revision: 0, submitted: 0, closed: 0 }
  scan.items.forEach((row) => {
    const task = taskMap[row.taskId]
    if (!task || task.status === 'archived') return
    const card = buildCard(row, task)
    const tabOf = C.tabOfStatus(card.effectiveStatus)
    if (counts[tabOf] !== undefined) counts[tabOf] += 1
    if (tabOf === tabKey) cards.push(card)
  })

  cards.sort((a, b) => {
    if (tabKey === 'pending') return a.sortMs - b.sortMs
    if (tabKey === 'need_revision') return (a.revisionDeadlineMs || 0) - (b.revisionDeadlineMs || 0)
    return b.updatedAtMs - a.updatedAtMs
  })

  const page = C.slicePage(cards, offset, pageSize)
  return C.success(
    {
      tab: tabKey,
      items: page.items,
      nextCursor: page.nextCursor ? C.encodeCursor({ offset: Number(page.nextCursor) }) : null,
      counts,
      total: cards.length,
      serverTime: Date.now()
    },
    traceId
  )
}

async function loadSubmission(taskId, userId) {
  return C.getDoc(db.collection(C.COLLECTIONS.SUBMISSIONS), `${taskId}__${userId}`)
}

async function loadActiveFiles(submissionId) {
  if (!submissionId) return []
  const res = await db
    .collection(C.COLLECTIONS.SUBMISSION_FILES)
    .where({ submissionId, status: 'active' })
    .orderBy('uploadedAtMs', 'asc')
    .limit(100)
    .get()
  return (res.data || []).map((file) => ({
    id: file._id,
    ruleKey: file.ruleKey,
    fileName: file.fileName,
    fileId: file.fileId,
    size: file.size,
    sizeText: C.formatSize(file.size),
    ext: file.ext,
    mediaCheck: file.mediaCheck || 'pass',
    uploadedAt: file.uploadedAt ? C.formatDateTime(file.uploadedAt) : '',
    uploadedAtMs: file.uploadedAtMs || 0
  }))
}

function lockReasonOf(task, effectiveStatus, row) {
  if (task.status === 'archived') return '任务已作废，仅可查看'
  if (effectiveStatus === 'revision_expired') {
    const deadlineMs = (row && row.revisionDeadlineMs) || task.deadlineMs
    return `修改时间已于 ${C.formatDateTime(deadlineMs)} 截止，如需补交请联系管理员`
  }
  if (effectiveStatus === 'overdue') {
    return `该任务已于 ${C.formatDateTime(task.deadlineMs)} 截止，无法再提交，如需补交请联系管理员`
  }
  if (effectiveStatus === 'submitted_locked') return '已提交（已截止），仅可查看'
  return ''
}

async function taskDetail(openid, role, taskId, traceId) {
  if (!taskId) throw new C.AppError(C.ERR.E_RULE_VIOLATION, '缺少 taskId')
  const task = await C.getDoc(db.collection(C.COLLECTIONS.TASKS), taskId)
  if (!task || task.status === 'archived') {
    throw new C.AppError(C.ERR.E_NOT_FOUND, '任务已删除或已作废')
  }
  const row = await loadSubmission(taskId, openid)
  if (!row) {
    if (role !== 'admin') throw new C.AppError(C.ERR.E_FORBIDDEN, '你不在该任务的收集范围内')
  }
  const now = Date.now()
  const effectiveStatus = row ? C.deriveSubmissionStatus(row, task, now) : 'pending'
  // P0-1：截止后的退回修改窗口内可继续上传/删除/重提
  const canOperate = row ? C.canOperateSubmission(task, row, now).allowed : false
  const files = row ? await loadActiveFiles(row._id) : []
  const progress = C.computeRequiredProgress(task.rules, (row && row.ruleCounts) || {})

  return C.success(
    {
      task: {
        taskId: task._id,
        title: task.title,
        description: task.description || '',
        deadline: C.formatDateTime(task.deadlineMs),
        deadlineMs: task.deadlineMs,
        status: task.status,
        scopeType: task.scopeType,
        rules: task.rules || [],
        reminderEnabled: !!task.reminderEnabled,
        publishedAt: task.publishedAt ? C.formatDateTime(task.publishedAt) : '',
        createdByName: task.createdByName || ''
      },
      mySubmission: row
        ? {
            status: row.status,
            effectiveStatus,
            statusLabel: C.SUBMISSION_STATUS_LABELS[effectiveStatus] || '',
            version: row.version || 0,
            satisfied: !!row.satisfied,
            fileCount: row.fileCount || 0,
            ruleCounts: row.ruleCounts || {},
            submittedAt: row.submittedAt ? C.formatDateTime(row.submittedAt) : '',
            firstSubmittedAt: row.firstSubmittedAt ? C.formatDateTime(row.firstSubmittedAt) : '',
            reviewNote: row.reviewNote || '',
            revisionDeadline: row.revisionDeadline ? C.formatDateTime(row.revisionDeadline) : '',
            revisionDeadlineMs: row.revisionDeadlineMs || null,
            requiredDone: progress.requiredDone,
            requiredTotal: progress.requiredTotal,
            missing: C.findMissingRequired(task.rules, row.ruleCounts || {})
          }
        : null,
      files,
      canOperate,
      lockReason: lockReasonOf(task, effectiveStatus, row),
      serverTime: now
    },
    traceId
  )
}

async function mySubmission(openid, taskId, traceId) {
  if (!taskId) throw new C.AppError(C.ERR.E_RULE_VIOLATION, '缺少 taskId')
  const row = await loadSubmission(taskId, openid)
  if (!row) throw new C.AppError(C.ERR.E_NOT_FOUND)
  const task = await C.getDoc(db.collection(C.COLLECTIONS.TASKS), taskId)
  const files = await loadActiveFiles(row._id)
  return C.success(
    {
      submission: {
        status: row.status,
        effectiveStatus: task ? C.deriveSubmissionStatus(row, task, Date.now()) : row.status,
        version: row.version || 0,
        satisfied: !!row.satisfied,
        ruleCounts: row.ruleCounts || {},
        submittedAt: row.submittedAt ? C.formatDateTime(row.submittedAt) : '',
        reviewNote: row.reviewNote || '',
        revisionDeadline: row.revisionDeadline ? C.formatDateTime(row.revisionDeadline) : ''
      },
      files,
      serverTime: Date.now()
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
    // P1-7：角色实时取自白名单
    const actor = await C.resolveActor(db, OPENID, config)
    const user = actor.user
    const role = actor.role
    const action = (event && event.action) || ''
    C.assertActionAllowed('taskUser', action, role)
    const payload = (event && event.payload) || {}

    if (action === 'myTasks') {
      if (role === 'user') C.assertProfile(user)
      return await myTasks(OPENID, role, traceId, payload)
    }
    if (action === 'taskDetail') return await taskDetail(OPENID, role, payload.taskId, traceId)
    if (action === 'mySubmission') return await mySubmission(OPENID, payload.taskId, traceId)
    throw new C.AppError(C.ERR.E_UNKNOWN_ACTION)
  } catch (err) {
    return C.failure(err, traceId)
  }
}
