'use strict'

const cloud = require('./services/cloud')
const session = require('./store/session')
const auth = require('./services/auth')
const msg = require('./services/msg')

App({
  globalData: {
    session: null,
    role: 'guest',
    serverTimeOffset: 0,
    lastServerTime: 0,
    unreadCount: 0,
    unreadTimer: null
  },

  onLaunch() {
    cloud.init()
    this.restoreSession()
  },

  onShow() {
    const saved = session.get()
    // P1：未同意隐私的会话不启动消息轮询，避免触发 E_PRIVACY_REQUIRED 噪音
    if (saved && !saved.privacyAgreed) {
      this.stopUnreadPolling()
      return
    }
    this.startUnreadPolling()
  },

  onHide() {
    this.stopUnreadPolling()
  },

  restoreSession() {
    const saved = session.get()
    this.globalData.session = saved
    this.globalData.role = saved ? saved.role : 'guest'
  },

  /** 登录（静默）：写入会话，返回 auth.login 的 data */
  async login(privacyAgreed) {
    const data = await auth.login(privacyAgreed)
    const saved = session.save({
      userId: data.userId,
      role: data.role,
      profileComplete: !!data.profileComplete,
      privacyAgreed: !!data.privacyAgreed,
      user: data.user,
      unreadCount: data.unreadCount || 0,
      loggedAt: Date.now()
    })
    this.globalData.session = saved
    this.globalData.role = data.role
    this.setUnread(data.unreadCount || 0)
    if (data.privacyAgreed) this.startUnreadPolling()
    return data
  },

  /** 冷启动引导：有会话直接回首页；否则静默登录后按资料完成度分流 */
  async bootstrap() {
    const saved = session.get()
    if (saved) {
      this.globalData.session = saved
      this.globalData.role = saved.role
      // P0 AC-M-04：存量/本地会话未同意隐私时不得进入业务页，必须回登录页重新同意
      if (!saved.privacyAgreed) {
        wx.reLaunch({ url: '/pages/login/index' })
        return saved
      }
      if (!saved.profileComplete) {
        wx.reLaunch({ url: '/pages/profile/index?mode=create' })
        return saved
      }
      this.goHome(saved.role)
      return saved
    }
    const data = await this.login()
    if (!data.privacyAgreed) {
      wx.reLaunch({ url: '/pages/login/index' })
    } else if (!data.profileComplete) {
      wx.reLaunch({ url: '/pages/profile/index?mode=create' })
    } else {
      this.goHome(data.role)
    }
    return data
  },

  goHome(role) {
    wx.switchTab({ url: role === 'admin' ? '/pages/admin/tasks/index' : '/pages/user/tasks/index' })
  },

  /** P1：业务页隐私守卫。无会话或未同意时统一回登录/隐私页，页面不得渲染本地缓存 PII */
  guardPrivacy() {
    const saved = session.get()
    if (!saved || !saved.privacyAgreed) {
      wx.reLaunch({ url: '/pages/login/index' })
      return false
    }
    return true
  },

  /** 角色守卫：页面 onShow 调用；不匹配时提示并回首页 */
  guardRole(expected) {
    const saved = session.get()
    if (saved && !saved.privacyAgreed) {
      wx.reLaunch({ url: '/pages/login/index' })
      return false
    }
    const current = this.globalData.role === 'guest' ? session.role() : this.globalData.role
    if (current === expected) return true
    if (current === 'guest') {
      wx.reLaunch({ url: '/pages/login/index' })
      return false
    }
    wx.showToast({ title: '无权限访问', icon: 'none' })
    this.goHome(current)
    return false
  },

  setUnread(count) {
    const value = Number(count) || 0
    this.globalData.unreadCount = value
    const pages = getCurrentPages()
    const page = pages[pages.length - 1]
    if (page && typeof page.getTabBar === 'function') {
      const tabBar = page.getTabBar()
      if (tabBar) tabBar.setData({ unread: value })
    }
  },

  refreshUnread() {
    if (!session.get()) return Promise.resolve(0)
    return msg
      .unreadCount()
      .then((data) => {
        this.setUnread(data.count || 0)
        return data.count || 0
      })
      .catch(() => this.globalData.unreadCount)
  },

  startUnreadPolling() {
    this.stopUnreadPolling()
    const saved = session.get()
    if (!saved || !saved.privacyAgreed) return
    this.refreshUnread()
    this.globalData.unreadTimer = setInterval(() => {
      this.refreshUnread()
    }, 60000)
  },

  stopUnreadPolling() {
    if (this.globalData.unreadTimer) {
      clearInterval(this.globalData.unreadTimer)
      this.globalData.unreadTimer = null
    }
  }
})
