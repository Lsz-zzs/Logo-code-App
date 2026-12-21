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

/** 云函数入口标准动作：取 openid → 读用户 → 角色判定 */
async function resolveActor(db, openid, appConfig) {
  if (!openid) throw new AppError(ERR.E_AUTH_REQUIRED)
  const user = await loadUser(db, openid)
  assertActive(user)
  const config = appConfig || (await loadAppConfig(db))
  const role = resolveRole(openid, config)
  return {
    openid,
    user,
    config,
    role,
    profileComplete: !!(user && user.profileComplete),
    displayName: (user && user.name) || '',
    isAdmin: role === 'admin'
  }
}

module.exports = {
  loadUser,
  roleOf,
  assertActive,
  assertProfile,
  loadAppConfig,
  resolveRole,
  resolveActor
}
