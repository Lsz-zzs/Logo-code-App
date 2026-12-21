'use strict'

/** 轻量全局会话（本地缓存 + 内存），角色只在登录接口返回值里取，前端不自行推断 */
const STORAGE_KEY = 'collector_session_v1'

function get() {
  try {
    return wx.getStorageSync(STORAGE_KEY) || null
  } catch (e) {
    return null
  }
}

function save(session) {
  const data = session || null
  try {
    if (data) wx.setStorageSync(STORAGE_KEY, data)
    else wx.removeStorageSync(STORAGE_KEY)
  } catch (e) {
    // 忽略缓存异常
  }
  const app = getApp()
  if (app && app.globalData) {
    app.globalData.session = data
    app.globalData.role = data ? data.role : 'guest'
  }
  return data
}

function patchUser(user) {
  const current = get()
  if (!current) return null
  return save(Object.assign({}, current, { user: Object.assign({}, current.user, user || {}) }))
}

function clear() {
  save(null)
}

function role() {
  const session = get()
  return session && session.role ? session.role : 'guest'
}

function user() {
  const session = get()
  return (session && session.user) || null
}

function isProfileComplete() {
  const session = get()
  return !!(session && session.profileComplete)
}

module.exports = { STORAGE_KEY, get, save, patchUser, clear, role, user, isProfileComplete }
