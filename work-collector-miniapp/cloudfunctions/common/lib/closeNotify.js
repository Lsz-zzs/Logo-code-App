'use strict'

const { compositeCursor, normalizePageSize } = require('./pagination')

/**
 * P1-C：可续跑的分页广播。
 * - 每页处理完立即把 (游标, 已发条数) 落库，进程超时/崩溃后下一轮从断点继续；
 * - deadline 为绝对毫秒时间预算，到点即返回 done=false，由定时器下一轮续跑；
 * - 幂等由调用方 bizKey 保证（本站内消息 writeMessage 会先查重）。
 *
 * options: { cursor, pageSize, deadline, cursorField, fetchPage, sendBatch, saveState, now, maxPages }
 * fetchPage(cursor, limit) -> { items, nextCursor }
 * sendBatch(rows) -> 新增条数
 * saveState({ cursor, sentDelta }) -> 持久化进度
 */
async function drainBroadcast(options) {
  const opts = options || {}
  const nowFn = typeof opts.now === 'function' ? opts.now : Date.now
  const pageSize = normalizePageSize(opts.pageSize, 100, 100)
  const cursorField = opts.cursorField || 'updatedAtMs'
  const deadline = typeof opts.deadline === 'number' ? opts.deadline : nowFn() + 15000
  const maxPages =
    typeof opts.maxPages === 'number' ? Math.max(0, Math.min(Math.floor(opts.maxPages), 100000)) : 2000
  let cursor = opts.cursor || null
  let sent = 0
  let pages = 0
  // P1-1：done 只表示“已取到空页或 nextCursor=null”，与 cursor 是否为空解耦。
  // 预算在进入循环前已耗尽时必须 done=false，否则调用方会误置 closedNotified 导致永久漏发。
  let finished = false

  while (nowFn() < deadline && pages < maxPages) {
    // eslint-disable-next-line no-await-in-loop
    const page = await opts.fetchPage(cursor, pageSize)
    const rows = (page && page.items) || []
    if (!rows.length) {
      finished = true
      break
    }
    // eslint-disable-next-line no-await-in-loop
    const added = Number(await opts.sendBatch(rows)) || 0
    sent += added
    pages += 1
    const next =
      page && page.nextCursor !== undefined
        ? page.nextCursor
        : rows.length === pageSize
          ? compositeCursor(rows[rows.length - 1], cursorField)
          : null
    cursor = next
    if (opts.saveState) {
      // eslint-disable-next-line no-await-in-loop
      await opts.saveState({ cursor, sentDelta: added, sent })
    }
    if (!next) {
      finished = true
      break
    }
  }
  return { done: finished, cursor: finished ? null : cursor, sent, pages }
}

/**
 * Y3：租约是否可被 invokeId 抢占。
 * - 无租约/已过期 → 可抢；
 * - 同一 invocationId（重入）→ 可继续；
 * - 其他 invocationId 即使 runner 名称相同（如两个 scheduler 实例）也不可抢。
 */
function canAcquireLease(task, now, invocationId) {
  if (!task) return false
  const until = Number(task.closedNotifyLeaseUntilMs) || 0
  if (until <= now) return true
  return !!invocationId && task.closedNotifyRunner === invocationId
}

module.exports = { drainBroadcast, canAcquireLease }
