'use strict'

/**
 * P1-C / P1-1 / Y1：2000 行、多任务同轮截止的广播必须分批、幂等、可续跑，
 * 预算耗尽必须 done=false；多任务在共享预算下必须能轮转，不能饿死后续任务。
 * 使用生产中同一份 drainBroadcast（common/lib/closeNotify）与复合游标过滤。
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const { drainBroadcast, canAcquireLease } = require('../cloudfunctions/common/lib/closeNotify')
const { isAfterCursor, compositeCursor } = require('../cloudfunctions/common/lib/pagination')

const NOW = 1766300000000
const ROOT = path.join(__dirname, '..')

function createWorld(taskIds, perTask) {
  const rows = []
  taskIds.forEach((taskId, taskIndex) => {
    for (let i = 0; i < perTask; i += 1) {
      rows.push({
        _id: `${taskId}__u${String(i).padStart(4, '0')}`,
        taskId,
        userId: `u${i}`,
        updatedAtMs: NOW // 同轮截止：全员同一毫秒
      })
    }
    void taskIndex
  })
  const tasks = {}
  taskIds.forEach((taskId, index) => {
    tasks[taskId] = {
      _id: taskId,
      title: `任务${taskId}`,
      status: 'closed',
      closedAtMs: NOW + index,
      closedNotified: false,
      closedNotifyCursor: null,
      closedNotifyCount: 0,
      closedNotifyTouchedAtMs: 0
    }
  })
  const messages = new Set()
  let clock = 0
  const now = () => clock

  async function runTask(taskId, deadline) {
    const task = tasks[taskId]
    if (task.closedNotified) return { done: true, sent: 0, pages: 0 }
    const result = await drainBroadcast({
      cursor: task.closedNotifyCursor,
      pageSize: 100,
      deadline,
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
    else task.closedNotifyTouchedAtMs = clock
    return result
  }

  /** 与 scheduler.notifyPendingClosedTasks 同序：touchedAt 升序 + limit(10) + 共享 deadline */
  async function runSchedulerRound(budgetMs) {
    const deadline = clock + budgetMs
    const pending = Object.keys(tasks)
      .map((id) => tasks[id])
      .filter((task) => !task.closedNotified)
      .sort((a, b) => {
        if (a.closedNotifyTouchedAtMs !== b.closedNotifyTouchedAtMs) return a.closedNotifyTouchedAtMs - b.closedNotifyTouchedAtMs
        return a.closedAtMs - b.closedAtMs
      })
      .slice(0, 10) // DB limit(CLOSE_TASKS_PER_RUN)
    const results = []
    for (const task of pending) {
      if (clock >= deadline) {
        results.push({ taskId: task._id, done: false, sent: 0, skipped: true })
        continue
      }
      // eslint-disable-next-line no-await-in-loop
      const result = await runTask(task._id, deadline)
      results.push(Object.assign({ taskId: task._id }, result))
    }
    return results
  }

  return { rows, tasks, messages, runTask, runSchedulerRound, now }
}

test('P1-1 共享预算耗尽：t1 发 300、t2 发 0，t2 不得标记完成', async () => {
  const world = createWorld(['t1', 't2'], 1000)
  const deadline = world.now() + 3000
  const r1 = await world.runTask('t1', deadline)
  const r2 = await world.runTask('t2', deadline)
  assert.equal(r1.sent, 300)
  assert.equal(r1.done, false)
  assert.equal(r2.sent, 0)
  assert.equal(r2.done, false, '预算已耗尽时 done 必须为 false，否则会永久漏发')
  assert.equal(world.tasks.t2.closedNotified, false)
})

test('P1-1 边界：deadline 等于当前时间、maxPages=0 都不得返回 done=true', async () => {
  const world = createWorld(['t1'], 100)
  const zeroBudget = await world.runTask('t1', world.now())
  assert.equal(zeroBudget.done, false)
  assert.equal(zeroBudget.sent, 0)

  const zeroPages = await drainBroadcast({
    cursor: null,
    pageSize: 10,
    maxPages: 0,
    deadline: world.now() + 10000,
    now: world.now,
    fetchPage: async () => ({ items: [{ _id: 'x', updatedAtMs: NOW }], nextCursor: null }),
    sendBatch: async () => 1
  })
  assert.equal(zeroPages.done, false)
  assert.equal(zeroPages.pages, 0)
})

test('Y1 多任务公平性：共享预算轮转后两个任务都能完成', async () => {
  const world = createWorld(['t1', 't2'], 1000)
  let rounds = 0
  while (rounds < 60 && !(world.tasks.t1.closedNotified && world.tasks.t2.closedNotified)) {
    rounds += 1
    // eslint-disable-next-line no-await-in-loop
    await world.runSchedulerRound(3000)
  }
  assert.equal(world.tasks.t1.closedNotified, true)
  assert.equal(world.tasks.t2.closedNotified, true, '第二个任务必须获得后续轮次预算')
  assert.equal(world.messages.size, 2000, '2000 人必须全部收到')
  assert.equal(world.tasks.t1.closedNotifyCount, 1000)
  assert.equal(world.tasks.t2.closedNotifyCount, 1000)

  const again = await world.runTask('t1', world.now() + 3000)
  assert.equal(again.sent, 0, '已完成任务重跑不再发消息')
  assert.equal(world.messages.size, 2000)
})

test('Y3 租约判定：同 runner 名称的不同 invocationId 也不能并发抢占', () => {
  const now = 1766300000000
  assert.equal(canAcquireLease(null, now, 'inv-1'), false)
  assert.equal(canAcquireLease({ closedNotifyLeaseUntilMs: 0 }, now, 'inv-1'), true)
  assert.equal(canAcquireLease({ closedNotifyLeaseUntilMs: now - 1, closedNotifyRunner: 'scheduler' }, now, 'inv-1'), true)
  assert.equal(
    canAcquireLease({ closedNotifyLeaseUntilMs: now + 60000, closedNotifyRunner: 'inv-1' }, now, 'inv-1'),
    true,
    '同一 invocationId 重入可继续'
  )
  assert.equal(
    canAcquireLease({ closedNotifyLeaseUntilMs: now + 60000, closedNotifyRunner: 'inv-1' }, now, 'inv-2'),
    false,
    '不同 invocationId 即使 runner 名称相同也不可抢'
  )
})

test('Y1 12 个任务共享预算仍按 limit(10) 轮转完成', async () => {
  const ids = Array.from({ length: 12 }, (_, i) => `t${String(i).padStart(2, '0')}`)
  const world = createWorld(ids, 100)
  let rounds = 0
  while (rounds < 60 && ids.some((id) => !world.tasks[id].closedNotified)) {
    rounds += 1
    // eslint-disable-next-line no-await-in-loop
    await world.runSchedulerRound(3000)
  }
  assert.equal(rounds < 60, true, '12 个任务必须在有限轮次内完成')
  ids.forEach((id) => assert.equal(world.tasks[id].closedNotified, true, `${id} 未完成`))
  assert.equal(world.messages.size, 1200)
})

test('Y1 50 个任务共享预算：limit(10) 下也不会长期饿死', async () => {
  const ids = Array.from({ length: 50 }, (_, i) => `task${String(i).padStart(2, '0')}`)
  const world = createWorld(ids, 50)
  let rounds = 0
  while (rounds < 200 && ids.some((id) => !world.tasks[id].closedNotified)) {
    rounds += 1
    // eslint-disable-next-line no-await-in-loop
    await world.runSchedulerRound(3000)
  }
  assert.equal(ids.every((id) => world.tasks[id].closedNotified), true)
  assert.equal(world.messages.size, 2500)
  assert.ok(rounds > 5, '必须多轮才能完成，证明是分批轮转而非一次性全量')
})

test('P1-C/Y2/Y3 结构回归：预算 + 等值标记 + 租约 + worker 续跑入口', () => {
  const scheduler = fs.readFileSync(path.join(ROOT, 'cloudfunctions/scheduler/index.js'), 'utf8')
  assert.match(scheduler, /CLOSE_NOTIFY_BUDGET_MS/)
  assert.match(scheduler, /drainBroadcast/)
  assert.match(scheduler, /closedNotified: false/)
  assert.match(scheduler, /closedNotifyCursor/)
  assert.match(scheduler, /closedNotifyTouchedAtMs/)
  assert.match(scheduler, /orderBy\('closedNotifyTouchedAtMs', 'asc'\)/)
  assert.match(scheduler, /runTransaction/)
  assert.match(scheduler, /invocationId/)
  assert.match(scheduler, /bizKey: closedBizKey\(task\)/)
  assert.ok(!/closedNotified: _\.neq\(true\)/.test(scheduler), 'Y2：不得再用 neq + orderBy 组合')
  assert.ok(!/summary\.messages \+= await broadcastTaskMessage/.test(scheduler))
  assert.match(scheduler, /closeEpoch/)

  const worker = fs.readFileSync(path.join(ROOT, 'cloudfunctions/worker/index.js'), 'utf8')
  assert.match(worker, /notifyClosedTask/)
  assert.match(worker, /drainBroadcast/)
  assert.match(worker, /closedNotifyLeaseUntilMs/)
  assert.match(worker, /runTransaction/)
  assert.match(worker, /invocationId/)
})
