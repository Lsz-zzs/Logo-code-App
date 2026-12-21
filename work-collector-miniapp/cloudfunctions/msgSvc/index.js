'use strict'

/**
 * 云函数 msgSvc：站内消息列表、未读数、已读、订阅配额上报。
 */
const cloud = require('wx-server-sdk')
const C = require('@collector/common')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command
const $ = db.command.aggregate

async function listMessages(openid, payload) {
  const pageSize = C.normalizePageSize(payload.pageSize, 20, 50)
  const cursor = C.decodeCursor(payload.cursor)
  const type = payload.type || ''
  const types = Array.isArray(payload.types) ? payload.types.filter(Boolean) : []
  const where = { userId: openid }
  if (types.length) where.type = _.in(types)
  else if (type && type !== 'all') where.type = type
  // P0-2：复合游标，避免同一毫秒消息分页丢行
  const listWhere = C.cursorWhere(_, where, cursor, 'createdAtMs', 'desc')

  const res = await db
    .collection(C.COLLECTIONS.MESSAGES)
    .where(listWhere)
    .orderBy('createdAtMs', 'desc')
    .orderBy('_id', 'desc')
    .limit(pageSize)
    .get()
  const rows = res.data || []
  const last = rows[rows.length - 1]
  const items = rows.map((row) => ({
    id: row._id,
    type: row.type,
    taskId: row.taskId,
    taskTitle: row.taskTitle || '',
    title: row.title,
    content: row.content,
    read: !!row.readAtMs,
    createdAt: C.formatDateTime(row.createdAtMs),
    createdAtMs: row.createdAtMs
  }))
  return C.success(
    {
      items,
      nextCursor: rows.length === pageSize && last ? C.encodeCursor(C.compositeCursor(last, 'createdAtMs')) : null
    },
    undefined
  )
}

async function unreadCount(openid) {
  const totalRes = await db
    .collection(C.COLLECTIONS.MESSAGES)
    .where({ userId: openid, readAtMs: null })
    .count()
  const typeRes = await db
    .collection(C.COLLECTIONS.MESSAGES)
    .aggregate()
    .match({ userId: openid, readAtMs: null })
    .group({ _id: '$type', count: $.sum(1) })
    .end()
    .catch(() => ({ list: [] }))
  const byType = {}
  ;((typeRes && typeRes.list) || []).forEach((item) => {
    byType[item._id] = item.count
  })
  return C.success({ count: (totalRes && totalRes.total) || 0, byType })
}

async function markRead(openid, payload, traceId) {
  const now = Date.now()
  if (payload.all) {
    const res = await db
      .collection(C.COLLECTIONS.MESSAGES)
      .where({ userId: openid, readAtMs: null })
      .update({ data: { readAt: new Date(now), readAtMs: now } })
    return C.success({ updated: (res && res.stats && res.stats.updated) || 0, serverTime: now }, traceId)
  }
  const ids = Array.isArray(payload.ids) ? payload.ids.slice(0, 50) : []
  if (!ids.length) return C.success({ updated: 0, serverTime: now }, traceId)
  let updated = 0
  for (const id of ids) {
    try {
      // 只能改自己的消息：where 同时约束 userId
      const res = await db
        .collection(C.COLLECTIONS.MESSAGES)
        .where({ _id: id, userId: openid })
        .update({ data: { readAt: new Date(now), readAtMs: now } })
      updated += (res && res.stats && res.stats.updated) || 0
    } catch (err) {
      // 单条失败不影响其余
    }
  }
  return C.success({ updated, serverTime: now }, traceId)
}

async function reportSubQuota(openid, payload, traceId) {
  const templateId = String(payload.templateId || '')
  if (!templateId) throw new C.AppError(C.ERR.E_RULE_VIOLATION, '缺少模板 ID')
  const user = await C.loadUser(db, openid)
  if (!user) throw new C.AppError(C.ERR.E_AUTH_REQUIRED)
  const subQuota = Object.assign({}, user.subQuota || {})
  const current = Number(subQuota[templateId]) || 0
  subQuota[templateId] = payload.accepted ? current + 1 : current
  await db.collection(C.COLLECTIONS.USERS).doc(openid).update({
    data: { subQuota, updatedAt: new Date(), updatedAtMs: Date.now() }
  })
  return C.success({ subQuota }, traceId)
}

exports.main = async function main(event) {
  const traceId = C.newTraceId()
  try {
    const { OPENID } = cloud.getWXContext()
    if (!OPENID) throw new C.AppError(C.ERR.E_AUTH_REQUIRED)
    const config = await C.loadAppConfig(db)
    // P1-7：角色实时取自白名单
    const actor = await C.resolveActor(db, OPENID, config)
    const role = actor.role
    const action = (event && event.action) || ''
    C.assertActionAllowed('msgSvc', action, role)
    const payload = (event && event.payload) || {}

    if (action === 'list') return await listMessages(OPENID, payload)
    if (action === 'unreadCount') return await unreadCount(OPENID)
    if (action === 'markRead') return await markRead(OPENID, payload, traceId)
    if (action === 'reportSubQuota') return await reportSubQuota(OPENID, payload, traceId)
    throw new C.AppError(C.ERR.E_UNKNOWN_ACTION)
  } catch (err) {
    return C.failure(err, traceId)
  }
}
