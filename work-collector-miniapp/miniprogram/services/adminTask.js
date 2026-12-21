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
  listReminderLogs
}
