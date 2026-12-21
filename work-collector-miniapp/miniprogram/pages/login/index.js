'use strict'

const session = require('../../store/session')

Page({
  data: {
    agreed: false,
    loading: false,
    error: '',
    disabled: false
  },

  onLoad() {
    if (session.get()) {
      const app = getApp()
      app.bootstrap().catch(() => {})
    }
  },

  toggleAgree() {
    this.setData({ agreed: !this.data.agreed, error: '' })
  },

  goPrivacy() {
    wx.navigateTo({ url: '/pages/common/privacy/index' })
  },

  async onLogin() {
    if (this.data.loading || this.data.disabled) return
    if (!this.data.agreed) {
      this.setData({ error: '请先阅读并同意《隐私保护指引》' })
      return
    }
    this.setData({ loading: true, error: '' })
    const app = getApp()
    try {
      const data = await app.login()
      if (!data.profileComplete) {
        wx.reLaunch({ url: '/pages/profile/index?mode=create' })
      } else {
        app.goHome(data.role)
      }
    } catch (err) {
      this.setData({
        error: err.code === 'E_ACCOUNT_DISABLED' ? err.message : '网络异常，点击重试',
        disabled: err.code === 'E_ACCOUNT_DISABLED'
      })
    } finally {
      this.setData({ loading: false })
    }
  }
})
