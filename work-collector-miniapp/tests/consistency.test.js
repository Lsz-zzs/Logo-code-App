'use strict'

/**
 * P1-A 详情 / 导出 / 统计一致性 + P1-B 附件变化后的状态回写。
 */
const test = require('node:test')
const assert = require('node:assert/strict')

const C = require('../cloudfunctions/common')

const NOW = 1766300000000

function taskOf(overrides) {
  return Object.assign(
    {
      _id: 't1',
      title: '材料收集',
      status: 'published',
      deadlineMs: NOW + 3600 * 1000,
      rules: [{ key: 'r1', label: '证明材料', required: true, minCount: 1 }]
    },
    overrides || {}
  )
}

function fileOf(id, name, ext, sizeKB, mediaCheck) {
  return {
    _id: id,
    ruleKey: 'r1',
    fileName: name,
    ext,
    size: sizeKB * 1024,
    mediaCheck,
    status: 'active'
  }
}

test('P1-A 待审核图片在详情中占位且计入数量', () => {
  const files = [
    fileOf('f1', 'a.jpg', 'jpg', 800, 'pass'),
    fileOf('f2', 'b.jpg', 'jpg', 2048, 'pending'),
    fileOf('f3', 'c.pdf', 'pdf', 100, undefined)
  ]
  const view = C.buildSubmissionFilesView(files)
  assert.equal(view.total, 3, '待审核图片不能从详情中消失')
  assert.equal(view.pendingReviewCount, 1)
  const pending = view.files.find((item) => item.id === 'f2')
  assert.equal(pending.mediaStatus, 'pending')
  assert.equal(pending.mediaStatusLabel, '待审核')
  assert.equal(pending.reviewable, true, '待审核图片只能走复核通道')
  assert.equal(pending.previewable, false)
  const pdf = view.files.find((item) => item.id === 'f3')
  assert.equal(pdf.reviewable, false, '非图片不做图片检测')
  assert.equal(pdf.previewable, true)
})

test('P1-A 导出保留待审核行并标注，文件数与规则计数一致', () => {
  const task = taskOf()
  const files = [
    fileOf('f1', 'a.jpg', 'jpg', 800, 'pass'),
    fileOf('f2', 'b.jpg', 'jpg', 2048, 'pending'),
    fileOf('f3', 'c.pdf', 'pdf', 100, undefined)
  ]
  const submission = {
    _id: 't1__u1',
    taskId: 't1',
    userId: 'u1',
    status: 'submitted',
    satisfied: true,
    fileCount: 3,
    ruleCounts: { r1: 3 },
    version: 1,
    userSnapshot: { name: '张三', dept: '办公室', studentNo: 'S001', phone: '13800000000' }
  }
  const header = C.buildExportHeader(task)
  const rows = C.buildExportRows({
    task,
    submissions: [submission],
    filesBySubmission: { 't1__u1': files },
    nowMs: NOW
  })
  const fileList = rows[0][header.indexOf('文件清单')]
  assert.match(fileList, /a\.jpg/)
  assert.match(fileList, /b\.jpg（待审核）/)
  assert.match(fileList, /c\.pdf/)
  const nameCount = fileList.split('\n').join('；').split('；').length
  assert.equal(nameCount, 3, '导出文件清单不得少行')
  assert.equal(rows[0][header.indexOf('证明材料(个)')], 3)
  assert.equal(rows[0][header.indexOf('文件清单')].includes('undefined'), false)

  // 详情、导出、统计三者一致
  const detailCount = C.buildSubmissionFilesView(files).total
  const summary = C.summarize({ submitted: 1 }, 1)
  assert.equal(detailCount, 3)
  assert.equal(submission.ruleCounts.r1, detailCount)
  assert.equal(summary.submitted, 1)
  assert.equal(summary.closed, true, '统计五桶必须闭合')
})

test('P1-B 已截止任务下架/删除后 submitted_locked 回写为 overdue', () => {
  const closedTask = taskOf({ status: 'closed', deadlineMs: NOW - 1000 })
  const submission = { status: 'submitted_locked', satisfied: true, revisionDeadlineMs: null }
  const next = C.nextStatusAfterRecompute(closedTask, submission, false, NOW)
  assert.equal(next, 'overdue')
  const updated = Object.assign({}, submission, { status: next, satisfied: false })
  assert.equal(C.deriveSubmissionStatus(updated, closedTask, NOW), 'overdue', 'detail 与 raw status 必须一致')
  const summary = C.summarize({ [next]: 1 }, 1)
  assert.equal(summary.submitted, 0)
  assert.equal(summary.closedUnsubmitted, 1)
  assert.equal(summary.closed, true)
})

test('P1-2 revision_expired 不得被 recompute 复活为已交', () => {
  const closedTask = taskOf({ status: 'closed', deadlineMs: NOW - 1000 })
  const openTask = taskOf({ status: 'published', deadlineMs: NOW + 3600 * 1000 })
  ;[closedTask, openTask].forEach((task) => {
    const submission = { status: 'revision_expired', satisfied: true, revisionDeadlineMs: NOW - 1 }
    const next = C.nextStatusAfterRecompute(task, submission, true, NOW)
    assert.equal(next, 'revision_expired', '复核待审图片触发的 recompute 不能把未提交用户改成已交')
    const updated = Object.assign({}, submission, { status: next })
    assert.equal(C.deriveSubmissionStatus(updated, task, NOW), 'revision_expired')
    const summary = C.summarize({ [next]: 1 }, 1)
    assert.equal(summary.submitted, 0)
    assert.equal(summary.closedUnsubmitted, 1)
    assert.equal(summary.closed, true)
  })
})

test('P1-B 覆盖所有活动状态且五桶闭合', () => {
  const closedTask = taskOf({ status: 'closed', deadlineMs: NOW - 1000 })
  const openTask = taskOf()
  const cases = [
    { task: openTask, status: 'submitted', satisfied: false, expected: 'pending' },
    { task: openTask, status: 'pending', satisfied: true, expected: 'submitted' },
    { task: closedTask, status: 'submitted', satisfied: true, expected: 'submitted_locked' },
    { task: closedTask, status: 'pending', satisfied: false, expected: 'overdue' },
    {
      task: closedTask,
      status: 'need_revision',
      satisfied: false,
      revisionDeadlineMs: NOW + 60 * 1000,
      expected: 'need_revision'
    },
    {
      task: closedTask,
      status: 'need_revision',
      satisfied: false,
      revisionDeadlineMs: NOW - 1,
      expected: 'revision_expired'
    }
  ]
  cases.forEach((item) => {
    const submission = { status: item.status, satisfied: item.satisfied, revisionDeadlineMs: item.revisionDeadlineMs }
    const next = C.nextStatusAfterRecompute(item.task, submission, item.satisfied, NOW)
    assert.equal(next, item.expected, `${item.status} -> ${item.expected}`)
    const updated = Object.assign({}, submission, { status: next })
    assert.equal(C.deriveSubmissionStatus(updated, item.task, NOW), next, 'raw 与 effective 状态必须一致')
    const summary = C.summarize({ [next]: 1 }, 1)
    assert.equal(summary.closed, true, `${next} 统计必须闭合`)
  })
})
