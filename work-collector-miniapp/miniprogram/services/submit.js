'use strict'

const cloud = require('./cloud')

function submit(taskId, baseVersion) {
  return cloud.call('submitSvc', 'submit', { taskId, baseVersion })
}

function precheck(taskId) {
  return cloud.call('submitSvc', 'precheckSubmit', { taskId }, { silent: true })
}

module.exports = { submit, precheck }
