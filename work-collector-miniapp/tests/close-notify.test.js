'use strict'

/**
 * P1-C：2000 行、多任务同轮截止的广播必须分批、幂等、可续跑，最终全部收到。
 * 使用生产中同一份 drainBroadcast（common/lib/closeNotify）与复合游标过滤。
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const { drainBroadcast } = require('../cloudfunctions/common/lib/closeNotify')
const { isAfterCursor, compositeCursor } = require('../cloudfunctions/common/lib/pagination')

const NOW = 1766300000000
const ROOT = path.join(__dirname, '..')

function createWorld(taskIds, perTask) {
  const rows = []
  taskIds.forEach((taskId) => {
    for (let i = 0; i < perTask; i += 1) {
      rows.push({
        _id: `${taskId}__u${String(i).padStart(4, '0')}`,
        taskId,
        userId: `u${i}`,
        updatedAtMs: NOW // 同轮截止：全员同一毫秒
      })
    }
  })
  const tasks = {}
  taskIds.forEach((taskId) => {
    tasks[taskId] = { _id: taskId, title: `任务${taskId}`, status: 'closed', closedNotified: false, closedNotifyCursor: null, closedNotifyCount: 0 }
  })
  const messages = new Set()
  let clock = 0
  const now = () => clock

  async function runTask(taskId, budgetMs) {
    const task = tasks[taskId]
    if (task.closedNotified) return { done: true, sent: 0, pages: 0 }
    const result = await drainBroadcast({
      cursor: task.closedNotifyCursor,
      pageSize: 100,
      deadline: clock + budgetMs,
      now,
      cursorField: 'updatedAtMs',
      fetchPage: async (cursor, limit) => {
        clock += 1000 // 模拟一页的真实耗时，用于触达时间预算
        const items = rows
          .filter((row) => row.taskId === taskId && isAfterCursor(row, cursor, 'updatedAtMs', 'desc'))
          .sort((a, b) => {
            if (a.updatedAtMs !== b.updatedAtMs) return b.updatedAtMs - a.updatedAtMs
            return a._id < b._id ? 1 : -1
          })
          .slice(0, limit)
        const last = items[items.length - 1]
        return { items, nextCursor: items.length === limit && last ? compositeCursor(last, 'updatedAtMs') : null }
      },
      sendBatch: async (items) => {
        let added = 0
        items.forEach((row) => {
          const key = `${row.taskId}:${row.userId}`
          if (!messages.has(key)) {
            messages.add(key)
            added += 1
          }
        })
        return added
      },
      saveState: async ({ cursor, sentDelta }) => {
        task.closedNotifyCursor = cursor
        task.closedNotifyCount += sentDelta
      }
    })
    task.closedNotified = result.done
    if (result.done) task.closedNotifyCursor = null
    return result
  }

  return { rows, tasks, messages, runTask, now }
}

test('P1-C 2000 行 × 2 任务：首轮只发一部分，多轮续跑后全部收到且不重复', async () => {
  const world = createWorld(['t1', 't2'], 1000)
  const first = await world.runTask('t1', 3000)
  assert.equal(first.done, false, '首轮应在预算内主动让出')
  assert.ok(first.sent > 0 && first.sent < 1000, '必须分批发送')
  assert.equal(world.tasks.t1.closedNotifyCursor !== null, true, '必须持久化断点')

  let rounds = 0
  while (rounds < 50 && !(world.tasks.t1.closedNotified && world.tasks.t2.closedNotified)) {
    rounds += 1
    await world.runTask('t1', 3000)
    await world.runTask('t2', 3000)
  }
  assert.equal(world.tasks.t1.closedNotified, true)
  assert.equal(world.tasks.t2.closedNotified, true)
  assert.equal(world.messages.size, 2000, '2000 人必须全部收到')
  assert.equal(world.tasks.t1.closedNotifyCount, 1000)
  assert.equal(world.tasks.t2.closedNotifyCount, 1000)

  // 幂等：已完成任务重跑不再发消息
  const again = await world.runTask('t1', 3000)
  assert.equal(again.sent, 0)
  assert.equal(world.messages.size, 2000)
})

test('P1-C 同一轮预算内多任务共享时间，不会只发第一个任务', async () => {
  const world = createWorld(['ta', 'tb'], 300)
  await world.runTask('ta', 2000)
  await world.runTask('tb', 2000)
  assert.ok(world.tasks.ta.closedNotifyCount > 0)
  assert.ok(world.tasks.tb.closedNotifyCount > 0, '第二个任务也必须获得预算')
})

test('P1-C 结构回归：scheduler 使用预算 + closedNotified 标记续跑，worker 提供续跑入口', () => {
  const scheduler = fs.readFileSync(path.join(ROOT, 'cloudfunctions/scheduler/index.js'), 'utf8')
  assert.match(scheduler, /CLOSE_NOTIFY_BUDGET_MS/)
  assert.match(scheduler, /drainBroadcast/)
  assert.match(scheduler, /closedNotified: false/)
  assert.match(scheduler, /closedNotifyCursor/)
  assert.match(scheduler, /closedNotified: _.neq\(true\)/)
  assert.ok(!/summary\.messages \+= await broadcastTaskMessage/.test(scheduler), '不得再同步全量广播')

  const worker = fs.readFileSync(path.join(ROOT, 'cloudfunctions/worker/index.js'), 'utf8')
  assert.match(worker, /notifyClosedTask/)
  assert.match(worker, /drainBroadcast/)
})
