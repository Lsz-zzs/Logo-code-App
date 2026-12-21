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
    // 复合游标是对象，必须序列化后判重；直接用对象作键会全部退化为 "[object Object]" 而提前停止
    const nextKey = typeof next === 'string' ? next : JSON.stringify(next)
    if (seenCursors[nextKey]) break
    seenCursors[nextKey] = true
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

/**
 * 复合游标（P0-2）：毫秒时间戳不唯一，批量置位后同毫秒记录会超过一页。
 * 统一用 (排序字段, _id) 作为唯一游标，禁止只用毫秒字段做 _.lt/_.gt。
 */
function compositeCursor(row, field) {
  if (!row || !row._id) return null
  return { value: row[field], id: row._id }
}

function isFiniteLike(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

/** 判断 row 是否严格位于游标之后（asc=升序扫描，desc=降序扫描），与 cursorWhere 语义一致 */
function isAfterCursor(row, cursor, field, order) {
  if (!row) return false
  if (!cursor || !isFiniteLike(cursor.value)) return true
  if (!isFiniteLike(row[field])) return true
  const asc = order !== 'desc'
  if (row[field] === cursor.value) {
    if (!cursor.id) return false
    return asc ? String(row._id) > String(cursor.id) : String(row._id) < String(cursor.id)
  }
  return asc ? row[field] > cursor.value : row[field] < cursor.value
}

/**
 * 构造数据库查询条件：基础条件 + (field, _id) 复合游标。
 * 生成 where 形如 _.and([base, _.or([{f: _.lt(v)}, {f: v, _id: _.lt(id)}])])。
 * 云函数必须同时 orderBy(field) + orderBy('_id')，否则数据库排序与游标语义不一致。
 */
function cursorWhere(command, base, cursor, field, order) {
  const baseWhere = base || {}
  if (!cursor || !isFiniteLike(cursor.value) || !cursor.id) return baseWhere
  const asc = order !== 'desc'
  const cmp = asc ? command.gt(cursor.value) : command.lt(cursor.value)
  const idCmp = asc ? command.gt(cursor.id) : command.lt(cursor.id)
  const tie = {}
  tie[field] = cursor.value
  tie._id = idCmp
  const primary = {}
  primary[field] = cmp
  return command.and([baseWhere, command.or([primary, tie])])
}

module.exports = {
  normalizePageSize,
  encodeCursor,
  decodeCursor,
  pagedScan,
  slicePage,
  compositeCursor,
  isAfterCursor,
  cursorWhere
}
