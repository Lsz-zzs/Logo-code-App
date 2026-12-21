'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const {
  deriveSubmissionStatus,
  deriveTaskStatus,
  summarize,
  tabOfStatus,
  isUploadable,
  computeRequiredProgress,
  findMissingRequired,
  buildMissingMessage,
  isSatisfied,
  progressPercent,
  canOperateSubmission,
  assertOperableSubmission
} = require('../cloudfunctions/common/lib/status')

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const NOW = 1766300000000

function task(overrides) {
  return Object.assign({ status: 'published', deadlineMs: NOW + DAY, rules: [] }, overrides)
}

function row(overrides) {
  return Object.assign({ status: 'pending', satisfied: false, ruleCounts: {} }, overrides)
}

test('状态派生：未截止 + 未满足 = pending / 满足 = submitted', () => {
  assert.equal(deriveSubmissionStatus(row(), task(), NOW), 'pending')
  assert.equal(deriveSubmissionStatus(row({ satisfied: true }), task(), NOW), 'submitted')
})

test('状态派生：任务 closed 后 pending→overdue、submitted→submitted_locked', () => {
  const closed = task({ status: 'closed' })
  assert.equal(deriveSubmissionStatus(row(), closed, NOW), 'overdue')
  assert.equal(deriveSubmissionStatus(row({ satisfied: true }), closed, NOW), 'submitted_locked')
})

test('状态派生：到点但定时器未置位时按懒计算视为截止（AC-G-02/G-03）', () => {
  const expired = task({ deadlineMs: NOW })
  assert.equal(deriveSubmissionStatus(row(), expired, NOW), 'overdue')
  assert.equal(deriveSubmissionStatus(row({ satisfied: true }), expired, NOW), 'submitted_locked')
})

test('状态派生：need_revision 的修改窗口优先于任务截止（Q2）', () => {
  const closed = task({ status: 'closed', deadlineMs: NOW - HOUR })
  const rowNeedRev = row({ status: 'need_revision', revisionDeadlineMs: NOW + HOUR })
  assert.equal(deriveSubmissionStatus(rowNeedRev, closed, NOW), 'need_revision')
})

test('状态派生：修改截止已过 → revision_expired（AC-G-04）', () => {
  const closed = task({ status: 'closed' })
  const rowNeedRev = row({ status: 'need_revision', revisionDeadlineMs: NOW - 1 })
  assert.equal(deriveSubmissionStatus(rowNeedRev, closed, NOW), 'revision_expired')
})

test('状态派生：任务作废返回 archived（不展示）', () => {
  assert.equal(deriveSubmissionStatus(row(), task({ status: 'archived' }), NOW), 'archived')
})

test('任务状态懒计算：published 且已到截止 → closed', () => {
  assert.equal(deriveTaskStatus(task({ deadlineMs: NOW }), NOW), 'closed')
  assert.equal(deriveTaskStatus(task({ deadlineMs: NOW + 1 }), NOW), 'published')
  assert.equal(deriveTaskStatus(task({ status: 'archived' }), NOW), 'archived')
})

test('五桶统计闭合：应交 = 已交 + 待修改 + 未交 + 已截止未交', () => {
  const counts = {
    submitted: 5,
    submitted_locked: 3,
    need_revision: 1,
    pending: 2,
    overdue: 4,
    revision_expired: 1
  }
  const result = summarize(counts, 16)
  assert.equal(result.submitted, 8)
  assert.equal(result.needRevision, 1)
  assert.equal(result.pending, 2)
  assert.equal(result.closedUnsubmitted, 5)
  assert.equal(result.overdueByRevision, 1)
  assert.equal(result.sum, 16)
  assert.equal(result.total, 16)
  assert.equal(result.closed, true)
  assert.equal(result.submitted + result.needRevision + result.pending + result.closedUnsubmitted, result.total)
})

test('五桶统计：待修改不计入未交（AC-J-02）', () => {
  const result = summarize({ pending: 3, need_revision: 1, submitted: 6 }, 10)
  assert.equal(result.pending, 3)
  assert.equal(result.needRevision, 1)
  assert.equal(result.submitted, 6)
  assert.equal(result.closedUnsubmitted, 0)
  assert.equal(result.sum, 10)
})

test('Tab 归属：submitted_locked 归“已截止”Tab（C-05）', () => {
  assert.equal(tabOfStatus('pending'), 'pending')
  assert.equal(tabOfStatus('need_revision'), 'need_revision')
  assert.equal(tabOfStatus('submitted'), 'submitted')
  assert.equal(tabOfStatus('submitted_locked'), 'closed')
  assert.equal(tabOfStatus('overdue'), 'closed')
  assert.equal(tabOfStatus('revision_expired'), 'closed')
})

test('可操作性：已截止与超期态不可上传/提交', () => {
  assert.equal(isUploadable('pending'), true)
  assert.equal(isUploadable('need_revision'), true)
  assert.equal(isUploadable('submitted'), true)
  assert.equal(isUploadable('overdue'), false)
  assert.equal(isUploadable('submitted_locked'), false)
  assert.equal(isUploadable('revision_expired'), false)
})

test('必填进度按分组计（C-11）', () => {
  const rules = [
    { key: 'idcard', required: true, minCount: 1 },
    { key: 'form', required: true, minCount: 2 },
    { key: 'extra', required: false, minCount: 0 }
  ]
  assert.deepEqual(computeRequiredProgress(rules, { idcard: 1, form: 1, extra: 3 }), {
    requiredDone: 1,
    requiredTotal: 2
  })
  assert.deepEqual(computeRequiredProgress(rules, { idcard: 1, form: 2 }), {
    requiredDone: 2,
    requiredTotal: 2
  })
  assert.deepEqual(computeRequiredProgress([], {}), { requiredDone: 0, requiredTotal: 0 })
})

test('缺必填明细与文案（AC-E-01/E-02）', () => {
  const rules = [
    { key: 'a', label: '身份证正面', required: true, minCount: 1 },
    { key: 'b', label: '报名表', required: true, minCount: 2 },
    { key: 'c', label: '其他', required: false, minCount: 0 }
  ]
  const missing = findMissingRequired(rules, { a: 1, b: 1 })
  assert.equal(missing.length, 1)
  assert.equal(buildMissingMessage(missing), '「报名表」还需 1 个文件')
  assert.equal(buildMissingMessage(findMissingRequired(rules, {})), '以下必填项未完成：身份证正面、报名表')
  assert.equal(isSatisfied(rules, { a: 1, b: 2 }), true)
  assert.equal(isSatisfied(rules, { a: 1 }), false)
})

test('进度百分比向下取整', () => {
  assert.equal(progressPercent(118, 120), 98)
  assert.equal(progressPercent(0, 0), 0)
  assert.equal(progressPercent(3, 2), 150)
})

test('P0-1 可操作判定：任务已截止但退回修改窗口内允许上传/删除/重提', () => {
  const closed = task({ status: 'closed', deadlineMs: NOW - HOUR })
  const needRev = row({ status: 'need_revision', revisionDeadlineMs: NOW + HOUR })
  const gate = canOperateSubmission(closed, needRev, NOW)
  assert.equal(gate.allowed, true)
  assert.equal(gate.effectiveStatus, 'need_revision')
  assert.doesNotThrow(() => assertOperableSubmission(closed, needRev, NOW))
})

test('P0-1 可操作判定：修改截止后拒绝，并提示修改截止时间', () => {
  const closed = task({ status: 'closed', deadlineMs: NOW - 2 * HOUR })
  const expired = row({ status: 'need_revision', revisionDeadlineMs: NOW - 1 })
  const gate = canOperateSubmission(closed, expired, NOW)
  assert.equal(gate.allowed, false)
  assert.equal(gate.reason, 'revision_expired')
  assert.throws(
    () => assertOperableSubmission(closed, expired, NOW),
    (err) => err.code === 'E_DEADLINE_PASSED' && /修改时间已于/.test(err.message)
  )
})

test('P0-1 可操作判定：未退回的已截止/已截止已提交/作废一律拒绝', () => {
  const closed = task({ status: 'closed', deadlineMs: NOW - HOUR })
  assert.equal(canOperateSubmission(closed, row(), NOW).reason, 'overdue')
  assert.equal(canOperateSubmission(closed, row({ satisfied: true }), NOW).reason, 'submitted_locked')
  assert.equal(canOperateSubmission(task({ status: 'archived' }), row(), NOW).reason, 'archived')
  assert.equal(canOperateSubmission(task(), row(), NOW).allowed, true)
  assert.equal(canOperateSubmission(task(), row({ satisfied: true }), NOW).allowed, true)
  assert.equal(canOperateSubmission(task(), null, NOW).allowed, false)
})
