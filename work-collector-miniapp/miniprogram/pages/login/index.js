'use strict'

const session = require('../../store/session')

Page({
  data: {
    agreed: false,
    loading: false,
    error: '',
    disabled: false
  },

  onLoad(options) {
    this.redirect = options && options.redirect ? decodeURIComponent(options.redirect) : ''
    if (this.redirect) session.setRedirect(this.redirect)
    // P2-19/P0：已同意过的用户回显勾选；未同意时不 bootstrap，必须停在登录页完成同意
    const saved = session.get()
    if (saved && saved.privacyAgreed) this.setData({ agreed: true })
    if (saved && saved.privacyAgreed) {
      const app = getApp()
      app
        .bootstrap()
        .then(() => {
          const target = this.redirect || session.takeRedirect()
          if (target) wx.reLaunch({ url: target })
        })
        .catch(() => {})
    }
  },

  /** 登录成功后按 redirect 回跳（AC-H-09），否则按角色回首页 */
  afterLogin(data) {
    const target = this.redirect || session.takeRedirect()
    if (!data.profileComplete) {
      const suffix = target ? `&redirect=${encodeURIComponent(target)}` : ''
      wx.reLaunch({ url: `/pages/profile/index?mode=create${suffix}` })
      return
    }
    if (target) {
      wx.reLaunch({ url: target })
      return
    }
    getApp().goHome(data.role)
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
      const data = await app.login(this.data.agreed)
      this.afterLogin(data)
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
