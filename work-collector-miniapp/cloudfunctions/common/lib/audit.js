'use strict'

const { COLLECTIONS } = require('./constants')

const DETAIL_LABELS = {
  rowCount: '行数',
  format: '格式',
  size: '大小',
  added: '新增',
  rosterCount: '名单人数',
  notified: '通知',
  title: '名称',
  scopeType: '范围',
  reason: '原因',
  note: '说明',
  purpose: '用途',
  exportId: '导出ID',
  from: '原值',
  to: '新值',
  fileName: '文件'
}

function detailValue(key, value) {
  if (key === 'size' && Number(value) > 0) {
    const mb = Number(value) / 1024 / 1024
    return mb >= 1 ? `${mb.toFixed(1)}MB` : `${Math.max(Math.round(Number(value) / 1024), 1)}KB`
  }
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value).slice(0, 60)
    } catch (err) {
      return ''
    }
  }
  return String(value)
}

/** P2 N4：把审计 detail 转成一行可读文本，导出等操作可在日志里看到行数/格式/大小 */
function formatAuditDetail(detail) {
  if (!detail || typeof detail !== 'object') return ''
  const parts = []
  Object.keys(DETAIL_LABELS).forEach((key) => {
    const value = detail[key]
    if (value === undefined || value === null || value === '') return
    const text = detailValue(key, value)
    if (text) parts.push(`${DETAIL_LABELS[key]} ${text}`)
  })
  return parts.join(' · ').slice(0, 160)
}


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

module.exports = { writeAudit, formatAuditDetail }
