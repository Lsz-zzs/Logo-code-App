'use strict'

const session = require('../../store/session')

Component({
  data: {
    role: 'user',
    selected: 0,
    unread: 0,
    items: []
  },
  lifetimes: {
    attached() {
      this.refresh()
    }
  },
  pageLifetimes: {
    show() {
      this.refresh()
    }
  },
  methods: {
    refresh() {
      const role = session.role() === 'admin' ? 'admin' : 'user'
      const items =
        role === 'admin'
          ? [
              { path: 'pages/admin/tasks/index', text: '管理', icon: 'admin' },
              { path: 'pages/messages/index', text: '消息', icon: 'message' },
              { path: 'pages/mine/index', text: '我的', icon: 'mine' }
            ]
          : [
              { path: 'pages/user/tasks/index', text: '任务', icon: 'task' },
              { path: 'pages/messages/index', text: '消息', icon: 'message' },
              { path: 'pages/mine/index', text: '我的', icon: 'mine' }
            ]
      const app = getApp()
      this.setData({
        role,
        items,
        unread: (app && app.globalData && app.globalData.unreadCount) || 0
      })
    },
    onSwitch(e) {
      const path = e.currentTarget.dataset.path
      const index = Number(e.currentTarget.dataset.index) || 0
      this.setData({ selected: index })
      wx.switchTab({ url: `/${path}` })
    }
  }
})
