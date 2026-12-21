'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const {
  computeReminderOffset,
  buildIdempotencyKey,
  isRateLimited,
  shouldSkipThreshold,
  remainingMinutes,
  buildBatchId
} = require('../cloudfunctions/common/lib/reminder')

test('阈值窗口：距截止 20 小时，只有 24h 窗口命中', () => {
  assert.equal(computeReminderOffset(1200, [1440, 60]), 1440)
})

test('阈值窗口：距截止 25 分钟，只发最近窗口（1h）', () => {
  assert.equal(computeReminderOffset(25, [1440, 60]), 60)
})

test('阈值窗口：距截止 30 分钟且 24h 已发，命中 1h', () => {
  assert.equal(computeReminderOffset(30, [1440, 60]), 60)
})

test('阈值窗口：已截止或剩余 0 不提醒（AC-H-08）', () => {
  assert.equal(computeReminderOffset(0, [1440, 60]), null)
  assert.equal(computeReminderOffset(-30, [1440, 60]), null)
})

test('阈值窗口：无阈值或非法阈值返回 null', () => {
  assert.equal(computeReminderOffset(30, []), null)
  assert.equal(computeReminderOffset(30, [5]), null)
  assert.equal(computeReminderOffset(30, null), null)
})

test('阈值窗口：多阈值只取最小值（B-5）', () => {
  assert.equal(computeReminderOffset(10, [1440, 60, 10]), 10)
  assert.equal(computeReminderOffset(59, [1440, 60, 10]), 60)
})

test('幂等键：阈值键同输入同输出，epoch 变化产生新键（AC-H-06 / B-6）', () => {
  const base = {
    type: 'threshold',
    taskId: 't1',
    userId: 'u1',
    offsetMinutes: 1440,
    channel: 'inbox',
    epoch: 1
  }
  const key1 = buildIdempotencyKey(base)
  assert.equal(key1, 't:t1:u1:1440:inbox:e1')
  assert.equal(buildIdempotencyKey(base), key1)
  const key2 = buildIdempotencyKey(Object.assign({}, base, { epoch: 2 }))
  assert.equal(key2, 't:t1:u1:1440:inbox:e2')
  assert.notEqual(key1, key2)
  const subscribe = buildIdempotencyKey(Object.assign({}, base, { channel: 'subscribe' }))
  assert.notEqual(key1, subscribe)
})

test('幂等键：催办含 batchId，退回含序号', () => {
  assert.equal(
    buildIdempotencyKey({
      type: 'manual_urge',
      taskId: 't1',
      userId: 'u1',
      channel: 'inbox',
      batchId: 'b1'
    }),
    'u:t1:u1:b1:inbox'
  )
  assert.equal(
    buildIdempotencyKey({ type: 'revision', taskId: 't1', userId: 'u1', channel: 'subscribe', seq: 2 }),
    'r:t1:u1:2:subscribe'
  )
})

test('幂等键：缺少必要参数时抛错', () => {
  assert.throws(() => buildIdempotencyKey({ type: 'threshold', taskId: 't1', userId: 'u1', channel: 'inbox' }))
  assert.throws(() => buildIdempotencyKey({ type: 'manual_urge', taskId: 't1', userId: 'u1', channel: 'inbox' }))
  assert.throws(() => buildIdempotencyKey({ type: 'unknown', taskId: 't1', userId: 'u1', channel: 'inbox' }))
})

test('催办限频：10 分钟内视为重复（AC-I-03）', () => {
  const now = 1000000000
  assert.equal(isRateLimited(now - 60 * 1000, now), true)
  assert.equal(isRateLimited(now - 9 * 60 * 1000, now), true)
  assert.equal(isRateLimited(now - 11 * 60 * 1000, now), false)
  assert.equal(isRateLimited(null, now), false)
})

test('已满足必填的用户跳过提醒（AC-H-04）', () => {
  assert.equal(shouldSkipThreshold({ satisfied: true, status: 'submitted' }).skip, true)
  assert.equal(shouldSkipThreshold({ satisfied: true, status: 'submitted' }).reason, 'skipped_satisfied')
  assert.equal(shouldSkipThreshold({ satisfied: false, status: 'pending' }).skip, false)
  assert.equal(shouldSkipThreshold({ satisfied: false, status: 'need_revision' }).skip, false)
  assert.equal(shouldSkipThreshold({ satisfied: false, status: 'overdue' }).skip, true)
})

test('剩余分钟与批次号', () => {
  assert.equal(remainingMinutes(1000 + 60 * 60 * 1000, 1000), 60)
  assert.equal(remainingMinutes(null, 1000), null)
  const batch = buildBatchId('task1', 1766300000000)
  assert.match(batch, /^b_task1_1766300000000_[a-z0-9]{0,8}$/)
})
