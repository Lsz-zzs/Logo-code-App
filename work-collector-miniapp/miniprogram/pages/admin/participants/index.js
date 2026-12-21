'use strict'

const adminTask = require('../../../services/adminTask')

Page({
  data: {
    mode: 'select',
    taskId: '',
    keyword: '',
    users: [],
    total: 0,
    cursor: '',
    loading: true,
    error: false,
    nomore: false,
    selectedIds: [],
    selectedBriefs: [],
    existingIds: []
  },

  async onLoad(options) {
    // AC-A-04：管理子页角色守卫
    if (!getApp().guardRole('admin')) return
    this.setData({ mode: options.mode || 'select', taskId: options.taskId || '' })
    wx.setNavigationBarTitle({ title: this.data.mode === 'append' ? '追加参与人' : '选择参与人' })
    if (this.data.taskId) await this.loadExisting()
    this.loadUsers(true)
  },

  async loadExisting() {
    try {
      const data = await adminTask.getTask(this.data.taskId)
      this.setData({ existingIds: (data.task.participantIds || []).slice() })
    } catch (err) {
      // 追加模式拿不到已有人员时不影响选择
    }
  },

  async loadUsers(reset) {
    if (reset) this.setData({ loading: true, error: false })
    try {
      const data = await adminTask.searchUsers(this.data.keyword, reset ? '' : this.data.cursor)
      const rows = (data.items || []).map((user) =>
        Object.assign({}, user, {
          selected: this.data.selectedIds.indexOf(user.userId) >= 0,
          existing: this.data.existingIds.indexOf(user.userId) >= 0
        })
      )
      this.setData({
        users: reset ? rows : this.data.users.concat(rows),
        total: data.total || 0,
        cursor: data.nextCursor || '',
        nomore: !data.nextCursor,
        loading: false,
        error: false
      })
    } catch (err) {
      this.setData({ loading: false, error: true })
    }
  },

  onSearchInput(e) {
    this.setData({ keyword: e.detail.value })
    if (this.searchTimer) clearTimeout(this.searchTimer)
    this.searchTimer = setTimeout(() => this.loadUsers(true), 300)
  },

  onSearchConfirm() {
    if (this.searchTimer) clearTimeout(this.searchTimer)
    this.loadUsers(true)
  },

  onRetry() {
    this.loadUsers(true)
  },

  onReachBottom() {
    if (!this.data.nomore && !this.data.loading) this.loadUsers(false)
  },

  toggleUser(e) {
    const userId = e.currentTarget.dataset.id
    const user = this.data.users.find((item) => item.userId === userId)
    if (!user || user.existing) return
    const ids = this.data.selectedIds.slice()
    const briefs = this.data.selectedBriefs.slice()
    const index = ids.indexOf(userId)
    if (index >= 0) {
      ids.splice(index, 1)
      const briefIndex = briefs.findIndex((item) => item.userId === userId)
      if (briefIndex >= 0) briefs.splice(briefIndex, 1)
    } else {
      ids.push(userId)
      briefs.push({ userId, name: user.name, dept: user.dept, studentNo: user.studentNo })
    }
    const users = this.data.users.map((item) => Object.assign({}, item, { selected: ids.indexOf(item.userId) >= 0 }))
    this.setData({ selectedIds: ids, selectedBriefs: briefs, users })
  },

  selectPage() {
    const ids = this.data.selectedIds.slice()
    const briefs = this.data.selectedBriefs.slice()
    this.data.users.forEach((user) => {
      if (user.existing || ids.indexOf(user.userId) >= 0) return
      ids.push(user.userId)
      briefs.push({ userId: user.userId, name: user.name, dept: user.dept, studentNo: user.studentNo })
    })
    const users = this.data.users.map((item) => Object.assign({}, item, { selected: true }))
    this.setData({ selectedIds: ids, selectedBriefs: briefs, users })
  },

  clearAll() {
    const users = this.data.users.map((item) => Object.assign({}, item, { selected: false }))
    this.setData({ selectedIds: [], selectedBriefs: [], users })
  },

  removeSelected(e) {
    const userId = e.currentTarget.dataset.id
    const ids = this.data.selectedIds.filter((id) => id !== userId)
    const briefs = this.data.selectedBriefs.filter((item) => item.userId !== userId)
    const users = this.data.users.map((item) => Object.assign({}, item, { selected: ids.indexOf(item.userId) >= 0 }))
    this.setData({ selectedIds: ids, selectedBriefs: briefs, users })
  },

  confirm() {
    if (!this.data.selectedIds.length) {
      wx.showToast({ title: '请选择至少 1 名参与人', icon: 'none' })
      return
    }
    const channel = this.getOpenerEventChannel && this.getOpenerEventChannel()
    if (channel && channel.emit) {
      channel.emit('selected', { ids: this.data.selectedIds, briefs: this.data.selectedBriefs })
    }
    wx.navigateBack()
  }
})
