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
  return {
    _id: `${task._id}__${user._id}`,
    taskId: task._id,
    userId: user._id,
    status: 'pending',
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
    throw new C.AppError(C.ERR.E_UNKNOWN_ACTION, `未知任务：${job}`)
  } catch (err) {
    return C.failure(err, traceId)
  }
}
