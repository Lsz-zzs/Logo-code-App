'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const {
  isActionAllowed,
  getActionRoles,
  assertActionAllowed,
  actionsOf
} = require('../cloudfunctions/common/lib/permissions')

test('管理端动作：普通用户一律拒绝（AC-A-04 / AC-L-01）', () => {
  const adminActions = actionsOf('taskAdmin')
  assert.ok(adminActions.length >= 16)
  adminActions.forEach((action) => {
    assert.equal(isActionAllowed('taskAdmin', action, 'user'), false, `${action} 不应允许 user`)
    assert.equal(isActionAllowed('taskAdmin', action, 'admin'), true, `${action} 应允许 admin`)
  })
})

test('导出与催办：非管理员拒绝（AC-K-06）', () => {
  assert.equal(isActionAllowed('exportSvc', 'create', 'user'), false)
  assert.equal(isActionAllowed('exportSvc', 'create', 'guest'), false)
  assert.equal(isActionAllowed('exportSvc', 'create', 'admin'), true)
  assert.equal(isActionAllowed('taskAdmin', 'urge', 'user'), false)
})

test('上传/删除/提交：仅普通用户（需求 2.4 管理员不代交）', () => {
  assert.equal(isActionAllowed('fileSvc', 'createUploadTicket', 'user'), true)
  assert.equal(isActionAllowed('fileSvc', 'createUploadTicket', 'admin'), false)
  assert.equal(isActionAllowed('fileSvc', 'confirmUpload', 'admin'), false)
  assert.equal(isActionAllowed('fileSvc', 'deleteFile', 'admin'), false)
  assert.equal(isActionAllowed('submitSvc', 'submit', 'admin'), false)
  assert.equal(isActionAllowed('submitSvc', 'submit', 'user'), true)
})

test('查看他人附件：管理员允许（AC-A-06）', () => {
  assert.equal(isActionAllowed('fileSvc', 'getFileUrl', 'admin'), true)
  assert.equal(isActionAllowed('fileSvc', 'listFiles', 'admin'), true)
  assert.equal(isActionAllowed('fileSvc', 'getFileUrl', 'guest'), false)
})

test('审计与图片复核：仅管理员（AC-K-08 / AC-L-05）', () => {
  assert.equal(isActionAllowed('taskAdmin', 'listAudit', 'user'), false)
  assert.equal(isActionAllowed('taskAdmin', 'listAudit', 'admin'), true)
  assert.equal(isActionAllowed('taskAdmin', 'repairRoster', 'user'), false)
  assert.equal(isActionAllowed('taskAdmin', 'repairRoster', 'admin'), true)
  assert.equal(isActionAllowed('fileSvc', 'listMediaPending', 'user'), false)
  assert.equal(isActionAllowed('fileSvc', 'listMediaPending', 'admin'), true)
  assert.equal(isActionAllowed('fileSvc', 'reviewMedia', 'user'), false)
  assert.equal(isActionAllowed('fileSvc', 'reviewMedia', 'admin'), true)
})

test('登录与资料：登录前（guest）允许', () => {
  assert.equal(isActionAllowed('auth', 'login', 'guest'), true)
  assert.equal(isActionAllowed('auth', 'saveProfile', 'guest'), true)
  assert.equal(isActionAllowed('auth', 'getMe', 'guest'), true)
})

test('消息：本人角色允许，游客拒绝', () => {
  assert.equal(isActionAllowed('msgSvc', 'list', 'user'), true)
  assert.equal(isActionAllowed('msgSvc', 'list', 'admin'), true)
  assert.equal(isActionAllowed('msgSvc', 'list', 'guest'), false)
})

test('未知 action / 未知函数拒绝', () => {
  assert.equal(isActionAllowed('taskAdmin', 'dropDatabase', 'admin'), false)
  assert.equal(isActionAllowed('unknownFn', 'x', 'admin'), false)
  assert.equal(getActionRoles('taskAdmin', 'dropDatabase'), null)
  assert.throws(() => assertActionAllowed('taskAdmin', 'dropDatabase', 'admin'), /不支持的操作/)
  assert.throws(() => assertActionAllowed('taskAdmin', 'urge', 'user'), /无权限访问/)
})

test('定时器与 worker 不暴露给小程序调用', () => {
  assert.deepEqual(actionsOf('scheduler'), [])
  assert.deepEqual(actionsOf('worker'), [])
})
