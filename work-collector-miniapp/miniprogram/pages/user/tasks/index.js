'use strict'

const app = getApp()
const userTask = require('../../../services/userTask')
const { USER_TABS } = require('../../../utils/constants')
const { submissionMeta } = require('../../../utils/status')
const time = require('../../../utils/time')

function decorate(item) {
  const meta = submissionMeta(item.effectiveStatus)
  return Object.assign({}, item, {
    meta,
    remainText: time.remainingText(item.deadlineMs - Date.now()),
    progressText: item.requiredTotal > 0 ? `必填 ${item.requiredDone}/${item.requiredTotal}` : '无必填项',
    percent: item.requiredTotal > 0 ? Math.floor((item.requiredDone / item.requiredTotal) * 100) : 0,
    actionText:
      item.effectiveStatus === 'pending'
        ? '去提交'
        : item.effectiveStatus === 'need_revision'
          ? '去修改'
          : item.effectiveStatus === 'submitted'
            ? '查看 / 修改'
            : '查看'
  })
}

Page({
  data: {
    tabs: USER_TABS.map((item) => ({ key: item.key, label: item.label, count: 0 })),
    tab: 'pending',
    items: [],
    cursor: '',
    loading: true,
    loadingMore: false,
    error: false,
    nomore: false,
    total: 0
  },

  onShow() {
    if (!app.guardRole('user')) return
    this.syncTabBar(0)
    this.refresh(true)
    this.startTimer()
  },

  onHide() {
    this.stopTimer()
  },

  onUnload() {
    this.stopTimer()
  },

  syncTabBar(index) {
    const tabBar = this.getTabBar()
    if (tabBar) tabBar.setData({ selected: index, unread: app.globalData.unreadCount })
  },

  async refresh(silent) {
    if (!silent) this.setData({ loading: true, error: false })
    try {
      const data = await userTask.myTasks(this.data.tab, '', 20)
      this.applyCounts(data.counts || {})
      this.setData({
        items: (data.items || []).map(decorate),
        cursor: data.nextCursor || '',
        nomore: !data.nextCursor,
        total: data.total || 0,
        loading: false,
        error: false
      })
    } catch (err) {
      this.setData({ loading: false, error: true })
    }
  },

  applyCounts(counts) {
    const tabs = this.data.tabs.map((tab) => Object.assign({}, tab, { count: counts[tab.key] || 0 }))
    this.setData({ tabs })
  },

  onTab(e) {
    const tab = e.currentTarget.dataset.key
    if (tab === this.data.tab) return
    this.setData({ tab, items: [], cursor: '', nomore: false, total: 0, loading: true })
    this.refresh(false)
  },

  async loadMore() {
    if (this.data.loading || this.data.loadingMore || this.data.nomore || !this.data.cursor) return
    this.setData({ loadingMore: true })
    try {
      const data = await userTask.myTasks(this.data.tab, this.data.cursor, 20)
      this.applyCounts(data.counts || {})
      this.setData({
        items: this.data.items.concat((data.items || []).map(decorate)),
        cursor: data.nextCursor || '',
        nomore: !data.nextCursor,
        total: data.total || 0
      })
    } catch (err) {
      // 加载更多失败保留已有数据
    } finally {
      this.setData({ loadingMore: false })
    }
  },

  onReachBottom() {
    this.loadMore()
  },

  async onPullDownRefresh() {
    await this.refresh(true)
    wx.stopPullDownRefresh()
  },

  onRetry() {
    this.refresh(false)
  },

  goDetail(e) {
    const taskId = e.currentTarget.dataset.id
    wx.navigateTo({ url: `/pages/user/task-detail/index?taskId=${taskId}` })
  },

  goMessages() {
    wx.switchTab({ url: '/pages/messages/index' })
  },

  startTimer() {
    this.stopTimer()
    this.timer = setInterval(() => {
      const items = this.data.items.map((item) =>
        Object.assign({}, item, { remainText: time.remainingText(item.deadlineMs - Date.now()) })
      )
      this.setData({ items })
    }, 60000)
  },

  stopTimer() {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }
})
