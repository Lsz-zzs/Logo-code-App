'use strict'

/** 分页工具：云函数端单次 get 上限 100 条，用游标循环取尽（架构 3.1） */
function normalizePageSize(value, defaultValue, maxValue) {
  const def = Number.isFinite(defaultValue) ? defaultValue : 20
  const max = Number.isFinite(maxValue) ? maxValue : 100
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return def
  return Math.min(Math.floor(n), max)
}

function encodeCursor(obj) {
  if (!obj) return null
  try {
    return Buffer.from(JSON.stringify(obj), 'utf8').toString('base64')
  } catch (e) {
    return null
  }
}

function decodeCursor(cursor) {
  if (!cursor) return null
  try {
    return JSON.parse(Buffer.from(String(cursor), 'base64').toString('utf8'))
  } catch (e) {
    return null
  }
}

/**
 * 循环扫描：fetchPage(cursor, limit) 需返回 { items, nextCursor }。
 * 用于导出、统计、名单物化等“必须取尽”的场景，测试用内存假 db 验证无重复/遗漏。
 */
async function pagedScan(options) {
  const opts = options || {}
  const fetchPage = opts.fetchPage
  if (typeof fetchPage !== 'function') throw new Error('pagedScan 需要 fetchPage')
  const pageSize = normalizePageSize(opts.pageSize, 100, 100)
  const maxScan = normalizePageSize(opts.maxScan, 2000, 100000)
  const items = []
  let cursor = opts.cursor || null
  let batches = 0
  const seenCursors = {}

  while (items.length < maxScan) {
    const limit = Math.min(pageSize, maxScan - items.length)
    const page = await fetchPage(cursor, limit)
    batches += 1
    const pageItems = (page && page.items) || []
    pageItems.forEach((item) => items.push(item))
    const next = page && page.nextCursor
    if (!next) break
    if (seenCursors[next]) break
    seenCursors[next] = true
    cursor = next
    if (pageItems.length === 0) break
  }

  return { items, batches, nextCursor: cursor }
}

/** 内存数组游标分页（测试与假 db 共用） */
function slicePage(list, cursor, limit) {
  const offset = Number(cursor) || 0
  const size = normalizePageSize(limit, 20, 100)
  const items = list.slice(offset, offset + size)
  const nextOffset = offset + items.length
  return {
    items,
    nextCursor: nextOffset < list.length ? nextOffset : null
  }
}

module.exports = { normalizePageSize, encodeCursor, decodeCursor, pagedScan, slicePage }
