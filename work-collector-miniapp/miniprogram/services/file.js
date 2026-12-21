'use strict'

const cloud = require('./cloud')

function createUploadTicket(taskId, ruleKey, fileName, size) {
  return cloud.call('fileSvc', 'createUploadTicket', { taskId, ruleKey, fileName, size })
}

function confirmUpload(ticketId, fileId, size) {
  return cloud.call('fileSvc', 'confirmUpload', { ticketId, fileId, size })
}

function deleteFile(fileId) {
  return cloud.call('fileSvc', 'deleteFile', { fileId })
}

function listFiles(taskId, userId) {
  return cloud.call('fileSvc', 'listFiles', { taskId, userId: userId || '' })
}

function getFileUrl(fileId, purpose) {
  return cloud.call('fileSvc', 'getFileUrl', { fileId, purpose: purpose || 'preview' })
}

/**
 * 两阶段直传：开票据 → uploadFile（带进度）→ confirmUpload（服务端校验真实大小/魔数/类型/命名）
 * onProgress 收到 0–100；返回服务端确认后的 file 对象
 */
async function upload(option) {
  const { taskId, ruleKey, file, onProgress } = option
  const ticket = await createUploadTicket(taskId, ruleKey, file.name, file.size)
  const fileId = await cloud.uploadFile(ticket.cloudPath, file.path, onProgress)
  const result = await confirmUpload(ticket.ticketId, fileId, file.size)
  return result
}

module.exports = { createUploadTicket, confirmUpload, deleteFile, listFiles, getFileUrl, upload }
