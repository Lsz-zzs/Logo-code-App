'use strict'

/**
 * 云函数 worker：名单物化（大名单分片）与批量消息。
 * 只接受云函数内部调用；小程序端直接调用会被拒绝（架构 3.3.9）。
 */
const cloud = require('wx-server-sdk')
const C = require('@collector/common')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command
const COLL = C.COLLECTIONS
const BUDGET_MS = 40000

function snapshotOf(user) {
  return {
    name: user.name || '',
    dept: user.dept || '',
    studentNo: user.studentNo || '',
    phone: user.phone || ''
  }
}

function rosterRow(task, user, now) {
  const snapshot = snapshotOf(user)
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

async function writeChunk(task, users, now) {
  const rows = users.map((user) => rosterRow(task, user, now))
  const inserted = await C.batchInsert(db.collection(COLL.SUBMISSIONS), rows, 20)
  const message = C.buildTaskPublishedMessage(task)
  for (const group of C.chunk(users, 20)) {
    // eslint-disable-next-line no-await-in-loop
    await Promise.all(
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
  }
  return inserted
}

async function loadUsersByIds(ids) {
  const list = []
  for (const group of C.chunk(Array.from(new Set(ids || [])), 20)) {
    // eslint-disable-next-line no-await-in-loop
    const res = await db.collection(COLL.USERS).where({ _id: _.in(group) }).get()
    ;(res.data || []).forEach((user) => list.push(user))
  }
  return list.filter((user) => user.role === 'user' && user.status === 'active')
}

async function materializeRoster(taskId) {
  const task = await C.getDoc(db.collection(COLL.TASKS), taskId)
  if (!task) throw new C.AppError(C.ERR.E_NOT_FOUND)
  if (task.rosterState === 'ready') {
    return { done: true, rosterCount: task.rosterCount || 0, inserted: 0 }
  }
  const now = Date.now()
  const start = Date.now()
  let inserted = 0

  if (task.scopeType === 'assigned') {
    const users = await loadUsersByIds(task.participantIds || [])
    let index = Number(task.rosterCursorIndex) || 0
    while (index < users.length && Date.now() - start < BUDGET_MS) {
      const chunk = users.slice(index, index + 100)
      // eslint-disable-next-line no-await-in-loop
      inserted += await writeChunk(task, chunk, now)
      index += chunk.length
      // eslint-disable-next-line no-await-in-loop
      await db.collection(COLL.TASKS).doc(task._id).update({
        data: { rosterCursorIndex: index, rosterState: 'building', updatedAt: new Date(), updatedAtMs: Date.now() }
      })
    }
    const done = index >= users.length
    if (done) {
      const countRes = await db.collection(COLL.SUBMISSIONS).where({ taskId: task._id }).count()
      await db.collection(COLL.TASKS).doc(task._id).update({
        data: {
          rosterState: 'ready',
          rosterCount: (countRes && countRes.total) || 0,
          rosterCursorIndex: 0,
          updatedAt: new Date(),
          updatedAtMs: Date.now()
        }
      })
      return { done: true, rosterCount: (countRes && countRes.total) || 0, inserted }
    }
    return { done: false, remaining: users.length - index, inserted }
  }

  let cursor = null
  if (Number(task.rosterCursorMs)) {
    cursor = { value: Number(task.rosterCursorMs), id: task.rosterCursorId || '' }
  }
  let done = false
  while (Date.now() - start < BUDGET_MS) {
    // P0-2：全员扫描使用 (createdAtMs, _id) 复合游标，同毫秒注册的用户不会被跳过
    const where = C.cursorWhere(_, { role: 'user', status: 'active' }, cursor, 'createdAtMs', 'asc')
    // eslint-disable-next-line no-await-in-loop
    const res = await db
      .collection(COLL.USERS)
      .where(where)
      .orderBy('createdAtMs', 'asc')
      .orderBy('_id', 'asc')
      .limit(100)
      .get()
    const users = res.data || []
    if (!users.length) {
      done = true
      break
    }
    // eslint-disable-next-line no-await-in-loop
    inserted += await writeChunk(task, users, now)
    const next = C.compositeCursor(users[users.length - 1], 'createdAtMs')
    cursor = next
    // eslint-disable-next-line no-await-in-loop
    await db.collection(COLL.TASKS).doc(task._id).update({
      data: {
        rosterCursorMs: next ? next.value : 0,
        rosterCursorId: next ? next.id : '',
        rosterState: 'building',
        updatedAt: new Date(),
        updatedAtMs: Date.now()
      }
    })
    if (users.length < 100) {
      done = true
      break
    }
  }

  if (done) {
    const countRes = await db.collection(COLL.SUBMISSIONS).where({ taskId: task._id }).count()
    await db.collection(COLL.TASKS).doc(task._id).update({
      data: {
        rosterState: 'ready',
        rosterCount: (countRes && countRes.total) || 0,
        rosterCursorMs: 0,
        rosterCursorId: '',
        updatedAt: new Date(),
        updatedAtMs: Date.now()
      }
    })
    return { done: true, rosterCount: (countRes && countRes.total) || 0, inserted }
  }
  return { done: false, rosterCursorMs: cursor ? cursor.value : 0, inserted }
}

async function bulkNotify(payload) {
  const userIds = payload.userIds || []
  const taskId = payload.taskId || ''
  const task = taskId ? await C.getDoc(db.collection(COLL.TASKS), taskId) : null
  let count = 0
  for (const group of C.chunk(userIds, 20)) {
    // eslint-disable-next-line no-await-in-loop
    const results = await Promise.all(
      group.map((userId) =>
        C.writeMessage(db, {
          userId,
          type: payload.type,
          taskId,
          taskTitle: task ? task.title : '',
          title: payload.title,
          content: payload.content,
          bizKey: payload.bizKey || ''
        })
      )
    )
    count += results.filter(Boolean).length
  }
  return { sent: count, total: userIds.length }
}

/**
 * P1-C：大名单截止通知续跑。scheduler 每 5 分钟按预算推进，超大任务可由运维/管理端
 * 直接调用本 action 用 40s 预算继续，断点保存在 task.closedNotifyCursor。
 */
async function notifyClosedTask(taskId) {
  const task = await C.getDoc(db.collection(COLL.TASKS), taskId)
  if (!task) throw new C.AppError(C.ERR.E_NOT_FOUND)
  if (task.status !== 'closed') return { done: false, reason: 'not_closed', sent: 0 }
  if (task.closedNotified === true) return { done: true, sent: 0, pages: 0 }
  const invocationId = C.newTraceId()
  // Y3：事务内抢占租约，每次调用使用唯一 invocationId（同一 runner 并发也互斥）
  let leased = null
  try {
    leased = await db.runTransaction(async (transaction) => {
      const doc = await transaction.collection(COLL.TASKS).doc(taskId).get()
      const current = (doc && doc.data) || null
      if (!current) return null
      const at = Date.now()
      if (!C.canAcquireLease(current, at, invocationId)) return null
      const leaseUntil = at + 60000
      await transaction.collection(COLL.TASKS).doc(taskId).update({
        data: { closedNotifyLeaseUntilMs: leaseUntil, closedNotifyRunner: invocationId, updatedAt: new Date(at), updatedAtMs: at }
      })
      return Object.assign({}, current, { closedNotifyRunner: invocationId, closedNotifyLeaseUntilMs: leaseUntil })
    })
  } catch (err) {
    console.warn('[worker] 截止通知租约抢占失败', taskId, err && err.message)
    return { done: false, reason: 'locked', sent: 0, pages: 0 }
  }
  if (!leased) return { done: false, reason: 'locked', sent: 0, pages: 0 }
  const owned = Date.now()
  const message = C.buildTaskClosedMessage(leased)
  const bizKey = `task_closed:${leased._id}:e${leased.closeEpoch || 1}`
  const updateOwned = async (data) => {
    const res = await db.collection(COLL.TASKS).where({ _id: leased._id, closedNotifyRunner: invocationId }).update({ data })
    return (res && res.stats && res.stats.updated) || 0
  }
  const result = await C.drainBroadcast({
    cursor: leased.closedNotifyCursor || null,
    pageSize: 100,
    deadline: owned + BUDGET_MS,
    cursorField: 'updatedAtMs',
    fetchPage: async (cursor, limit) => {
      const where = C.cursorWhere(_, { taskId: leased._id }, cursor, 'updatedAtMs', 'desc')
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
    },
    sendBatch: async (rows) => {
      let added = 0
      for (const group of C.chunk(rows, 20)) {
        // eslint-disable-next-line no-await-in-loop
        const results = await Promise.all(
          group.map((row) =>
            C.writeMessage(db, {
              userId: row.userId,
              type: message.type,
              taskId: leased._id,
              taskTitle: leased.title,
              title: message.title,
              content: message.content,
              bizKey
            })
          )
        )
        added += results.filter(Boolean).length
      }
      return added
    },
    saveState: async ({ cursor, sentDelta }) => {
      const data = {
        closedNotifyCursor: cursor,
        closedNotified: false,
        closedNotifyTouchedAtMs: Date.now(),
        updatedAt: new Date(),
        updatedAtMs: Date.now()
      }
      if (sentDelta > 0) data.closedNotifyCount = _.inc(sentDelta)
      await updateOwned(data)
    }
  })
  if (result.done) {
    // P2-3：按当前 closeEpoch 的 bizKey 对账，避免跨轮过计
    let delivered = 0
    try {
      const countRes = await db
        .collection(COLL.MESSAGES)
        .where({ taskId: leased._id, type: C.MESSAGE_TYPES.TASK_CLOSED, bizKey })
        .count()
      delivered = (countRes && countRes.total) || 0
    } catch (err) {
      delivered = (leased.closedNotifyCount || 0) + result.sent
    }
    await updateOwned({
      closedNotified: true,
      closedNotifyCursor: null,
      closedNotifyCount: delivered,
      closedNotifiedAtMs: Date.now(),
      closedNotifyLeaseUntilMs: 0,
      updatedAt: new Date(),
      updatedAtMs: Date.now()
    })
  } else {
    await updateOwned({
      closedNotified: false,
      closedNotifyCursor: result.cursor,
      closedNotifyTouchedAtMs: Date.now(),
      updatedAt: new Date(),
      updatedAtMs: Date.now()
    })
  }
  return { done: result.done, sent: result.sent, pages: result.pages }
}

/**
 * P1-01：修改期过期落库。scheduler 每 5 分钟扫一批，大表/定时器停摆时
 * 运维或管理端可直接调本 job 补扫（不限定任务状态）。
 * 注意：走的是 common 的单轮上限（1000 行、无时间预算），返回 truncated=true
 * 表示还有剩余，需要再次调用直到 false；不是 40 秒时间预算模型。
 */
async function expireRevisions() {
  const now = Date.now()
  return C.runRevisionExpiry(db, _, now)
}

exports.main = async function main(event) {
  const traceId = C.newTraceId()
  try {
    const ctx = cloud.getWXContext()
    const source = ctx.SOURCE || ctx.source || ''
    const internal = !ctx.OPENID || source === 'wx_server' || source === 'cloudfunction'
    if (!internal) {
      const user = await C.loadUser(db, ctx.OPENID)
      const config = await C.loadAppConfig(db)
      if (C.roleOf(user) !== 'admin' || C.resolveRole(ctx.OPENID, config) !== 'admin') {
        throw new C.AppError(C.ERR.E_FORBIDDEN)
      }
      // P2-5：管理员入口同样必须已同意隐私，未同意不得处理名单/消息等 PII
      C.assertPrivacy(user)
    }
    const job = (event && event.job) || ''
    if (job === 'materializeRoster') {
      const result = await materializeRoster(event.taskId)
      return C.success(Object.assign({ job }, result), traceId)
    }
    if (job === 'bulkNotify') {
      const result = await bulkNotify(event)
      return C.success(Object.assign({ job }, result), traceId)
    }
    if (job === 'notifyClosedTask') {
      const result = await notifyClosedTask(event.taskId)
      return C.success(Object.assign({ job }, result), traceId)
    }
    if (job === 'expireRevisions') {
      const result = await expireRevisions()
      return C.success(Object.assign({ job }, result), traceId)
    }
    throw new C.AppError(C.ERR.E_UNKNOWN_ACTION, `未知任务：${job}`)
  } catch (err) {
    return C.failure(err, traceId)
  }
}
