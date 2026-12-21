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

test('P1 未同意时 sanitizeUser 只返回最小字段，不含任何 PII', () => {
  const user = {
    _id: 'openid-1',
    role: 'user',
    status: 'active',
    profileComplete: true,
    name: '张三',
    dept: '办公室',
    studentNo: 'S001',
    phone: '13800000000',
    privacyAgreedAtMs: 0
  }
  const minimal = C.sanitizeUser(user)
  assert.deepEqual(Object.keys(minimal).sort(), ['privacyAgreed', 'profileComplete', 'role', 'status', 'userId'])
  ;['name', 'dept', 'studentNo', 'phone', 'subQuota'].forEach((key) => {
    assert.equal(Object.prototype.hasOwnProperty.call(minimal, key), false, `未同意不得返回 ${key}`)
  })
  assert.equal(JSON.stringify(minimal).includes('张三'), false)
  assert.equal(JSON.stringify(minimal).includes('13800000000'), false)

  const agreed = C.sanitizeUser(Object.assign({}, user, { privacyAgreedAtMs: 1766300000000 }))
  assert.equal(agreed.name, '张三')
  assert.equal(agreed.privacyAgreed, true)
  assert.equal(agreed.phone, '13800000000')
})

test('P1 auth.login/getMe 统一使用 sanitizeUser，未同意不发 PII', () => {
  const auth = read('cloudfunctions/auth/index.js')
  assert.match(auth, /const sanitize = C\.sanitizeUser/)
  assert.match(auth, /privacyAgreed: C\.isPrivacyAgreed\(user\)/)
  const loginStart = auth.indexOf('async function handleLogin')
  const loginBlock = auth.slice(loginStart, auth.indexOf('async function handleSaveProfile'))
  assert.match(loginBlock, /user: sanitize\(user\)/)
  const getMeStart = auth.indexOf("action === 'getMe'")
  const getMeBlock = auth.slice(getMeStart, getMeStart + 500)
  assert.match(getMeBlock, /user: sanitize\(user\)/)
})

test('P1 业务页隐私守卫：mine/messages/task-detail/profile', () => {
  const app = read('miniprogram/app.js')
  assert.match(app, /guardPrivacy\(\) \{[\s\S]*?if \(!saved \|\| !saved\.privacyAgreed\)/)
  ;[
    'miniprogram/pages/mine/index.js',
    'miniprogram/pages/messages/index.js',
    'miniprogram/pages/user/task-detail/index.js',
    'miniprogram/pages/profile/index.js'
  ].forEach((relative) => {
    assert.match(read(relative), /app\.guardPrivacy\(\)/, `${relative} 缺少隐私守卫`)
  })
  const profile = read('miniprogram/pages/profile/index.js')
  assert.match(profile, /err\.code === 'E_PRIVACY_REQUIRED'/)
  assert.match(profile, /wx\.reLaunch\(\{ url: '\/pages\/login\/index' \}\)/)
})

test('P1 worker 管理入口校验隐私', () => {
  assert.match(read('cloudfunctions/worker/index.js'), /C\.assertPrivacy\(user\)/)
})

test('P0 存量迁移：日维护分页补齐隐私字段，旧任务不重复补发', () => {
  const scheduler = read('cloudfunctions/scheduler/index.js')
  assert.match(scheduler, /privacyAgreedAtMs: _\.exists\(false\)/)
  assert.match(scheduler, /data: \{ privacyAgreedAtMs: 0 \}/)
  assert.match(scheduler, /async function migrateLegacyTasks/)
  assert.match(scheduler, /pagedScan\(\{[\s\S]{0,200}maxScan: 2000/)
  // 旧任务默认视为已通知，避免升级当天批量补发 task_closed
  assert.match(scheduler, /typeof task\.closedNotified === 'boolean'/)
  assert.match(scheduler, /closedNotified: true,\s*\n\s*closedNotifyCount: 0/)
  assert.match(scheduler, /closedNotifyTouchedAtMs: 0/)
})
