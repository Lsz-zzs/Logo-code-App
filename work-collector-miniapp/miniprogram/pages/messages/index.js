'use strict'

const app = getApp()
const msgService = require('../../services/msg')
const session = require('../../store/session')
const { MESSAGE_FILTERS } = require('../../utils/constants')

const TYPE_META = {
  task_published: { label: '任务', tone: 'brand' },
  task_changed: { label: '任务', tone: 'brand' },
  task_closed: { label: '任务', tone: 'neutral' },
  reminder: { label: '提醒', tone: 'warning' },
  urge: { label: '催办', tone: 'danger' },
  revision: { label: '退回', tone: 'warning' }
}

function decorate(item) {
  const meta = TYPE_META[item.type] || { label: '消息', tone: 'neutral' }
  return Object.assign({}, item, { typeLabel: meta.label, tone: meta.tone })
}

Page({
  data: {
    filters: MESSAGE_FILTERS,
    filter: 'all',
    items: [],
    cursor: '',
    loading: true,
    error: false,
    nomore: false,
    unread: 0,
    showMarkAll: false
  },

  onShow() {
    if (!app.guardPrivacy()) return
    const role = app.globalData.role === 'guest' ? session.role() : app.globalData.role
    if (role === 'guest') {
      wx.reLaunch({ url: '/pages/login/index' })
      return
    }
    this.syncTabBar()
    this.refreshUnread()
    this.load(true)
  },

  syncTabBar() {
    const tabBar = this.getTabBar()
    if (tabBar) tabBar.setData({ selected: 1, unread: app.globalData.unreadCount })
  },

  async refreshUnread() {
    try {
      const data = await msgService.unreadCount()
      this.setData({ unread: data.count || 0 })
      app.setUnread(data.count || 0)
    } catch (err) {
      // 未读数失败不影响列表
    }
  },

  async load(silent) {
    if (!silent) this.setData({ loading: true, error: false })
    try {
      const data = await msgService.list(this.data.filter, '')
      this.setData({
        items: (data.items || []).map(decorate),
        cursor: data.nextCursor || '',
        nomore: !data.nextCursor,
        loading: false,
        error: false
      })
    } catch (err) {
      this.setData({ loading: false, error: true })
    }
  },

  async loadMore() {
    if (this.data.loading || !this.data.cursor) return
    try {
      const data = await msgService.list(this.data.filter, this.data.cursor)
      this.setData({
        items: this.data.items.concat((data.items || []).map(decorate)),
        cursor: data.nextCursor || '',
        nomore: !data.nextCursor
      })
    } catch (err) {
      // 保留已有消息
    }
  },

  onReachBottom() {
    this.loadMore()
  },

  onPullDownRefresh() {
    this.load(true).then(() => wx.stopPullDownRefresh())
  },

  onFilter(e) {
    const filter = e.currentTarget.dataset.key
    if (filter === this.data.filter) return
    this.setData({ filter, items: [], cursor: '', nomore: false, loading: true })
    this.load(false)
  },

  async openMessage(e) {
    const index = e.currentTarget.dataset.index
    const item = this.data.items[index]
    if (!item) return
    if (!item.read) {
      msgService.markRead([item.id]).catch(() => {})
      const items = this.data.items.slice()
      items[index] = Object.assign({}, item, { read: true })
      this.setData({ items, unread: Math.max(this.data.unread - 1, 0) })
      app.setUnread(Math.max(app.globalData.unreadCount - 1, 0))
    }
    if (!item.taskId) return
    const role = session.role()
    wx.navigateTo({
      url:
        role === 'admin'
          ? `/pages/admin/task-stats/index?taskId=${item.taskId}`
          : `/pages/user/task-detail/index?taskId=${item.taskId}`
    })
  },

  askMarkAll() {
    if (!this.data.unread) return
    this.setData({ showMarkAll: true })
  },

  closeMarkAll() {
    this.setData({ showMarkAll: false })
  },

  onReload() {
    this.load(false)
  },

  async confirmMarkAll() {
    this.setData({ showMarkAll: false })
    try {
      await msgService.markAllRead()
      const items = this.data.items.map((item) => Object.assign({}, item, { read: true }))
      this.setData({ items, unread: 0 })
      app.setUnread(0)
      wx.showToast({ title: '已全部标记为已读', icon: 'success' })
    } catch (err) {
      wx.showToast({ title: '操作失败，请重试', icon: 'none' })
    }
  }
})
