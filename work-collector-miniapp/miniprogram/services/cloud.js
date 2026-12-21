'use strict'

const config = require('../utils/config')
const session = require('../store/session')

let initialized = false

function init() {
  if (initialized) return true
  if (!wx.cloud) {
    const modal = { title: '微信版本过低', showCancel: false }
    modal.content = '请升级微信后使用（需基础库 2.16.1 及以上）'
    wx.showModal(modal)
    return false
  }
  if (config.CLOUD_ENV === 'YOUR_CLOUD_ENV_ID') {
    console.warn('[cloud] 云环境 ID 尚未配置，请在 utils/config.js 中替换 CLOUD_ENV')
  }
  wx.cloud.init({ env: config.CLOUD_ENV, traceUser: true })
  initialized = true
  return true
}

function toast(message) {
  wx.showToast({ title: String(message || '').slice(0, 40), icon: 'none', duration: 2500 })
}

/** 当前页完整路径（含参数），用于登录后回跳 */
function currentRoute() {
  try {
    const pages = getCurrentPages()
    const page = pages[pages.length - 1]
    if (!page || !page.route) return ''
    if (page.route.indexOf('pages/login/') === 0 || page.route.indexOf('pages/profile/') === 0) return ''
    const options = page.options || {}
    const query = Object.keys(options)
      .map((key) => `${key}=${encodeURIComponent(options[key])}`)
      .join('&')
    return `/${page.route}${query ? `?${query}` : ''}`
  } catch (e) {
    return ''
  }
}

function handleAuthFailure(err) {
  if (err.code === 'E_AUTH_REQUIRED') {
    const route = currentRoute()
    if (route) session.setRedirect(route)
    session.clear()
    const app = getApp()
    if (app && app.stopUnreadPolling) app.stopUnreadPolling()
    wx.reLaunch({ url: '/pages/login/index' })
    return true
  }
  if (err.code === 'E_PROFILE_REQUIRED') {
    toast(err.message || '请先完善个人资料')
    wx.navigateTo({ url: '/pages/profile/index?mode=edit' })
    return true
  }
  return false
}

/**
 * 统一云函数调用：{name, action, payload} → Promise<data>
 * 失败时 reject {code, message, detail, traceId}；默认自动 Toast，options.silent 可关闭。
 */
function call(name, action, payload, options) {
  const opts = options || {}
  return new Promise((resolve, reject) => {
    if (!init()) {
      reject({ code: 'E_INTERNAL', message: '当前微信版本不支持云开发' })
      return
    }
    wx.cloud.callFunction({
      name,
      data: { action, payload: payload || {} },
      success(res) {
        const body = (res && res.result) || {}
        if (Number.isFinite(body.serverTime)) {
          const app = getApp()
          if (app && app.globalData) {
            app.globalData.serverTimeOffset = body.serverTime - Date.now()
            app.globalData.lastServerTime = body.serverTime
          }
        }
        if (body.ok) {
          resolve(body.data || {})
          return
        }
        const err = {
          code: body.code || 'E_INTERNAL',
          message: body.message || '服务异常，请稍后重试',
          detail: body.detail || null,
          traceId: body.traceId || ''
        }
        if (opts.silent !== true) {
          if (!handleAuthFailure(err)) toast(err.message)
        }
        reject(err)
      },
      fail(error) {
        const err = {
          code: 'E_NETWORK',
          message: '网络异常，请检查网络后重试',
          detail: error,
          traceId: ''
        }
        if (opts.silent !== true) toast(err.message)
        reject(err)
      }
    })
  })
}

function uploadFile(cloudPath, filePath, onProgress) {
  return new Promise((resolve, reject) => {
    const task = wx.cloud.uploadFile({
      cloudPath,
      filePath,
      success(res) {
        resolve(res.fileID)
      },
      fail(error) {
        reject({ code: 'E_NETWORK', message: '上传失败，请重试', detail: error })
      }
    })
    if (task && task.onProgressUpdate && typeof onProgress === 'function') {
      let last = 0
      task.onProgressUpdate((res) => {
        const now = Date.now()
        if (now - last > 100) {
          last = now
          onProgress(res.progress)
        }
      })
    }
  })
}

module.exports = { init, call, toast, uploadFile }
