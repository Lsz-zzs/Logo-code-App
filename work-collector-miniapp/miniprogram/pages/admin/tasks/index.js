'use strict'

const app = getApp()
const adminTask = require('../../../services/adminTask')
const session = require('../../../store/session')
const { ADMIN_TASK_FILTERS } = require('../../../utils/constants')

const FILTERS = [{ key: 'all', label: '全部' }].concat(ADMIN_TASK_FILTERS.map((item) => ({ key: item.key, label: item.label })))

function decorate(task) {
  let actions = []
  if (task.status === 'draft') {
    actions = [
      { key: 'edit', label: '继续编辑' },
      { key: 'publish', label: '发布', primary: true }
    ]
  } else if (task.status === 'published') {
    actions = [
      { key: 'urge', label: '催办未交' },
      { key: 'export', label: '导出清单' }
    ]
  } else if (task.status === 'closed') {
    actions = [
      { key: 'urge', label: '催办未交' },
      { key: 'export', label: '导出清单' }
    ]
  } else {
    actions = [{ key: 'view', label: '查看' }]
  }
  const stats = task.stats || {}
  return Object.assign({}, task, {
    actions,
    building: task.rosterState === 'building',
    progressText: `${stats.submitted || 0}/${task.rosterCount || 0}`,
    totalText: task.scopeType === 'all' ? '全员' : `指定 ${task.rosterCount || 0} 人`
  })
}

Page({
  data: {
    filters: FILTERS,
    status: 'all',
    items: [],
    cursor: '',
    loading: true,
    error: false,
    nomore: false,
    showPublish: false,
    pendingPublish: null,
    publishing: false
  },

  onShow() {
    if (!app.guardRole('admin')) return
    this.syncTabBar()
    this.refresh(true)
  },

  syncTabBar() {
    const tabBar = this.getTabBar()
    if (tabBar) tabBar.setData({ selected: 0, unread: app.globalData.unreadCount })
  },

  async refresh(silent) {
    if (!silent) this.setData({ loading: true, error: false })
    try {
      const data = await adminTask.listTasks(this.data.status, '')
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
      const data = await adminTask.listTasks(this.data.status, this.data.cursor)
      this.setData({
        items: this.data.items.concat((data.items || []).map(decorate)),
        cursor: data.nextCursor || '',
        nomore: !data.nextCursor
      })
    } catch (err) {
      // 忽略
    }
  },

  onReachBottom() {
    this.loadMore()
  },

  onPullDownRefresh() {
    this.refresh(true).then(() => wx.stopPullDownRefresh())
  },

  onFilter(e) {
    const status = e.currentTarget.dataset.key
    if (status === this.data.status) return
    this.setData({ status, items: [], cursor: '', nomore: false, loading: true })
    this.refresh(false)
  },

  onRetry() {
    this.refresh(false)
  },

  goCreate() {
    wx.navigateTo({ url: '/pages/admin/task-edit/index?mode=create' })
  },

  goStats(e) {
    const taskId = e.currentTarget.dataset.id
    wx.navigateTo({ url: `/pages/admin/task-stats/index?taskId=${taskId}` })
  },

  onAction(e) {
    const taskId = e.currentTarget.dataset.id
    const action = e.currentTarget.dataset.action
    if (action === 'edit') {
      wx.navigateTo({ url: `/pages/admin/task-edit/index?mode=edit&taskId=${taskId}` })
      return
    }
    if (action === 'publish') {
      const task = this.data.items.find((item) => item.taskId === taskId)
      this.setData({ showPublish: true, pendingPublish: task || null })
      return
    }
    if (action === 'urge') {
      wx.navigateTo({ url: `/pages/admin/task-stats/index?taskId=${taskId}&auto=urge` })
      return
    }
    if (action === 'export') {
      wx.navigateTo({ url: `/pages/admin/task-stats/index?taskId=${taskId}&auto=export` })
      return
    }
    wx.navigateTo({ url: `/pages/admin/task-stats/index?taskId=${taskId}` })
  },

  closePublish() {
    if (this.data.publishing) return
    this.setData({ showPublish: false, pendingPublish: null })
  },

  async confirmPublish() {
    const task = this.data.pendingPublish
    if (!task || this.data.publishing) return
    this.setData({ publishing: true })
    try {
      const data = await adminTask.publish(task.taskId)
      wx.showToast({ title: data.rosterState === 'ready' ? '已发布' : '发布成功，名单生成中', icon: 'none' })
      this.setData({ showPublish: false, pendingPublish: null })
      this.refresh(true)
    } catch (err) {
      this.setData({ showPublish: false, pendingPublish: null })
    } finally {
      this.setData({ publishing: false })
    }
  }
})
