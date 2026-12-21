'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const {
  normalizePageSize,
  encodeCursor,
  decodeCursor,
  pagedScan,
  slicePage,
  compositeCursor,
  isAfterCursor,
  cursorWhere
} = require('../cloudfunctions/common/lib/pagination')

test('pageSize 归一化：默认值与上限', () => {
  assert.equal(normalizePageSize(undefined, 20, 100), 20)
  assert.equal(normalizePageSize(0, 20, 100), 20)
  assert.equal(normalizePageSize(500, 20, 100), 100)
  assert.equal(normalizePageSize('15', 20, 100), 15)
})

test('游标编解码', () => {
  const cursor = encodeCursor({ updatedAtMs: 1766300000000, id: 'x' })
  assert.deepEqual(decodeCursor(cursor), { updatedAtMs: 1766300000000, id: 'x' })
  assert.equal(encodeCursor(null), null)
  assert.equal(decodeCursor('not-base64-json'), null)
})

test('分页循环：2000 行分 20 批取尽，无重复无遗漏', async () => {
  const all = Array.from({ length: 2000 }, (_, i) => ({ id: i }))
  const result = await pagedScan({
    pageSize: 100,
    maxScan: 2000,
    fetchPage: async (cursor, limit) => slicePage(all, cursor, limit)
  })
  assert.equal(result.items.length, 2000)
  assert.equal(result.batches, 20)
  const ids = new Set(result.items.map((item) => item.id))
  assert.equal(ids.size, 2000)
  assert.equal(result.items[0].id, 0)
  assert.equal(result.items[1999].id, 1999)
})

test('分页循环：提前结束与空页保护', async () => {
  let calls = 0
  const result = await pagedScan({
    pageSize: 10,
    maxScan: 100,
    fetchPage: async () => {
      calls += 1
      return { items: [], nextCursor: 'same' }
    }
  })
  assert.equal(result.items.length, 0)
  assert.ok(calls <= 2)
})

test('slicePage 游标分页', () => {
  const list = Array.from({ length: 25 }, (_, i) => i)
  const first = slicePage(list, null, 20)
  assert.equal(first.items.length, 20)
  assert.equal(first.nextCursor, 20)
  const second = slicePage(list, first.nextCursor, 20)
  assert.equal(second.items.length, 5)
  assert.equal(second.nextCursor, null)
})

/** 按复合游标语义分页（与 cursorWhere + orderBy(field, _id) 等价的内存实现） */
function pageByComposite(all, cursor, field, order, size) {
  const rows = all
    .filter((row) => isAfterCursor(row, cursor, field, order))
    .sort((a, b) => {
      if (a[field] !== b[field]) return order === 'desc' ? b[field] - a[field] : a[field] - b[field]
      return order === 'desc' ? (a._id < b._id ? 1 : -1) : a._id < b._id ? -1 : 1
    })
    .slice(0, size)
  const last = rows[rows.length - 1]
  return { items: rows, nextCursor: rows.length === size && last ? compositeCursor(last, field) : null }
}

test('P0-2 复合游标：45 行同毫秒降序分页，第二页非空且取尽', () => {
  const sameMs = 1797826000000
  const all = Array.from({ length: 45 }, (_, i) => ({
    _id: `t1__u${String(i).padStart(2, '0')}`,
    userId: `u${i}`,
    updatedAtMs: sameMs
  }))
  const first = pageByComposite(all, null, 'updatedAtMs', 'desc', 20)
  assert.equal(first.items.length, 20)
  const second = pageByComposite(all, first.nextCursor, 'updatedAtMs', 'desc', 20)
  assert.equal(second.items.length, 20, '第二页不能为空')
  const third = pageByComposite(all, second.nextCursor, 'updatedAtMs', 'desc', 20)
  assert.equal(third.items.length, 5)
  assert.equal(third.nextCursor, null)
  const ids = new Set([].concat(first.items, second.items, third.items).map((row) => row._id))
  assert.equal(ids.size, 45, '同毫秒记录不能重复或遗漏')
})

test('P0-2 复合游标：升序导出扫描同样不丢同毫秒行', () => {
  const all = Array.from({ length: 45 }, (_, i) => ({
    _id: `u${String(i).padStart(2, '0')}`,
    updatedAtMs: 1797826000000
  }))
  const first = pageByComposite(all, null, 'updatedAtMs', 'asc', 20)
  const second = pageByComposite(all, first.nextCursor, 'updatedAtMs', 'asc', 20)
  assert.equal(second.items.length, 20)
  assert.equal(second.items[0]._id, 'u20')
})

test('P0-2 cursorWhere：无游标返回基础条件，有游标生成 and(or(...)) 复合条件', () => {
  const cmd = {
    gt: (value) => ({ op: 'gt', value }),
    lt: (value) => ({ op: 'lt', value }),
    and: (list) => ({ op: 'and', list }),
    or: (list) => ({ op: 'or', list })
  }
  const base = { taskId: 't1' }
  assert.deepEqual(cursorWhere(cmd, base, null, 'updatedAtMs', 'desc'), base)
  const where = cursorWhere(cmd, base, { value: 100, id: 'abc' }, 'updatedAtMs', 'desc')
  assert.equal(where.op, 'and')
  assert.deepEqual(where.list[0], base)
  assert.equal(where.list[1].op, 'or')
  assert.deepEqual(where.list[1].list[0], { updatedAtMs: { op: 'lt', value: 100 } })
  assert.deepEqual(where.list[1].list[1], { updatedAtMs: 100, _id: { op: 'lt', value: 'abc' } })
})
