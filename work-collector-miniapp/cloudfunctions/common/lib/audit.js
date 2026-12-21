'use strict'

const { COLLECTIONS } = require('./constants')

/** 审计日志：只写不改；失败不阻断主流程 */
async function writeAudit(db, entry) {
  const now = Date.now()
  const data = {
    operatorId: entry.operatorId || '',
    operatorName: entry.operatorName || '',
    action: entry.action,
    targetType: entry.targetType || '',
    targetId: entry.targetId || '',
    detail: entry.detail || {},
    traceId: entry.traceId || '',
    createdAt: new Date(now),
    createdAtMs: now
  }
  try {
    await db.collection(COLLECTIONS.AUDIT_LOGS).add({ data })
    return true
  } catch (err) {
    console.error('[audit] 写入失败', err && err.message)
    return false
  }
}

module.exports = { writeAudit }
