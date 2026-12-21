'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const {
  normalizePageSize,
  encodeCursor,
  decodeCursor,
  pagedScan,
  slicePage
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
