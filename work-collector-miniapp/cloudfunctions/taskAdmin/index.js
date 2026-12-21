'use strict'

/**
 * 云函数 taskAdmin：任务 CRUD、发布（名单物化）、延期、作废、追加参与人、退回、催办、
 * 统计、名单、成员搜索、提醒设置、审计查询。全部 admin-only（AC-L-01）。
 */
const cloud = require('wx-server-sdk')
const C = require('@collector/common')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command
const $ = db.command.aggregate

const COLL = C.COLLECTIONS

/* ---------------------------------- 工具 ---------------------------------- */

function normalizeNaming(naming) {
  if (!naming) return { mode: 'none', template: '', regex: '', example: '', position: 'prefix' }
  const mode = ['none', 'template', 'regex'].indexOf(naming.mode) >= 0 ? naming.mode : 'none'
  return {
    mode,
    template: mode === 'template' ? String(naming.template || '') : '',
    regex: mode === 'regex' ? String(naming.regex || '') : '',
    example: String(naming.example || ''),
    position: naming.position === 'both' ? 'both' : 'prefix'
  }
}

function normalizeRules(rules) {
  return (Array.isArray(rules) ? rules : []).slice(0, 20).map((rule, index) => ({
    key: rule.key || `r${index + 1}`,
    label: String(rule.label || '').trim(),
    fileType: rule.fileType,
    acceptExt: C.acceptExtOf(rule.fileType),
    required: !!rule.required,
    minCount: Number(rule.minCount) || 0,
    maxCount: Number(rule.maxCount) || 1,
    maxSizeMB: Number(rule.maxSizeMB) || 10,
    naming: normalizeNaming(rule.naming),
    order: index
  }))
}

function snapshotOf(user) {
  return {
    name: user.name || '',
    dept: user.dept || '',
    studentNo: user.studentNo || '',
    phone: user.phone || ''
  }
}

function taskStatsOf(summary) {
  return {
    submitted: summary.submitted,
    needRevision: summary.needRevision,
    pending: summary.pending,
    overdue: summary.closedUnsubmitted,
    total: summary.total
  }
}

function sanitizeTask(task) {
  if (!task) return null
  const editable = task.status === 'draft'
  return {
    taskId: task._id,
    title: task.title,
    description: task.description || '',
    deadline: C.formatDateTime(task.deadlineMs),
    deadlineMs: task.deadlineMs,
    status: task.status,
    statusLabel: C.TASK_STATUS_LABELS[task.status] || '',
    scopeType: task.scopeType,
    participantIds: task.participantIds || [],
    rules: task.rules || [],
    reminderOffsets: task.reminderOffsets || [],
    reminderEnabled: !!task.reminderEnabled,
    reminderEpoch: task.reminderEpoch || 1,
    rosterState: task.rosterState || 'none',
    rosterCount: task.rosterCount || 0,
    stats: task.stats || {},
    createdBy: task.createdBy || '',
    createdByName: task.createdByName || '',
    publishedAt: task.publishedAt ? C.formatDateTime(task.publishedAt) : '',
    archivedAt: task.archivedAt ? C.formatDateTime(task.archivedAt) : '',
    archiveReason: task.archiveReason || '',
    editableFields: editable ? ['title', 'description', 'deadline', 'rules', 'scopeType', 'reminderOffsets', 'reminderEnabled'] : ['reminderOffsets', 'reminderEnabled'],
    lockReason: editable ? '' : '任务已发布，附件要求不可修改'
  }
}

async function loadTask(taskId) {
  const task = await C.getDoc(db.collection(COLL.TASKS), taskId)
  if (!task) throw new C.AppError(C.ERR.E_NOT_FOUND)
  return task
}

/** 同步 reminders 配置快照（架构集合定义；失败不影响主流程） */
async function syncReminderConfig(task) {
  try {
    await C.setDoc(db.collection(COLL.REMINDERS), task._id, {
      taskId: task._id,
      offsets: task.reminderOffsets || [],
      enabled: !!task.reminderEnabled,
      epoch: task.reminderEpoch || 1,
      updatedAt: new Date(),
      updatedAtMs: Date.now()
    })
  } catch (err) {
    console.warn('[taskAdmin] 提醒配置快照写入失败', err && err.message)
  }
}

async function loadUsersByIds(ids) {
  const list = []
  const groups = C.chunk(Array.from(new Set(ids || [])), 20)
  for (const group of groups) {
    // eslint-disable-next-line no-await-in-loop
    const res = await db.collection(COLL.USERS).where({ _id: _.in(group) }).get()
    ;(res.data || []).forEach((user) => list.push(user))
  }
  return list
}

async function listAllActiveUsers(limit) {
  const scan = await C.pagedScan({
    pageSize: 100,
    maxScan: limit || C.LIMITS.maxParticipants,
    fetchPage: async (cursor, pageSize) => {
      const base = { role: 'user', status: 'active' }
      const where = C.cursorWhere(_, base, cursor, 'createdAtMs', 'asc')
      const res = await db
        .collection(COLL.USERS)
        .where(where)
        .orderBy('createdAtMs', 'asc')
        .orderBy('_id', 'asc')
        .limit(pageSize)
        .get()
      const rows = res.data || []
      const last = rows[rows.length - 1]
      return { items: rows, nextCursor: rows.length === pageSize && last ? C.compositeCursor(last, 'createdAtMs') : null }
    }
  })
  return scan.items
}

async function recountStats(taskId, rosterCount) {
  const res = await db
    .collection(COLL.SUBMISSIONS)
    .aggregate()
    .match({ taskId })
    .group({ _id: '$status', count: $.sum(1) })
    .end()
  const counts = {}
  ;((res && res.list) || []).forEach((item) => {
    counts[item._id] = item.count
  })
  const summary = C.summarize(counts, rosterCount)
  await db
    .collection(COLL.TASKS)
    .doc(taskId)
    .update({ data: { stats: taskStatsOf(summary), rosterCount: summary.total, updatedAt: new Date(), updatedAtMs: Date.now() } })
  return summary
}

function rosterRow(task, user, now) {
  const snapshot = snapshotOf(user)
  // P2-16：已截止任务追加参与人直接落 overdue，避免 raw pending 与有效状态/五桶不一致
  const initialStatus = C.isTaskClosed(task, now) ? 'overdue' : 'pending'
  return {
    _id: `${task._id}__${user._id}`,
    taskId: task._id,
    userId: user._id,
    status: initialStatus,
    version: 0,
    satisfied: false,
    fileCount: 0,
    ruleCounts: {},
    userSnapshot: snapshot,
    searchKey: C.buildSearchKey([snapshot.name, snapshot.dept, snapshot.studentNo]),
    isDeleted: false,
    revisionSeq: 0,
    lastUrgedAt: null,
    lastUrgedAtMs: null,
    createdAt: new Date(now),
    createdAtMs: now,
    updatedAt: new Date(now),
    updatedAtMs: now
  }
}

async function writeRoster(task, users) {
  const now = Date.now()
  const rows = users.map((user) => rosterRow(task, user, now))
  return C.batchInsert(db.collection(COLL.SUBMISSIONS), rows, 20)
}

async function writePublishMessages(task, users) {
  const message = C.buildTaskPublishedMessage(task)
  let count = 0
  const groups = C.chunk(users, 20)
  for (const group of groups) {
    // eslint-disable-next-line no-await-in-loop
    const results = await Promise.all(
      group.map((user) =>
        C.writeMessage(db, {
          userId: user._id,
          type: message.type,
          taskId: task._id,
          taskTitle: task.title,
          title: message.title,
          content: message.content,
          bizKey: `task_published:${task._id}`
        })
      )
    )
    count += results.filter(Boolean).length
  }
  return count
}

async function broadcast(task, message, bizKeySuffix) {
  // P0：延期/作废前会把同状态行批量写成同一毫秒，必须用 (updatedAtMs, _id) 复合游标取尽
  const scan = await C.pagedScan({
    pageSize: 100,
    maxScan: C.LIMITS.maxParticipants,
    fetchPage: async (cursor, limit) => {
      const where = C.cursorWhere(_, { taskId: task._id }, cursor, 'updatedAtMs', 'desc')
      const res = await db
        .collection(COLL.SUBMISSIONS)
        .where(where)
        .orderBy('updatedAtMs', 'desc')
        .orderBy('_id', 'desc')
        .limit(limit)
        .get()
      const rows = res.data || []
      const last = rows[rows.length - 1]
      return { items: rows, nextCursor: rows.length === limit && last ? C.compositeCursor(last, 'updatedAtMs') : null }
    }
  })

  let total = 0
  for (const group of C.chunk(scan.items, 20)) {
    // eslint-disable-next-line no-await-in-loop
    const results = await Promise.all(
      group.map((row) =>
        C.writeMessage(db, {
          userId: row.userId,
          type: message.type,
          taskId: task._id,
          taskTitle: task.title,
          title: message.title,
          content: message.content,
          bizKey: `${bizKeySuffix}:${task._id}`
        })
      )
    )
    total += results.filter(Boolean).length
  }
  return total
}

/* --------------------------------- 任务 CRUD -------------------------------- */

async function createDraft(ctx, payload, traceId) {
  const input = payload.task || {}
  const now = Date.now()
  const title = String(input.title || '').trim()
  if (title.length > C.LIMITS.titleMaxLength) throw new C.AppError(C.ERR.E_RULE_VIOLATION, '任务名称不能超过 40 字')
  if (String(input.description || '').length > C.LIMITS.descriptionMaxLength) {
    throw new C.AppError(C.ERR.E_RULE_VIOLATION, '任务说明不能超过 1000 字')
  }
  await C.assertTextSafe({
    cloud,
    openid: ctx.openid,
    content: `${title} ${input.description || ''}`,
    enabled: ctx.config.contentCheckEnabled !== false
  })

  const deadlineMs = C.toMinuteMs(input.deadlineMs || input.deadline) || C.toMinuteMs(now + 24 * 3600 * 1000)
  const doc = {
    title,
    description: String(input.description || ''),
    deadline: new Date(deadlineMs),
    deadlineMs,
    status: 'draft',
    scopeType: input.scopeType === 'assigned' ? 'assigned' : 'all',
    participantIds: input.scopeType === 'assigned' ? (input.participantIds || []).slice(0, C.LIMITS.maxParticipants) : [],
    rules: normalizeRules(input.rules),
    reminderOffsets: Array.isArray(input.reminderOffsets) ? input.reminderOffsets.slice(0, 3) : C.DEFAULT_REMINDER_OFFSETS.slice(),
    reminderEnabled: input.reminderEnabled !== false,
    reminderEpoch: 1,
    allowResubmitAfterDeadline: false,
    rosterState: 'none',
    rosterCount: 0,
    stats: { submitted: 0, needRevision: 0, pending: 0, overdue: 0, total: 0 },
    createdBy: ctx.openid,
    createdByName: ctx.user.name || '',
    createdAt: new Date(now),
    createdAtMs: now,
    updatedAt: new Date(now),
    updatedAtMs: now
  }
  const addRes = await db.collection(COLL.TASKS).add({ data: doc })
  const taskId = addRes._id
  await C.writeAudit(db, {
    operatorId: ctx.openid,
    operatorName: ctx.user.name || '',
    action: 'task_create',
    targetType: 'task',
    targetId: taskId,
    detail: { title, scopeType: doc.scopeType },
    traceId
  })
  return C.success({ taskId, task: sanitizeTask(Object.assign({ _id: taskId }, doc)) }, traceId)
}

async function updateDraft(ctx, payload, traceId) {
  const task = await loadTask(payload.taskId)
  if (task.status !== 'draft') throw new C.AppError(C.ERR.E_TASK_STATE, '任务已发布，附件要求不可修改')
  const patchInput = payload.patch || {}
  const patch = { updatedAt: new Date(), updatedAtMs: Date.now() }

  if (patchInput.title !== undefined) {
    const title = String(patchInput.title || '').trim()
    if (!title) throw new C.AppError(C.ERR.E_RULE_VIOLATION, '任务名称不能为空')
    if (title.length > C.LIMITS.titleMaxLength) throw new C.AppError(C.ERR.E_RULE_VIOLATION, '任务名称不能超过 40 字')
    patch.title = title
  }
  if (patchInput.description !== undefined) {
    if (String(patchInput.description).length > C.LIMITS.descriptionMaxLength) {
      throw new C.AppError(C.ERR.E_RULE_VIOLATION, '任务说明不能超过 1000 字')
    }
    patch.description = String(patchInput.description)
  }
  if (patchInput.deadline !== undefined || patchInput.deadlineMs !== undefined) {
    const deadlineMs = C.toMinuteMs(patchInput.deadlineMs || patchInput.deadline)
    if (!deadlineMs) throw new C.AppError(C.ERR.E_RULE_VIOLATION, '截止时间格式不正确')
    patch.deadline = new Date(deadlineMs)
    patch.deadlineMs = deadlineMs
  }
  if (patchInput.rules !== undefined) patch.rules = normalizeRules(patchInput.rules)
  if (patchInput.scopeType !== undefined) {
    patch.scopeType = patchInput.scopeType === 'assigned' ? 'assigned' : 'all'
    if (patch.scopeType === 'all') patch.participantIds = []
  }
  if (patchInput.participantIds !== undefined && (patch.scopeType === 'assigned' || task.scopeType === 'assigned')) {
    patch.participantIds = (patchInput.participantIds || []).slice(0, C.LIMITS.maxParticipants)
  }
  if (patchInput.reminderOffsets !== undefined) {
    const check = C.validateReminderOffsets(patchInput.reminderOffsets)
    if (!check.ok) throw new C.AppError(C.ERR.E_RULE_VIOLATION, check.message)
    patch.reminderOffsets = patchInput.reminderOffsets.slice(0, 3)
  }
  if (patchInput.reminderEnabled !== undefined) patch.reminderEnabled = !!patchInput.reminderEnabled

  await C.assertTextSafe({
    cloud,
    openid: ctx.openid,
    content: `${patch.title || task.title} ${patch.description || task.description || ''}`,
    enabled: ctx.config.contentCheckEnabled !== false
  })
  await db.collection(COLL.TASKS).doc(task._id).update({ data: patch })
  return C.success({ task: sanitizeTask(Object.assign({}, task, patch)) }, traceId)
}

async function publish(ctx, payload, traceId) {
  const task = await loadTask(payload.taskId)
  if (task.status !== 'draft') throw new C.AppError(C.ERR.E_TASK_STATE, '只有草稿可以发布')
  const now = Date.now()
  const check = C.validateTaskForPublish(task, now)
  if (!check.ok) {
    throw new C.AppError(C.ERR.E_RULE_VIOLATION, check.errors[0].message, { errors: check.errors })
  }

  let users = []
  if (task.scopeType === 'assigned') {
    users = await loadUsersByIds(task.participantIds || [])
    users = users.filter((user) => user.role === 'user' && user.status === 'active')
    if (!users.length) throw new C.AppError(C.ERR.E_RULE_VIOLATION, '请选择至少 1 名参与人')
  } else {
    users = await listAllActiveUsers(C.LIMITS.maxParticipants)
  }

  // P1-8：先置 building 再物化；失败时保持 building（可由 repairRoster/每日维护续跑），不会出现 ready 半份名单
  const publishedPatch = {
    status: 'published',
    publishedAt: new Date(now),
    publishedAtMs: now,
    rosterState: 'building',
    rosterCount: 0,
    rosterCursorIndex: 0,
    rosterCursorMs: 0,
    updatedAt: new Date(now),
    updatedAtMs: now
  }
  await db.collection(COLL.TASKS).doc(task._id).update({ data: publishedPatch })
  const published = Object.assign({}, task, publishedPatch)
  await syncReminderConfig(published)

  let insertedCount = 0
  if (users.length > 200) {
    // 大名单交给 worker 异步分片物化（架构 2.4）；循环推进直到完成或次数用尽
    for (let round = 0; round < 5; round += 1) {
      try {
        const res = await cloud.callFunction({ name: 'worker', data: { job: 'materializeRoster', taskId: task._id } })
        const result = (res && res.result) || {}
        if (result.done) break
      } catch (err) {
        console.error('[taskAdmin] 名单物化失败，任务保持 building 可重试', err && err.message)
        break
      }
    }
  } else {
    insertedCount = await writeRoster(published, users)
    await writePublishMessages(published, users)
    await db
      .collection(COLL.TASKS)
      .doc(task._id)
      .update({
        data: {
          rosterState: 'ready',
          rosterCount: insertedCount,
          updatedAt: new Date(),
          updatedAtMs: Date.now()
        }
      })
  }
  await recountStats(task._id, users.length > 200 ? undefined : insertedCount || undefined)

  await C.writeAudit(db, {
    operatorId: ctx.openid,
    operatorName: ctx.user.name || '',
    action: 'task_publish',
    targetType: 'task',
    targetId: task._id,
    detail: { rosterCount: users.length, scopeType: task.scopeType },
    traceId
  })

  const fresh = await loadTask(task._id)
  return C.success({ task: sanitizeTask(fresh), rosterState: fresh.rosterState, rosterCount: fresh.rosterCount }, traceId)
}

async function extendDeadline(ctx, payload, traceId) {
  const task = await loadTask(payload.taskId)
  if (task.status !== 'published' && task.status !== 'closed') {
    throw new C.AppError(C.ERR.E_TASK_STATE, '只有进行中或已截止的任务可以延期')
  }
  const deadlineMs = C.toMinuteMs(payload.deadlineMs || payload.deadline)
  if (!deadlineMs || deadlineMs < Date.now() + C.LIMITS.publishMinLeadMs) {
    throw new C.AppError(C.ERR.E_RULE_VIOLATION, '截止时间需晚于当前时间至少 10 分钟')
  }
  const now = Date.now()
  const patch = {
    status: 'published',
    deadline: new Date(deadlineMs),
    deadlineMs,
    closedAt: null,
    closedAtMs: null,
    reminderEpoch: (task.reminderEpoch || 1) + 1,
    updatedAt: new Date(now),
    updatedAtMs: now
  }
  await db.collection(COLL.TASKS).doc(task._id).update({ data: patch })

  // 延期后修改期必须跟着新截止重算：revision_expired / 未落库的超期 need_revision
  // 统一回到 need_revision，窗口 = 新截止 + 默认修改时长
  const revisionDeadlineMs = deadlineMs + C.LIMITS.defaultRevisionHours * 3600 * 1000
  const revisionPatch = {
    status: 'need_revision',
    revisionDeadline: new Date(revisionDeadlineMs),
    revisionDeadlineMs,
    updatedAt: new Date(now),
    updatedAtMs: now
  }

  const reopened = {
    overdue: await reopenRows(task._id, 'overdue', { status: 'pending', updatedAt: new Date(now), updatedAtMs: now }),
    submittedLocked: await reopenRows(task._id, 'submitted_locked', { status: 'submitted', updatedAt: new Date(now), updatedAtMs: now }),
    // P1-01：已落库的修改超期行回到 need_revision，并按新截止重算修改窗口
    revisionExpired: await reopenRows(task._id, 'revision_expired', revisionPatch),
    // P1-01：raw 仍为 need_revision 但修改窗口已过（尚未被扫描落库）的行同样必须顺延，
    // 否则延期后用户仍因 revisionDeadlineMs<=now 被判 revision_expired，延期救不回
    needRevision: await reopenRows(task._id, 'need_revision', revisionPatch)
  }

  const updated = Object.assign({}, task, patch)
  await syncReminderConfig(updated)
  const count = await broadcast(
    updated,
    C.buildTaskChangedMessage(updated, `截止时间已调整为 ${C.formatDateTime(deadlineMs)}。`),
    // P2-4：延期后 updatedAtMs 变化，bizKey 带版本 + 随机后缀避免同毫秒碰撞
    `task_changed:${now}:${C.newTraceId().slice(-6)}`
  )
  await recountStats(task._id, task.rosterCount || 0)
  await C.writeAudit(db, {
    operatorId: ctx.openid,
    operatorName: ctx.user.name || '',
    action: 'deadline_extend',
    targetType: 'task',
    targetId: task._id,
    detail: { from: C.formatDateTime(task.deadlineMs), to: C.formatDateTime(deadlineMs), reopened, notified: count },
    traceId
  })
  return C.success({ task: sanitizeTask(updated), reopened, notified: count }, traceId)
}

async function reopenRows(taskId, fromStatus, data) {
  const updated = await db
    .collection(COLL.SUBMISSIONS)
    .where({ taskId, status: fromStatus })
    .update({ data })
  return (updated && updated.stats && updated.stats.updated) || 0
}

async function appendParticipants(ctx, payload, traceId) {
  const task = await loadTask(payload.taskId)
  if (task.status !== 'published' && task.status !== 'closed') {
    throw new C.AppError(C.ERR.E_TASK_STATE, '只有已发布任务可以追加参与人')
  }
  const ids = Array.from(new Set(payload.userIds || []))
  if (!ids.length) throw new C.AppError(C.ERR.E_RULE_VIOLATION, '请选择至少 1 名参与人')
  if ((task.rosterCount || 0) + ids.length > C.LIMITS.maxParticipants) {
    throw new C.AppError(C.ERR.E_RULE_VIOLATION, '最多选择 2000 人')
  }
  const users = (await loadUsersByIds(ids)).filter((user) => user.role === 'user' && user.status === 'active')
  const inserted = await writeRoster(task, users)
  const rosterCount = (task.rosterCount || 0) + inserted
  await db.collection(COLL.TASKS).doc(task._id).update({
    data: { rosterCount, updatedAt: new Date(), updatedAtMs: Date.now() }
  })
  await writePublishMessages(task, users)
  await C.writeAudit(db, {
    operatorId: ctx.openid,
    operatorName: ctx.user.name || '',
    action: 'participant_append',
    targetType: 'task',
    targetId: task._id,
    detail: { added: inserted, rosterCount },
    traceId
  })
  return C.success({ added: inserted, rosterCount, rosterState: 'ready' }, traceId)
}

async function repairRoster(ctx, payload, traceId) {
  const task = await loadTask(payload.taskId)
  if (task.status === 'draft' || task.status === 'archived') {
    throw new C.AppError(C.ERR.E_TASK_STATE, '草稿或已作废任务无需修复名单')
  }
  if (task.rosterState === 'ready' && !payload.force) {
    return C.success({ task: sanitizeTask(task), repaired: false, reason: '名单已完成' }, traceId)
  }
  await db
    .collection(COLL.TASKS)
    .doc(task._id)
    .update({ data: { rosterState: 'building', updatedAt: new Date(), updatedAtMs: Date.now() } })
  let done = false
  for (let round = 0; round < 5; round += 1) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const res = await cloud.callFunction({ name: 'worker', data: { job: 'materializeRoster', taskId: task._id } })
      const result = (res && res.result) || {}
      if (result.done) {
        done = true
        break
      }
    } catch (err) {
      console.error('[taskAdmin] 名单修复失败', err && err.message)
      break
    }
  }
  await recountStats(task._id)
  const fresh = await loadTask(task._id)
  await C.writeAudit(db, {
    operatorId: ctx.openid,
    operatorName: ctx.user.name || '',
    action: 'roster_repair',
    targetType: 'task',
    targetId: task._id,
    detail: { done, rosterState: fresh.rosterState, rosterCount: fresh.rosterCount },
    traceId
  })
  return C.success({ task: sanitizeTask(fresh), repaired: done, rosterState: fresh.rosterState }, traceId)
}

async function archive(ctx, payload, traceId) {
  const task = await loadTask(payload.taskId)
  if (task.status === 'archived') throw new C.AppError(C.ERR.E_TASK_STATE, '任务已作废')
  const now = Date.now()
  const reason = String(payload.reason || '').slice(0, 200)
  const patch = {
    status: 'archived',
    archivedAt: new Date(now),
    archivedAtMs: now,
    archiveReason: reason,
    updatedAt: new Date(now),
    updatedAtMs: now
  }
  await db.collection(COLL.TASKS).doc(task._id).update({ data: patch })
  const updated = Object.assign({}, task, patch)
  await broadcast(updated, C.buildTaskChangedMessage(updated, '任务已作废，数据仅可查看。'), `task_changed:${updated.updatedAtMs || Date.now()}:${C.newTraceId().slice(-6)}`)
  await C.writeAudit(db, {
    operatorId: ctx.openid,
    operatorName: ctx.user.name || '',
    action: 'task_archive',
    targetType: 'task',
    targetId: task._id,
    detail: { reason },
    traceId
  })
  return C.success({ task: sanitizeTask(updated) }, traceId)
}

async function listTasks(ctx, payload) {
  const pageSize = C.normalizePageSize(payload.pageSize, 20, 50)
  const cursor = C.decodeCursor(payload.cursor)
  const base = {}
  if (payload.status && payload.status !== 'all') base.status = payload.status
  if (payload.keyword) {
    base.title = db.RegExp({ regexp: C.regExpEscape(payload.keyword), options: 'i' })
  }
  const where = C.cursorWhere(_, base, cursor, 'createdAtMs', 'desc')
  const res = await db
    .collection(COLL.TASKS)
    .where(where)
    .orderBy('createdAtMs', 'desc')
    .orderBy('_id', 'desc')
    .limit(pageSize)
    .get()
  const rows = res.data || []
  const last = rows[rows.length - 1]
  const items = rows.map((task) => {
    const effectiveStatus = C.deriveTaskStatus(task, Date.now())
    const stats = task.stats || {}
    const total = task.rosterCount || stats.total || 0
    const submitted = stats.submitted || 0
    return Object.assign(sanitizeTask(task), {
      effectiveStatus,
      statusLabel:
        task.status === 'published' && task.rosterState === 'building' ? '名单生成中' : C.TASK_STATUS_LABELS[effectiveStatus] || '',
      progress: C.progressPercent(submitted, total)
    })
  })
  return C.success(
    {
      items,
      nextCursor: rows.length === pageSize && last ? C.encodeCursor(C.compositeCursor(last, 'createdAtMs')) : null,
      serverTime: Date.now()
    },
    undefined
  )
}

async function getTask(payload) {
  const task = await loadTask(payload.taskId)
  return C.success({ task: sanitizeTask(task), serverTime: Date.now() })
}

async function getStats(payload) {
  const task = await loadTask(payload.taskId)
  const res = await db
    .collection(COLL.SUBMISSIONS)
    .aggregate()
    .match({ taskId: task._id })
    .group({ _id: '$status', count: $.sum(1) })
    .end()
  const counts = {}
  ;((res && res.list) || []).forEach((item) => {
    counts[item._id] = item.count
  })
  const summary = C.summarize(counts, task.rosterCount || undefined)
  return C.success(
    {
      counts: {
        total: summary.total,
        submitted: summary.submitted,
        needRevision: summary.needRevision,
        pending: summary.pending,
        closedUnsubmitted: summary.closedUnsubmitted,
        overdueByRevision: summary.overdueByRevision,
        raw: summary.raw
      },
      progress: C.progressPercent(summary.submitted, summary.total),
      rosterState: task.rosterState || 'none',
      rosterCount: task.rosterCount || 0,
      taskStatus: C.deriveTaskStatus(task, Date.now()),
      serverTime: Date.now()
    },
    undefined
  )
}

const TAB_STATUSES = {
  pending: ['pending', 'overdue'],
  revision: ['need_revision', 'revision_expired'],
  submitted: ['submitted', 'submitted_locked'],
  all: []
}

async function listParticipants(payload) {
  const task = await loadTask(payload.taskId)
  const tab = payload.tab || 'pending'
  const statuses = Array.isArray(payload.statuses) && payload.statuses.length ? payload.statuses : TAB_STATUSES[tab] || []
  const where = { taskId: task._id }
  if (statuses.length) where.status = _.in(statuses)
  if (payload.keyword) {
    where.searchKey = db.RegExp({ regexp: C.regExpEscape(String(payload.keyword).toLowerCase()), options: 'i' })
  }
  const countRes = await db.collection(COLL.SUBMISSIONS).where(where).count()
  const pageSize = C.normalizePageSize(payload.pageSize, 20, 50)
  const cursor = C.decodeCursor(payload.cursor)
  // P0-2：复合游标 (updatedAtMs, _id)，同毫秒批量置位后第二页仍有数据
  const listWhere = C.cursorWhere(_, where, cursor, 'updatedAtMs', 'desc')
  const res = await db
    .collection(COLL.SUBMISSIONS)
    .where(listWhere)
    .orderBy('updatedAtMs', 'desc')
    .orderBy('_id', 'desc')
    .limit(pageSize)
    .get()
  const rows = res.data || []
  const last = rows[rows.length - 1]
  const items = rows.map((row) => {
    const effectiveStatus = C.deriveSubmissionStatus(row, task, Date.now())
    const snapshot = row.userSnapshot || {}
    return {
      userId: row.userId,
      name: snapshot.name || '',
      dept: snapshot.dept || '',
      studentNo: snapshot.studentNo || '',
      phone: snapshot.phone || '',
      status: effectiveStatus,
      statusLabel: C.SUBMISSION_STATUS_LABELS[effectiveStatus] || '',
      version: row.version || 0,
      fileCount: row.fileCount || 0,
      reviewNote: row.reviewNote || '',
      revisionDeadline: row.revisionDeadline ? C.formatDateTime(row.revisionDeadline) : '',
      lastUrgedAt: row.lastUrgedAt ? C.formatDateTime(row.lastUrgedAtMs) : '',
      updatedAt: row.updatedAt ? C.formatDateTime(row.updatedAtMs) : ''
    }
  })
  return C.success(
    {
      items,
      total: (countRes && countRes.total) || 0,
      nextCursor: rows.length === pageSize && last ? C.encodeCursor(C.compositeCursor(last, 'updatedAtMs')) : null
    },
    undefined
  )
}

async function getSubmission(payload) {
  const task = await loadTask(payload.taskId)
  if (!payload.userId) throw new C.AppError(C.ERR.E_RULE_VIOLATION, '缺少 userId')
  const submissionId = `${task._id}__${payload.userId}`
  const row = await C.getDoc(db.collection(COLL.SUBMISSIONS), submissionId)
  if (!row) throw new C.AppError(C.ERR.E_NOT_FOUND, '该用户不在名单中')
  const filesRes = await db
    .collection(COLL.SUBMISSION_FILES)
    .where({ submissionId, status: 'active' })
    .orderBy('uploadedAtMs', 'asc')
    .limit(100)
    .get()
  const fileRows = filesRes.data || []
  const filesView = C.buildSubmissionFilesView(fileRows)
  const effectiveStatus = C.deriveSubmissionStatus(row, task, Date.now())
  return C.success({
    userId: payload.userId,
    user: row.userSnapshot || {},
    submission: {
      status: row.status,
      effectiveStatus,
      statusLabel: C.SUBMISSION_STATUS_LABELS[effectiveStatus] || '',
      version: row.version || 0,
      satisfied: !!row.satisfied,
      // P1-A：详情文件数与导出文件清单同源，pending 图片不再被静默过滤
      fileCount: filesView.total,
      pendingReviewCount: filesView.pendingReviewCount,
      ruleCounts: row.ruleCounts || {},
      submittedAt: row.submittedAt ? C.formatDateTime(row.submittedAt) : '',
      firstSubmittedAt: row.firstSubmittedAt ? C.formatDateTime(row.firstSubmittedAt) : '',
      reviewNote: row.reviewNote || '',
      revisionDeadline: row.revisionDeadline ? C.formatDateTime(row.revisionDeadline) : ''
    },
    files: fileRows.map((file) =>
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
    ),
    serverTime: Date.now()
  })
}

async function returnSubmission(ctx, payload, traceId) {
  const task = await loadTask(payload.taskId)
  if (task.status === 'archived') throw new C.AppError(C.ERR.E_TASK_STATE, '任务已作废')
  const submissionId = `${task._id}__${payload.userId}`
  const row = await C.getDoc(db.collection(COLL.SUBMISSIONS), submissionId)
  if (!row) throw new C.AppError(C.ERR.E_NOT_FOUND, '该用户不在名单中')
  if (row.status === 'pending' || row.status === 'overdue') {
    throw new C.AppError(C.ERR.E_TASK_STATE, '该用户尚未提交，无需退回')
  }
  const revisionInput = {
    note: payload.note,
    revisionDeadlineMs: payload.revisionDeadlineMs || C.toMinuteMs(payload.revisionDeadline)
  }
  const check = C.validateRevisionInput(revisionInput, task)
  if (!check.ok) throw new C.AppError(C.ERR.E_RULE_VIOLATION, check.errors[0].message, { errors: check.errors })
  await C.assertTextSafe({
    cloud,
    openid: ctx.openid,
    content: revisionInput.note,
    enabled: ctx.config.contentCheckEnabled !== false
  })

  const now = Date.now()
  const revisionSeq = (row.revisionSeq || 0) + 1
  const patch = {
    status: 'need_revision',
    reviewNote: String(revisionInput.note),
    reviewerId: ctx.openid,
    reviewerName: ctx.user.name || '',
    reviewedAt: new Date(now),
    reviewedAtMs: now,
    revisionDeadline: new Date(check.revisionDeadlineMs),
    revisionDeadlineMs: check.revisionDeadlineMs,
    revisionSeq,
    updatedAt: new Date(now),
    updatedAtMs: now
  }
  await db.collection(COLL.SUBMISSIONS).doc(submissionId).update({ data: patch })
  const updated = Object.assign({}, row, patch)

  const message = C.buildRevisionMessage(task, updated)
  await C.writeMessage(db, {
    userId: row.userId,
    type: message.type,
    taskId: task._id,
    taskTitle: task.title,
    title: message.title,
    content: message.content,
    bizKey: `revision:${task._id}:${revisionSeq}`
  })
  for (const channel of ['inbox']) {
    await C.writeReminderLog(db, {
      idempotencyKey: C.buildIdempotencyKey({
        type: 'revision',
        taskId: task._id,
        userId: row.userId,
        channel,
        seq: revisionSeq
      }),
      taskId: task._id,
      userId: row.userId,
      type: 'revision',
      channel,
      status: 'sent',
      operatorId: ctx.openid
    })
  }
  const sub = await C.sendSubscribe({
    cloud,
    openid: row.userId,
    config: ctx.config,
    templateKey: 'revision',
    task,
    submission: updated
  })
  const subStatus = sub.ok
    ? 'sent'
    : sub.skipped
      ? sub.errorCode === 'E_TEMPLATE_MISSING'
        ? 'skipped_no_template'
        : 'skipped_no_quota'
      : 'failed'
  await C.writeReminderLog(db, {
    idempotencyKey: C.buildIdempotencyKey({
      type: 'revision',
      taskId: task._id,
      userId: row.userId,
      channel: 'subscribe',
      seq: revisionSeq
    }),
    taskId: task._id,
    userId: row.userId,
    type: 'revision',
    channel: 'subscribe',
    status: subStatus,
    errorCode: sub.errorCode,
    errorMsg: sub.errorMsg,
    operatorId: ctx.openid
  })
  await C.writeAudit(db, {
    operatorId: ctx.openid,
    operatorName: ctx.user.name || '',
    action: 'revision',
    targetType: 'submission',
    targetId: submissionId,
    detail: { note: revisionInput.note, revisionDeadline: C.formatDateTime(check.revisionDeadlineMs) },
    traceId
  })
  return C.success(
    {
      submission: {
        status: 'need_revision',
        reviewNote: patch.reviewNote,
        revisionDeadline: C.formatDateTime(check.revisionDeadlineMs),
        revisionDeadlineMs: check.revisionDeadlineMs
      },
      serverTime: now
    },
    traceId
  )
}

async function urge(ctx, payload, traceId) {
  const task = await loadTask(payload.taskId)
  if (task.status === 'archived') throw new C.AppError(C.ERR.E_TASK_STATE, '任务已作废')
  const mode = payload.mode || 'pending'
  const now = Date.now()
  let rows = []

  if (mode === 'selected') {
    const ids = (payload.userIds || []).slice(0, C.LIMITS.urgeMaxUsers)
    if (!ids.length) throw new C.AppError(C.ERR.E_RULE_VIOLATION, '请选择要催办的人员')
    const submissionIds = ids.map((userId) => `${task._id}__${userId}`)
    const res = await db
      .collection(COLL.SUBMISSIONS)
      .where({ _id: _.in(submissionIds) })
      .limit(C.LIMITS.urgeMaxUsers)
      .get()
    rows = (res.data || []).filter((row) => ['pending', 'overdue', 'need_revision', 'revision_expired'].indexOf(row.status) >= 0)
  } else {
    const statuses = mode === 'need_revision' ? ['need_revision'] : ['pending', 'overdue']
    const res = await db
      .collection(COLL.SUBMISSIONS)
      .where({ taskId: task._id, status: _.in(statuses) })
      .orderBy('updatedAtMs', 'asc')
      .limit(C.LIMITS.urgeMaxUsers)
      .get()
    rows = res.data || []
  }

  if (rows.length > C.LIMITS.urgeMaxUsers) rows = rows.slice(0, C.LIMITS.urgeMaxUsers)
  const batchId = C.buildBatchId(task._id, now)
  let sent = 0
  let skipped = 0
  let failed = 0
  const subscribeDetail = { sent: 0, skipped: 0, failed: 0 }
  const names = []

  for (const row of rows) {
    // P2-5：只有“真正发出”的催办才计入 10 分钟限频，skipped 日志不能自我续期
    const recent = await db
      .collection(COLL.REMINDER_LOGS)
      .where({
        taskId: task._id,
        userId: row.userId,
        type: 'manual_urge',
        status: 'sent',
        createdAtMs: _.gt(now - C.LIMITS.urgeIntervalMs)
      })
      .limit(1)
      .get()
    if ((recent.data || []).length) {
      skipped += 1
      await C.writeReminderLog(db, {
        idempotencyKey: C.buildIdempotencyKey({
          type: 'manual_urge',
          taskId: task._id,
          userId: row.userId,
          channel: 'inbox',
          batchId
        }),
        taskId: task._id,
        userId: row.userId,
        type: 'manual_urge',
        channel: 'inbox',
        status: 'skipped_rate_limited',
        batchId,
        operatorId: ctx.openid
      })
      continue
    }

    try {
      const message = C.buildUrgeMessage(task, row)
      await C.writeMessage(db, {
        userId: row.userId,
        type: message.type,
        taskId: task._id,
        taskTitle: task.title,
        title: message.title,
        content: message.content,
        bizKey: `urge:${batchId}`
      })
      await C.writeReminderLog(db, {
        idempotencyKey: C.buildIdempotencyKey({
          type: 'manual_urge',
          taskId: task._id,
          userId: row.userId,
          channel: 'inbox',
          batchId
        }),
        taskId: task._id,
        userId: row.userId,
        type: 'manual_urge',
        channel: 'inbox',
        status: 'sent',
        batchId,
        operatorId: ctx.openid
      })
      await db
        .collection(COLL.SUBMISSIONS)
        .doc(row._id)
        .update({ data: { lastUrgedAt: new Date(now), lastUrgedAtMs: now } })

      const sub = await C.sendSubscribe({
        cloud,
        openid: row.userId,
        config: ctx.config,
        templateKey: row.status === 'need_revision' ? 'revision' : 'deadline',
        task,
        submission: row
      })
      const subStatus = sub.ok
        ? 'sent'
        : sub.skipped
          ? sub.errorCode === 'E_TEMPLATE_MISSING'
            ? 'skipped_no_template'
            : 'skipped_no_quota'
          : 'failed'
      await C.writeReminderLog(db, {
        idempotencyKey: C.buildIdempotencyKey({
          type: 'manual_urge',
          taskId: task._id,
          userId: row.userId,
          channel: 'subscribe',
          batchId
        }),
        taskId: task._id,
        userId: row.userId,
        type: 'manual_urge',
        channel: 'subscribe',
        status: subStatus,
        errorCode: sub.errorCode,
        errorMsg: sub.errorMsg,
        batchId,
        operatorId: ctx.openid
      })
      if (sub.ok) subscribeDetail.sent += 1
      else if (sub.skipped) subscribeDetail.skipped += 1
      else subscribeDetail.failed += 1

      sent += 1
      if (names.length < 3) names.push(row.userSnapshot ? row.userSnapshot.name : '')
    } catch (err) {
      console.error('[taskAdmin] 催办失败', row.userId, err && err.message)
      failed += 1
    }
  }

  await C.writeAudit(db, {
    operatorId: ctx.openid,
    operatorName: ctx.user.name || '',
    action: 'urge',
    targetType: 'task',
    targetId: task._id,
    detail: { mode, batchId, targets: rows.length, sent, skipped, failed },
    traceId
  })

  return C.success(
    {
      batchId,
      targetCount: rows.length,
      sent,
      skipped,
      failed,
      channelDetail: { inbox: { sent }, subscribe: subscribeDetail },
      names,
      serverTime: Date.now()
    },
    traceId
  )
}

async function listReminderLogs(payload) {
  const taskId = payload.taskId
  if (!taskId) throw new C.AppError(C.ERR.E_RULE_VIOLATION, '缺少 taskId')
  const match = { taskId }
  if (payload.type) match.type = payload.type
  if (Number.isFinite(payload.offsetMinutes)) match.offsetMinutes = payload.offsetMinutes
  const summaryRes = await db
    .collection(COLL.REMINDER_LOGS)
    .aggregate()
    .match(match)
    .group({
      _id: { offsetMinutes: '$offsetMinutes', channel: '$channel', status: '$status' },
      count: $.sum(1)
    })
    .end()
  const summary = ((summaryRes && summaryRes.list) || []).map((item) => ({
    id: `${item._id.offsetMinutes || 0}-${item._id.channel}-${item._id.status}`,
    offsetMinutes: item._id.offsetMinutes,
    channel: item._id.channel,
    status: item._id.status,
    count: item.count
  }))

  const pageSize = C.normalizePageSize(payload.pageSize, 20, 50)
  const cursor = C.decodeCursor(payload.cursor)
  const listWhere = C.cursorWhere(_, match, cursor, 'createdAtMs', 'desc')
  const res = await db
    .collection(COLL.REMINDER_LOGS)
    .where(listWhere)
    .orderBy('createdAtMs', 'desc')
    .orderBy('_id', 'desc')
    .limit(pageSize)
    .get()
  const rows = res.data || []
  const last = rows[rows.length - 1]
  return C.success(
    {
      summary,
      items: rows.map((row) => ({
        id: row._id,
        userId: row.userId,
        type: row.type,
        offsetMinutes: row.offsetMinutes,
        channel: row.channel,
        status: row.status,
        errorCode: row.errorCode || '',
        errorMsg: row.errorMsg || '',
        createdAt: C.formatDateTime(row.createdAtMs)
      })),
      nextCursor: rows.length === pageSize && last ? C.encodeCursor(C.compositeCursor(last, 'createdAtMs')) : null
    },
    undefined
  )
}

async function updateReminders(ctx, payload, traceId) {
  const task = await loadTask(payload.taskId)
  if (task.status === 'draft') throw new C.AppError(C.ERR.E_TASK_STATE, '草稿请在编辑页修改提醒设置')
  const patch = { updatedAt: new Date(), updatedAtMs: Date.now() }
  if (payload.offsets !== undefined) {
    const check = C.validateReminderOffsets(payload.offsets)
    if (!check.ok) throw new C.AppError(C.ERR.E_RULE_VIOLATION, check.message)
    patch.reminderOffsets = payload.offsets.slice(0, 3)
    // 追加/修改阈值时重新开窗（架构 6.4 / B-6）
    patch.reminderEpoch = (task.reminderEpoch || 1) + 1
  }
  if (payload.enabled !== undefined) patch.reminderEnabled = !!payload.enabled
  await db.collection(COLL.TASKS).doc(task._id).update({ data: patch })
  await syncReminderConfig(Object.assign({}, task, patch))
  await C.writeAudit(db, {
    operatorId: ctx.openid,
    operatorName: ctx.user.name || '',
    action: 'reminder_update',
    targetType: 'task',
    targetId: task._id,
    detail: { offsets: patch.reminderOffsets || task.reminderOffsets, enabled: patch.reminderEnabled },
    traceId
  })
  return C.success({ task: sanitizeTask(Object.assign({}, task, patch)) }, traceId)
}

async function searchUsers(payload) {
  const pageSize = C.normalizePageSize(payload.pageSize, 20, 50)
  const keyword = String(payload.keyword || '').trim()
  const filters = [{ role: 'user', status: 'active' }]
  if (keyword) {
    const re = db.RegExp({ regexp: C.regExpEscape(keyword), options: 'i' })
    filters.push(_.or([{ name: re }, { dept: re }, { studentNo: re }]))
  }
  const baseWhere = filters.length > 1 ? _.and(filters) : filters[0]
  const countRes = await db.collection(COLL.USERS).where(baseWhere).count()
  const cursor = C.decodeCursor(payload.cursor)
  const listWhere = C.cursorWhere(_, baseWhere, cursor, 'createdAtMs', 'asc')
  const res = await db
    .collection(COLL.USERS)
    .where(listWhere)
    .orderBy('createdAtMs', 'asc')
    .orderBy('_id', 'asc')
    .limit(pageSize)
    .get()
  const rows = res.data || []
  const last = rows[rows.length - 1]
  return C.success(
    {
      items: rows.map((user) => ({
        userId: user._id,
        name: user.name || '',
        dept: user.dept || '',
        studentNo: user.studentNo || '',
        role: user.role
      })),
      total: (countRes && countRes.total) || 0,
      nextCursor: rows.length === pageSize && last ? C.encodeCursor(C.compositeCursor(last, 'createdAtMs')) : null
    },
    undefined
  )
}

async function listAudit(payload) {
  const pageSize = C.normalizePageSize(payload.pageSize, 20, 50)
  const cursor = C.decodeCursor(payload.cursor)
  const base = {}
  if (payload.targetType) base.targetType = payload.targetType
  if (payload.targetId) base.targetId = payload.targetId
  if (payload.action) base.action = payload.action
  const where = C.cursorWhere(_, base, cursor, 'createdAtMs', 'desc')
  const res = await db
    .collection(COLL.AUDIT_LOGS)
    .where(where)
    .orderBy('createdAtMs', 'desc')
    .orderBy('_id', 'desc')
    .limit(pageSize)
    .get()
  const rows = res.data || []
  const last = rows[rows.length - 1]
  return C.success({
    items: rows.map((row) => ({
      id: row._id,
      operatorId: row.operatorId,
      operatorName: row.operatorName,
      action: row.action,
      targetType: row.targetType,
      targetId: row.targetId,
      detail: row.detail || {},
      // N4：把 detail 转成一行可读文本（含导出行数/格式/大小），日志弹层直接展示
      detailText: C.formatAuditDetail(row.detail),
      createdAt: C.formatDateTime(row.createdAtMs)
    })),
    nextCursor: rows.length === pageSize && last ? C.encodeCursor(C.compositeCursor(last, 'createdAtMs')) : null
  })
}

/* --------------------------------- 入口 ---------------------------------- */

exports.main = async function main(event) {
  const traceId = C.newTraceId()
  try {
    const { OPENID } = cloud.getWXContext()
    if (!OPENID) throw new C.AppError(C.ERR.E_AUTH_REQUIRED)
    const config = await C.loadAppConfig(db)
    // P1-7：admin 角色实时取自白名单，撤销后立即失效
    const actor = await C.resolveActor(db, OPENID, config)
    const user = actor.user
    const role = actor.role
    const action = (event && event.action) || ''
    C.assertActionAllowed('taskAdmin', action, role)
    const payload = (event && event.payload) || {}
    const ctx = { openid: OPENID, user: user || {}, config, role }

    switch (action) {
      case 'createDraft':
        return await createDraft(ctx, payload, traceId)
      case 'updateDraft':
        return await updateDraft(ctx, payload, traceId)
      case 'publish':
        return await publish(ctx, payload, traceId)
      case 'extendDeadline':
        return await extendDeadline(ctx, payload, traceId)
      case 'appendParticipants':
        return await appendParticipants(ctx, payload, traceId)
      case 'archive':
        return await archive(ctx, payload, traceId)
      case 'listTasks':
        return await listTasks(ctx, payload)
      case 'getTask':
        return await getTask(payload)
      case 'getStats':
        return await getStats(payload)
      case 'listParticipants':
        return await listParticipants(payload)
      case 'getSubmission':
        return await getSubmission(payload)
      case 'returnSubmission':
        return await returnSubmission(ctx, payload, traceId)
      case 'urge':
        return await urge(ctx, payload, traceId)
      case 'listReminderLogs':
        return await listReminderLogs(payload)
      case 'updateReminders':
        return await updateReminders(ctx, payload, traceId)
      case 'searchUsers':
        return await searchUsers(payload)
      case 'listAudit':
        return await listAudit(payload)
      case 'repairRoster':
        return await repairRoster(ctx, payload, traceId)
      default:
        throw new C.AppError(C.ERR.E_UNKNOWN_ACTION)
    }
  } catch (err) {
    return C.failure(err, traceId)
  }
}
