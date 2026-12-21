'use strict'

const app = getApp()
const auth = require('../../services/auth')
const msgService = require('../../services/msg')
const session = require('../../store/session')
const config = require('../../utils/config')

Page({
  data: {
    user: {},
    role: 'user',
    isAdmin: false,
    unread: 0,
    initial: '',
    version: config.APP_VERSION,
    privacyUpdatedAt: config.PRIVACY_UPDATED_AT
  },

  onShow() {
    if (!app.guardPrivacy()) return
    const role = app.globalData.role === 'guest' ? session.role() : app.globalData.role
    if (role === 'guest') {
      wx.reLaunch({ url: '/pages/login/index' })
      return
    }
    this.syncTabBar()
    this.refresh()
  },

  syncTabBar() {
    const tabBar = this.getTabBar()
    if (tabBar) tabBar.setData({ selected: 2, unread: app.globalData.unreadCount })
  },

  async refresh() {
    const saved = session.get()
    if (saved) {
      this.applyUser(saved.user, saved.role)
    }
    try {
      const data = await auth.getMe()
      if (data.user) {
        session.patchUser(data.user)
        this.applyUser(data.user, data.role)
      }
      this.setData({ unread: data.unreadCount || 0 })
      app.setUnread(data.unreadCount || 0)
    } catch (err) {
      // 静默失败，使用缓存资料
    }
  },

  applyUser(user, role) {
    const u = user || {}
    this.setData({
      user: u,
      role: role || 'user',
      isAdmin: (role || 'user') === 'admin',
      initial: (u.name || '我').slice(0, 1)
    })
  },

  async refreshUnread() {
    try {
      const data = await msgService.unreadCount()
      this.setData({ unread: data.count || 0 })
      app.setUnread(data.count || 0)
    } catch (err) {
      // 忽略
    }
  },

  editProfile() {
    wx.navigateTo({ url: '/pages/profile/index?mode=edit' })
  },

  goMessages() {
    wx.switchTab({ url: '/pages/messages/index' })
  },

  goAdmin() {
    wx.switchTab({ url: '/pages/admin/tasks/index' })
  },

  goPrivacy() {
    wx.navigateTo({ url: '/pages/common/privacy/index' })
  },

  requestSubscribe() {
    const ids = [config.SUBSCRIBE_TEMPLATE_IDS.deadline, config.SUBSCRIBE_TEMPLATE_IDS.revision].filter(Boolean)
    if (!ids.length) {
      wx.showToast({ title: '管理员尚未配置订阅消息', icon: 'none' })
      return
    }
    wx.requestSubscribeMessage({
      tmplIds: ids,
      success: (res) => {
        ids.forEach((id) => {
          if (res[id] === 'accept') msgService.reportSubQuota(id, true)
        })
        wx.showToast({ title: '已开启截止提醒', icon: 'success' })
      },
      fail: () => {
        wx.showToast({ title: '开启失败，请稍后重试', icon: 'none' })
      }
    })
  },

  about() {
    const modal = { title: '收集管家', confirmText: '知道了', showCancel: false }
    modal.content = `版本 v${config.APP_VERSION}\n用于单位材料收集、提醒与导出`
    wx.showModal(modal)
  }
})
