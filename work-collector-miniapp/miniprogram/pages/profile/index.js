'use strict'

const auth = require('../../services/auth')
const session = require('../../store/session')
const validators = require('../../utils/validators')

Page({
  data: {
    mode: 'create',
    name: '',
    dept: '',
    studentNo: '',
    phone: '',
    errors: {},
    saving: false
  },

  onLoad(options) {
    const mode = options.mode === 'edit' ? 'edit' : 'create'
    const user = session.user() || {}
    this.setData({
      mode,
      name: user.name || '',
      dept: user.dept || '',
      studentNo: user.studentNo || '',
      phone: user.phone || ''
    })
    wx.setNavigationBarTitle({ title: mode === 'create' ? '完善资料' : '编辑资料' })
  },

  onInput(e) {
    const field = e.currentTarget.dataset.field
    const patch = {}
    patch[field] = e.detail.value
    patch[`errors.${field}`] = ''
    this.setData(patch)
  },

  async onSave() {
    if (this.data.saving) return
    const profile = {
      name: this.data.name,
      dept: this.data.dept,
      studentNo: this.data.studentNo,
      phone: this.data.phone
    }
    const check = validators.validateProfile(profile)
    if (!check.ok) {
      this.setData({ errors: check.errors })
      return
    }
    this.setData({ saving: true, errors: {} })
    try {
      const data = await auth.saveProfile(profile)
      session.patchUser(data.user)
      const current = session.get()
      if (current) session.save(Object.assign({}, current, { profileComplete: true }))
      wx.showToast({ title: '已保存', icon: 'success' })
      setTimeout(() => {
        if (this.data.mode === 'create') {
          const app = getApp()
          app.login().then((res) => app.goHome(res.role)).catch(() => wx.switchTab({ url: '/pages/user/tasks/index' }))
        } else {
          wx.navigateBack()
        }
      }, 400)
    } catch (err) {
      if (err.detail && err.detail.errors) {
        const errors = {}
        err.detail.errors.forEach((item) => {
          errors[item.field] = item.message
        })
        this.setData({ errors })
      }
    } finally {
      this.setData({ saving: false })
    }
  }
})
