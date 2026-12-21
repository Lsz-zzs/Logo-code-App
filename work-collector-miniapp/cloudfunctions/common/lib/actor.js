'use strict'

const { AppError, ERR } = require('./errors')
const { COLLECTIONS, DEFAULT_APP_CONFIG } = require('./constants')
const { getDoc } = require('./db')

/**
 * 身份与角色：openid 由 cloud.getWXContext() 注入；角色以 config/app.adminWhitelist 为唯一事实来源，
 * users.role 只是结果缓存（架构 5.1）。
 */
async function loadUser(db, openid) {
  if (!openid) return null
  return getDoc(db.collection(COLLECTIONS.USERS), openid)
}

function roleOf(user) {
  if (!user) return 'guest'
  return user.role === 'admin' ? 'admin' : 'user'
}

function assertActive(user) {
  if (user && user.status === 'disabled') throw new AppError(ERR.E_ACCOUNT_DISABLED)
  return user
}

function assertProfile(user) {
  if (!user || !user.profileComplete) throw new AppError(ERR.E_PROFILE_REQUIRED)
  return user
}

/** P0 AC-M-04：未同意隐私前不得采集/使用个人信息 */
function isPrivacyAgreed(user) {
  return !!(user && Number(user.privacyAgreedAtMs) > 0)
}

function assertPrivacy(user) {
  if (!isPrivacyAgreed(user)) {
    throw new AppError(ERR.E_PRIVACY_REQUIRED, undefined, { reason: 'privacy_not_agreed' })
  }
  return user
}

/**
 * P1：统一的用户输出裁剪。未同意隐私时只返回最小身份字段（无任何 PII），
 * 同意后才附带姓名/部门/学号/手机号与订阅配额。
 */
function sanitizeUser(user) {
  if (!user) return null
  const agreed = isPrivacyAgreed(user)
  const base = {
    userId: user._id || user.userId || '',
    role: user.role || 'user',
    status: user.status || 'active',
    profileComplete: !!user.profileComplete,
    privacyAgreed: agreed
  }
  if (!agreed) return base
  return Object.assign(base, {
    name: user.name || '',
    dept: user.dept || '',
    studentNo: user.studentNo || '',
    phone: user.phone || '',
    subQuota: user.subQuota || {},
    privacyAgreedAtMs: user.privacyAgreedAtMs || 0
  })
}

async function loadAppConfig(db) {
  const doc = await getDoc(db.collection(COLLECTIONS.CONFIG), 'app')
  if (!doc) return Object.assign({}, DEFAULT_APP_CONFIG)
  return Object.assign({}, DEFAULT_APP_CONFIG, doc, {
    limits: Object.assign({}, DEFAULT_APP_CONFIG.limits, doc.limits || {})
  })
}

function resolveRole(openid, appConfig) {
  const whitelist = (appConfig && appConfig.adminWhitelist) || []
  return whitelist.indexOf(openid) >= 0 ? 'admin' : 'user'
}

/** 云函数入口标准动作：取 openid → 读用户 → 隐私校验 → 角色判定（options.requirePrivacy=false 仅限 auth） */
async function resolveActor(db, openid, appConfig, options) {
  if (!openid) throw new AppError(ERR.E_AUTH_REQUIRED)
  const user = await loadUser(db, openid)
  assertActive(user)
  const opts = options || {}
  if (opts.requirePrivacy !== false) assertPrivacy(user)
  const config = appConfig || (await loadAppConfig(db))
  const role = resolveRole(openid, config)
  return {
    openid,
    user,
    config,
    role,
    profileComplete: !!(user && user.profileComplete),
    privacyAgreed: isPrivacyAgreed(user),
    displayName: (user && user.name) || '',
    isAdmin: role === 'admin'
  }
}

module.exports = {
  loadUser,
  roleOf,
  assertActive,
  assertProfile,
  isPrivacyAgreed,
  assertPrivacy,
  sanitizeUser,
  loadAppConfig,
  resolveRole,
  resolveActor
}
