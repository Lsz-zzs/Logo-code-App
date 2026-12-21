'use strict'

/**
 * P0 广播分页回归：closeTasks / 延期会把全员写成同一毫秒，
 * 广播必须使用 (updatedAtMs, _id) 复合游标取尽，250 人不能只发前 100 人。
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const { pagedScan, isAfterCursor, compositeCursor } = require('../cloudfunctions/common/lib/pagination')

const ROOT = path.join(__dirname, '..')
const NOW = 1766300000000

/** 与 broadcast 内 fetchPage 等价的内存分页（cursorWhere + orderBy(updatedAtMs desc, _id desc)） */
function simulateBroadcast(all, pageSize) {
  return pagedScan({
    pageSize,
    maxScan: all.length,
    fetchPage: async (cursor, limit) => {
      const rows = all
        .filter((row) => isAfterCursor(row, cursor, 'updatedAtMs', 'desc'))
        .sort((a, b) => {
          if (a.updatedAtMs !== b.updatedAtMs) return b.updatedAtMs - a.updatedAtMs
          return a._id < b._id ? 1 : -1
        })
        .slice(0, limit)
      const last = rows[rows.length - 1]
      return { items: rows, nextCursor: rows.length === limit && last ? compositeCursor(last, 'updatedAtMs') : null }
    }
  })
}

test('P0 广播：250 行同毫秒全部触达，无重复无遗漏', async () => {
  const all = Array.from({ length: 250 }, (_, i) => ({
    _id: `t1__u${String(i).padStart(3, '0')}`,
    userId: `u${i}`,
    updatedAtMs: NOW
  }))
  const scan = await simulateBroadcast(all, 100)
  assert.equal(scan.items.length, 250, '广播必须取尽 250 人')
  assert.equal(new Set(scan.items.map((row) => row.userId)).size, 250, '不能重复')
  assert.equal(scan.items.filter((row) => row.userId === 'u0').length, 1)
  assert.equal(scan.items.filter((row) => row.userId === 'u249').length, 1)
})

test('P0 广播：250 行同毫秒在 pageSize=20 下同样取尽', async () => {
  const all = Array.from({ length: 250 }, (_, i) => ({
    _id: `t1__u${String(i).padStart(3, '0')}`,
    userId: `u${i}`,
    updatedAtMs: NOW
  }))
  const scan = await simulateBroadcast(all, 20)
  assert.equal(scan.items.length, 250)
  assert.equal(new Set(scan.items.map((row) => row._id)).size, 250)
})

test('P0 广播结构回归：两处广播均使用复合游标', () => {
  const files = ['cloudfunctions/scheduler/index.js', 'cloudfunctions/taskAdmin/index.js']
  files.forEach((relative) => {
    const source = fs.readFileSync(path.join(ROOT, relative), 'utf8')
    assert.match(source, /cursorWhere\(_, \{ taskId: task\._id \}, cursor, 'updatedAtMs', 'desc'\)/, `${relative} 未使用复合游标`)
    assert.match(source, /orderBy\('_id', 'desc'\)/, `${relative} 缺少 _id 排序`)
    assert.match(source, /compositeCursor\(last, 'updatedAtMs'\)/, `${relative} 未生成复合游标`)
    assert.ok(!/where\.updatedAtMs = _\.lt\(cursor\)/.test(source), `${relative} 仍有单字段游标`)
  })
})
