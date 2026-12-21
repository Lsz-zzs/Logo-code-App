'use strict'

const cloud = require('./cloud')

function listTasks(status, cursor, keyword) {
  return cloud.call('taskAdmin', 'listTasks', { status: status || 'all', cursor: cursor || '', keyword: keyword || '' })
}

function getTask(taskId) {
  return cloud.call('taskAdmin', 'getTask', { taskId })
}

function createDraft(task) {
  return cloud.call('taskAdmin', 'createDraft', { task })
}

function updateDraft(taskId, patch) {
  return cloud.call('taskAdmin', 'updateDraft', { taskId, patch })
}

function publish(taskId) {
  return cloud.call('taskAdmin', 'publish', { taskId })
}

function extendDeadline(taskId, deadlineMs) {
  return cloud.call('taskAdmin', 'extendDeadline', { taskId, deadlineMs })
}

function appendParticipants(taskId, userIds) {
  return cloud.call('taskAdmin', 'appendParticipants', { taskId, userIds })
}

function archive(taskId, reason) {
  return cloud.call('taskAdmin', 'archive', { taskId, reason: reason || '' })
}

function getStats(taskId) {
  return cloud.call('taskAdmin', 'getStats', { taskId }, { silent: true })
}

function listParticipants(options) {
  const opts = options || {}
  return cloud.call('taskAdmin', 'listParticipants', {
    taskId: opts.taskId,
    tab: opts.tab || 'pending',
    keyword: opts.keyword || '',
    cursor: opts.cursor || '',
    pageSize: opts.pageSize || 20
  })
}

function getSubmission(taskId, userId) {
  return cloud.call('taskAdmin', 'getSubmission', { taskId, userId })
}

function returnSubmission(taskId, userId, note, revisionDeadlineMs) {
  return cloud.call('taskAdmin', 'returnSubmission', { taskId, userId, note, revisionDeadlineMs })
}

function urge(taskId, mode, userIds) {
  return cloud.call('taskAdmin', 'urge', { taskId, mode: mode || 'pending', userIds: userIds || [] })
}

function updateReminders(taskId, offsets, enabled) {
  return cloud.call('taskAdmin', 'updateReminders', { taskId, offsets, enabled })
}

function searchUsers(keyword, cursor) {
  return cloud.call('taskAdmin', 'searchUsers', { keyword: keyword || '', cursor: cursor || '' })
}

function listReminderLogs(taskId, cursor) {
  return cloud.call('taskAdmin', 'listReminderLogs', { taskId, cursor: cursor || '' })
}

/** 审计日志（AC-K-08）：按任务查看操作人/动作/时间/详情 */
function listAudit(options) {
  const opts = options || {}
  return cloud.call('taskAdmin', 'listAudit', {
    targetType: opts.targetType || 'task',
    targetId: opts.targetId || '',
    cursor: opts.cursor || '',
    pageSize: opts.pageSize || 20
  })
}

/** 名单修复：发布时物化中断后可重试（P1-8） */
function repairRoster(taskId, force) {
  return cloud.call('taskAdmin', 'repairRoster', { taskId, force: !!force })
}

/** 待人工复核图片（P1-6） */
function listMediaPending(taskId) {
  return cloud.call('fileSvc', 'listMediaPending', { taskId })
}

/** 图片人工复核结论 */
function reviewMedia(fileId, result) {
  return cloud.call('fileSvc', 'reviewMedia', { fileId, result })
}

module.exports = {
  listTasks,
  getTask,
  createDraft,
  updateDraft,
  publish,
  extendDeadline,
  appendParticipants,
  archive,
  getStats,
  listParticipants,
  getSubmission,
  returnSubmission,
  urge,
  updateReminders,
  searchUsers,
  listReminderLogs,
  listAudit,
  repairRoster,
  listMediaPending,
  reviewMedia
}
