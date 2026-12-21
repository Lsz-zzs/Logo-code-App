'use strict'

const cloud = require('./cloud')

function myTasks(tab, cursor, pageSize) {
  return cloud.call('taskUser', 'myTasks', { tab, cursor: cursor || '', pageSize: pageSize || 20 })
}

function taskDetail(taskId) {
  return cloud.call('taskUser', 'taskDetail', { taskId })
}

function mySubmission(taskId) {
  return cloud.call('taskUser', 'mySubmission', { taskId })
}

module.exports = { myTasks, taskDetail, mySubmission }
