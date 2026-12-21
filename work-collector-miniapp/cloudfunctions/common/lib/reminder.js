'use strict'

const { LIMITS } = require('./constants')

/**
 * 阈值窗口：remaining 为距截止分钟数；只发“最近的那个窗口”（架构 6.2 / B-5）。
 * 返回命中的 offsetMinutes，没有窗口返回 null。
 */
function computeReminderOffset(remainingMinutes, offsets) {
  const remain = Number(remainingMinutes)
  if (!Number.isFinite(remain) || remain <= 0) return null
  const candidates = (Array.isArray(offsets) ? offsets : []).filter((offset) => {
    return Number.isFinite(offset) && offset >= LIMITS.minReminderMinutes && remain <= offset
  })
  if (candidates.length === 0) return null
  return Math.min.apply(null, candidates)
}

/**
 * 幂等键（直接作为 reminder_logs 的 _id，插入冲突即视为已发送）：
 * 阈值：t:{taskId}:{userId}:{offset}:{channel}:e{epoch}
 * 催办：u:{taskId}:{userId}:{batchId}:{channel}
 * 退回：r:{taskId}:{userId}:{seq}:{channel}
 */
function buildIdempotencyKey(params) {
  const p = params || {}
  const { type, taskId, userId, offsetMinutes, channel, epoch, batchId, seq } = p
  if (!taskId || !userId || !channel) {
    throw new Error('buildIdempotencyKey: taskId/userId/channel 不能为空')
  }
  if (type === 'threshold') {
    if (!Number.isFinite(offsetMinutes)) throw new Error('阈值提醒缺少 offsetMinutes')
    const e = Number.isFinite(epoch) && epoch > 0 ? epoch : 1
    return `t:${taskId}:${userId}:${offsetMinutes}:${channel}:e${e}`
  }
  if (type === 'manual_urge') {
    if (!batchId) throw new Error('催办缺少 batchId')
    return `u:${taskId}:${userId}:${batchId}:${channel}`
  }
  if (type === 'revision') {
    const s = Number.isFinite(seq) ? seq : 1
    return `r:${taskId}:${userId}:${s}:${channel}`
  }
  throw new Error(`未知提醒类型：${type}`)
}

/** 10 分钟内是否已催办过 */
function isRateLimited(lastUrgeMs, nowMs, intervalMs) {
  if (!Number.isFinite(lastUrgeMs)) return false
  const interval = Number.isFinite(intervalMs) ? intervalMs : LIMITS.urgeIntervalMs
  return nowMs - lastUrgeMs < interval
}

/** 已满足必填的用户不再提醒（AC-H-04） */
function shouldSkipThreshold(submission) {
  if (!submission) return { skip: true, reason: 'not_found' }
  if (submission.satisfied) return { skip: true, reason: 'skipped_satisfied' }
  if (submission.status !== 'pending' && submission.status !== 'need_revision') {
    return { skip: true, reason: 'not_pending' }
  }
  return { skip: false, reason: '' }
}

/** 剩余分钟数（可为负，负数表示已截止） */
function remainingMinutes(deadlineMs, nowMs) {
  if (!Number.isFinite(deadlineMs)) return null
  return (deadlineMs - nowMs) / 60000
}

function buildBatchId(taskId, nowMs) {
  return `b_${taskId}_${nowMs}_${Math.random().toString(36).slice(2, 8)}`
}

module.exports = {
  computeReminderOffset,
  buildIdempotencyKey,
  isRateLimited,
  shouldSkipThreshold,
  remainingMinutes,
  buildBatchId
}
