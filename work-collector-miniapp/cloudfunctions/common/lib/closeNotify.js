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
  const maxPages = normalizePageSize(opts.maxPages, 2000, 100000)
  let cursor = opts.cursor || null
  let sent = 0
  let pages = 0

  while (nowFn() < deadline && pages < maxPages) {
    // eslint-disable-next-line no-await-in-loop
    const page = await opts.fetchPage(cursor, pageSize)
    const rows = (page && page.items) || []
    if (!rows.length) return { done: true, cursor: null, sent, pages }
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
    if (!next) return { done: true, cursor: null, sent, pages }
  }
  return { done: !cursor, cursor, sent, pages }
}

module.exports = { drainBroadcast }
