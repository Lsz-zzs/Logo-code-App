'use strict'

/**
 * P0 AC-M-04：隐私同意必须在服务端强制，不能只靠前端勾选。
 * 覆盖：未同意拒绝 / 同意放行 / 存量迁移 / 业务入口统一走 resolveActor / 前端会话回隐私页。
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const C = require('../cloudfunctions/common')

const ROOT = path.join(__dirname, '..')
const read = (relative) => fs.readFileSync(path.join(ROOT, relative), 'utf8')

test('P0 未同意隐私：assertPrivacy 抛 E_PRIVACY_REQUIRED', () => {
  assert.equal(C.isPrivacyAgreed({ privacyAgreedAtMs: 0 }), false)
  assert.equal(C.isPrivacyAgreed({}), false)
  assert.equal(C.isPrivacyAgreed(null), false)
  assert.throws(
    () => C.assertPrivacy({ privacyAgreedAtMs: 0 }),
    (err) => err instanceof C.AppError && err.code === C.ERR.E_PRIVACY_REQUIRED
  )
  assert.throws(() => C.assertPrivacy({}), (err) => err.code === 'E_PRIVACY_REQUIRED')
})

test('P0 已同意隐私：assertPrivacy 放行', () => {
  const user = { privacyAgreedAtMs: 1766300000000 }
  assert.equal(C.isPrivacyAgreed(user), true)
  assert.equal(C.assertPrivacy(user), user)
})

test('P0 saveProfile 在采集任何个人字段前校验隐私', () => {
  const auth = read('cloudfunctions/auth/index.js')
  const source = auth.slice(auth.indexOf('async function handleSaveProfile'), auth.indexOf('exports.main'))
  const privacyIndex = source.indexOf('C.assertPrivacy(user)')
  const profileIndex = source.indexOf('const profile = {')
  assert.ok(privacyIndex > 0, 'saveProfile 必须调用 assertPrivacy')
  assert.ok(profileIndex > privacyIndex, '隐私校验必须在读取姓名/部门/学号/手机号之前')
  assert.ok(!/privacyAgreedAtMs: 0[^\n]*\n[^\n]*name:/.test(source))
})

test('P0 业务入口统一通过 resolveActor 强制隐私', () => {
  const actor = read('cloudfunctions/common/lib/actor.js')
  assert.match(actor, /function assertPrivacy\(user\)/)
  assert.match(actor, /if \(opts\.requirePrivacy !== false\) assertPrivacy\(user\)/)
  const entries = ['taskUser', 'taskAdmin', 'fileSvc', 'submitSvc', 'msgSvc', 'exportSvc']
  entries.forEach((name) => {
    assert.match(read(`cloudfunctions/${name}/index.js`), /C\.resolveActor\(/, `${name} 必须走 resolveActor`)
  })
  // auth 是唯一豁免（否则无法完成同意动作）
  assert.match(actor, /requirePrivacy !== false/)
})

test('P0 前端：本地会话未同意时不得直接进业务页', () => {
  const app = read('miniprogram/app.js')
  assert.match(app, /if \(!saved\.privacyAgreed\) \{\s*wx\.reLaunch\(\{ url: '\/pages\/login\/index' \}\)/)
  assert.match(app, /if \(!data\.privacyAgreed\) \{\s*wx\.reLaunch\(\{ url: '\/pages\/login\/index' \}\)/)
  assert.match(app, /guardRole\(expected\) \{[\s\S]{0,200}saved\.privacyAgreed/)
  const login = read('miniprogram/pages/login/index.js')
  assert.match(login, /if \(saved && saved\.privacyAgreed\) \{/)
  assert.match(login, /app\.login\(this\.data\.agreed\)/)
})

test('P0 存量迁移：日维护补齐 privacyAgreedAtMs=0 与 closedNotified=false', () => {
  const scheduler = read('cloudfunctions/scheduler/index.js')
  assert.match(scheduler, /privacyAgreedAtMs: _\.exists\(false\)/)
  assert.match(scheduler, /data: \{ privacyAgreedAtMs: 0 \}/)
  assert.match(scheduler, /typeof task\.closedNotified === 'boolean'/)
  assert.match(scheduler, /closedNotified: false,\s*\n\s*closedNotifyTouchedAtMs: 0/)
})
