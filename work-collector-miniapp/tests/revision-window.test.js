'use strict'

/**
 * P0-1 回归：任务截止后，管理员退回并给出独立修改截止时间时，
 * 上传（fileSvc）、删除（fileSvc）、重提（submitSvc）、用户端可操作性（taskUser）必须全部放行；
 * 超过修改截止后必须全部拒绝。
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const {
  deriveSubmissionStatus,
  canOperateSubmission,
  assertOperableSubmission
} = require('../cloudfunctions/common/lib/status')

const HOUR = 60 * 60 * 1000
const NOW = 1766300000000
const CLOUD = path.join(__dirname, '..', 'cloudfunctions')

function closedTask() {
  return { _id: 't1', status: 'closed', deadlineMs: NOW - 2 * HOUR, rules: [] }
}

function needRevisionRow(revisionDeadlineMs) {
  return { _id: 't1__u1', status: 'need_revision', revisionDeadlineMs, satisfied: false, version: 1 }
}

/** 模拟三个入口的判定（实现处均调用同一 common 函数） */
function gates(task, submission) {
  return {
    // taskUser.taskDetail: canOperate
    canOperate: canOperateSubmission(task, submission, NOW).allowed,
    // fileSvc.createUploadTicket / deleteFile
    fileGate: () => assertOperableSubmission(task, submission, NOW),
    // submitSvc.assertSubmittable
    submitGate: () => assertOperableSubmission(task, submission, NOW)
  }
}

test('P0-1 修复：任务 closed + 退回修改窗口内，上传/删除/重提/可操作全部放行', () => {
  const task = closedTask()
  const row = needRevisionRow(NOW + 24 * HOUR)
  assert.equal(deriveSubmissionStatus(row, task, NOW), 'need_revision')
  const result = gates(task, row)
  assert.equal(result.canOperate, true)
  assert.doesNotThrow(result.fileGate)
  assert.doesNotThrow(result.submitGate)
})

test('P0-1 修复：超过修改截止后，上传/删除/重提/可操作全部拒绝', () => {
  const task = closedTask()
  const row = needRevisionRow(NOW - 1)
  assert.equal(deriveSubmissionStatus(row, task, NOW), 'revision_expired')
  const result = gates(task, row)
  assert.equal(result.canOperate, false)
  assert.throws(result.fileGate, (err) => err.code === 'E_DEADLINE_PASSED')
  assert.throws(result.submitGate, (err) => err.code === 'E_DEADLINE_PASSED')
})

test('P0-1 修复：未退回的已截止用户仍然拒绝（不放松原有约束）', () => {
  const task = closedTask()
  const result = gates(task, { _id: 't1__u2', status: 'pending', satisfied: false })
  assert.equal(result.canOperate, false)
  assert.throws(result.fileGate, (err) => err.code === 'E_DEADLINE_PASSED')
  assert.throws(result.submitGate, (err) => err.code === 'E_DEADLINE_PASSED')
})

test('P0-1 结构回归：三个入口不再用 task.status/isTaskClosed 一刀切', () => {
  const submitSrc = fs.readFileSync(path.join(CLOUD, 'submitSvc', 'index.js'), 'utf8')
  const fileSrc = fs.readFileSync(path.join(CLOUD, 'fileSvc', 'index.js'), 'utf8')
  const userSrc = fs.readFileSync(path.join(CLOUD, 'taskUser', 'index.js'), 'utf8')
  assert.ok(/assertOperableSubmission/.test(submitSrc), 'submitSvc 必须复用统一判定')
  assert.ok(/assertOperableSubmission/.test(fileSrc), 'fileSvc 必须复用统一判定')
  assert.ok(/canOperateSubmission/.test(userSrc), 'taskUser 必须复用统一判定')
  assert.ok(!/task\.status === 'closed'/.test(submitSrc), 'submitSvc 不应再按 task.status 一刀切')
  assert.ok(!/task\.status !== 'published' \|\| C\.isTaskClosed/.test(fileSrc), 'fileSvc 不应再按任务状态一刀切')
  assert.ok(!/!C\.isTaskClosed\(task, now\)/.test(userSrc), 'taskUser 不应再用 isTaskClosed 覆盖修改窗口')
})
