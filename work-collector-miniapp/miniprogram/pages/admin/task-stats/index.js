'use strict'

const adminTask = require('../../../services/adminTask')
const fileService = require('../../../services/file')
const fileUtil = require('../../../utils/file')
const time = require('../../../utils/time')
const { submissionMeta } = require('../../../utils/status')
const { STATS_TABS, REMINDER_PRESETS, LIMITS } = require('../../../utils/constants')

const POLL_BASE = 5000
const POLL_MAX = 60000

function decorateRow(item) {
  const meta = submissionMeta(item.status)
  return Object.assign({}, item, {
    meta,
    canUrge: item.status === 'pending' || item.status === 'overdue' || item.status === 'need_revision' || item.status === 'revision_expired',
    canReturn: item.status === 'submitted' || item.status === 'submitted_locked' || item.status === 'need_revision'
  })
}

function reminderOptionsOf(offsets) {
  const list = Array.isArray(offsets) ? offsets : []
  return REMINDER_PRESETS.map((preset) => ({
    label: preset.label,
    value: preset.value,
    selected: list.indexOf(preset.value) >= 0
  }))
}

Page({
  data: {
    taskId: '',
    task: null,
    counts: { total: 0, submitted: 0, needRevision: 0, pending: 0, closedUnsubmitted: 0 },
    progress: 0,
    rosterState: 'none',
    loading: true,
    error: false,
    lastUpdated: '',
    polling: false,
    tabs: STATS_TABS.map((item) => Object.assign({}, item, { count: 0 })),
    tab: 'pending',
    keyword: '',
    items: [],
    total: 0,
    cursor: '',
    listLoading: false,
    listError: false,
    nomore: false,
    showUser: false,
    userLoading: false,
    userDetail: null,
    showUrge: false,
    urgeMode: 'pending',
    urgeUserIds: [],
    urgeSending: false,
    urgeResult: null,
    showReturn: false,
    returnUserId: '',
    returnName: '',
    returnNote: '',
    returnDate: '',
    returnTime: '',
    returning: false,
    showExport: false,
    exportFormat: 'xlsx',
    exporting: false,
    exportInfo: null,
    exportResult: null,
    showMore: false,
    showExtend: false,
    extendDate: '',
    extendTime: '',
    showReminders: false,
    reminderDraft: [],
    reminderOptions: [],
    reminderEnabledDraft: true,
    showLogs: false,
    logsLoading: false,
    logs: [],
    logsSummary: [],
    showAudit: false,
    auditLoading: false,
    auditItems: [],
    showMedia: false,
    mediaLoading: false,
    mediaItems: [],
    mediaBusy: false,
    repairing: false,
    showArchive: false,
    archiveReason: '',
    reminderPresets: REMINDER_PRESETS,
    urgeMaxUsers: LIMITS.urgeMaxUsers
  },

  onLoad(options) {
    // AC-A-04：管理子页同样做角色守卫，普通用户直达时提示并回首页
    if (!getApp().guardRole('admin')) return
    this.taskId = options.taskId || ''
    this.pollFailures = 0
    this.polling = false
    this.inited = false
    this.setData({ taskId: this.taskId })
    this.loadAll().then(() => {
      this.inited = true
      this.startPolling()
      if (options.auto === 'urge') this.askUrge('pending')
      if (options.auto === 'export') this.openExport()
    })
  },

  onShow() {
    if (this.inited) {
      this.refreshAll(true)
      this.startPolling()
    }
  },

  onHide() {
    this.stopPolling()
  },

  onUnload() {
    this.stopPolling()
  },

  onPullDownRefresh() {
    this.refreshAll(true).then(() => wx.stopPullDownRefresh())
  },

  onReachBottom() {
    this.loadMore()
  },

  async loadAll() {
    this.setData({ loading: true, error: false })
    try {
      const taskData = await adminTask.getTask(this.taskId)
      this.setData({ task: taskData.task, loading: false })
      await Promise.all([this.loadStats(true), this.loadList(true)])
    } catch (err) {
      this.setData({ loading: false, error: true })
    }
  },

  async refreshAll(silent) {
    if (!silent) this.setData({ loading: true, error: false })
    try {
      const taskData = await adminTask.getTask(this.taskId)
      this.setData({ task: taskData.task, loading: false, error: false })
      await Promise.all([this.loadStats(true), this.loadList(true)])
    } catch (err) {
      this.setData({ loading: false, error: true })
    }
  },

  onRetry() {
    this.loadAll()
  },

  onReloadList() {
    this.loadList(true)
  },

  /* ------------------------------- 统计与轮询 ------------------------------ */

  applyStats(data) {
    const counts = data.counts || {}
    const tabs = this.data.tabs.map((tab) => {
      let count = 0
      if (tab.key === 'pending') count = (counts.pending || 0) + (counts.closedUnsubmitted || 0)
      else if (tab.key === 'revision') count = counts.needRevision || 0
      else if (tab.key === 'submitted') count = counts.submitted || 0
      else count = counts.total || 0
      return Object.assign({}, tab, { count })
    })
    this.setData({
      counts,
      progress: data.progress || 0,
      rosterState: data.rosterState || 'none',
      tabs
    })
  },

  async loadStats(silent) {
    try {
      const data = await adminTask.getStats(this.taskId)
      this.applyStats(data)
      this.setData({ lastUpdated: time.formatShortDateTime(Date.now()) })
      return data
    } catch (err) {
      if (!silent) wx.showToast({ title: '统计刷新失败', icon: 'none' })
      throw err
    }
  },

  startPolling() {
    this.stopPolling()
    this.schedulePoll(POLL_BASE)
  },

  schedulePoll(delay) {
    this.pollTimer = setTimeout(() => this.poll(), delay)
  },

  stopPolling() {
    if (this.pollTimer) {
      clearTimeout(this.pollTimer)
      this.pollTimer = null
    }
  },

  /** 单请求锁 + 失败指数退避（最多 60s） */
  async poll() {
    if (this.polling) {
      this.schedulePoll(POLL_BASE)
      return
    }
    this.polling = true
    this.setData({ polling: true })
    try {
      await this.loadStats(true)
      this.pollFailures = 0
      this.polling = false
      this.setData({ polling: false })
      this.schedulePoll(POLL_BASE)
    } catch (err) {
      this.pollFailures = Math.min(this.pollFailures + 1, 4)
      this.polling = false
      this.setData({ polling: false })
      this.schedulePoll(Math.min(POLL_BASE * Math.pow(2, this.pollFailures), POLL_MAX))
    }
  },

  /* --------------------------------- 名单 --------------------------------- */

  async loadList(reset) {
    if (reset) this.setData({ listLoading: true, listError: false })
    try {
      const data = await adminTask.listParticipants({
        taskId: this.taskId,
        tab: this.data.tab,
        keyword: this.data.keyword,
        cursor: reset ? '' : this.data.cursor
      })
      const rows = (data.items || []).map(decorateRow)
      this.setData({
        items: reset ? rows : this.data.items.concat(rows),
        total: data.total || 0,
        cursor: data.nextCursor || '',
        nomore: !data.nextCursor,
        listLoading: false,
        listError: false
      })
    } catch (err) {
      this.setData({ listLoading: false, listError: true })
    }
  },

  async loadMore() {
    if (this.data.listLoading || this.data.nomore) return
    await this.loadList(false)
  },

  onTab(e) {
    const tab = e.currentTarget.dataset.key
    if (tab === this.data.tab) return
    this.setData({ tab, items: [], cursor: '', nomore: false })
    this.loadList(true)
  },

  onSearchInput(e) {
    const keyword = e.detail.value
    this.setData({ keyword })
    if (this.searchTimer) clearTimeout(this.searchTimer)
    this.searchTimer = setTimeout(() => {
      this.setData({ cursor: '', nomore: false })
      this.loadList(true)
    }, 300)
  },

  onSearchConfirm() {
    if (this.searchTimer) clearTimeout(this.searchTimer)
    this.setData({ cursor: '', nomore: false })
    this.loadList(true)
  },

  /* -------------------------------- 成员详情 ------------------------------- */

  async openUser(e) {
    const userId = e.currentTarget.dataset.id
    this.setData({ showUser: true, userLoading: true, userDetail: null })
    try {
      const data = await adminTask.getSubmission(this.taskId, userId)
      this.setData({ userDetail: data, userLoading: false })
    } catch (err) {
      this.setData({ showUser: false, userLoading: false })
    }
  },

  closeUser() {
    this.setData({ showUser: false, userDetail: null })
  },

  async previewUserFile(e) {
    const id = e.currentTarget.dataset.id
    const detail = this.data.userDetail
    if (!detail) return
    const file = (detail.files || []).find((item) => item.id === id)
    if (!file) return
    // P1-A：待审核图片在详情中占位展示，不提供普通预览入口，避免绕过复核
    if (file.reviewable) {
      wx.showToast({ title: '待审核图片，请到图片复核查看', icon: 'none' })
      return
    }
    try {
      // 管理员不是文件创建者，必须走云函数换临时链接（并记录审计）
      const data = await fileService.getFileUrl(file.id, 'admin_preview')
      fileUtil.openUrl(data.url, data.ext || file.ext)
    } catch (err) {
      wx.showToast({ title: '文件不可访问', icon: 'none' })
    }
  },

  urgeUser() {
    const detail = this.data.userDetail
    if (!detail) return
    this.closeUser()
    this.askUrge('selected', [detail.userId])
  },

  /* --------------------------------- 催办 --------------------------------- */

  onAskUrge(e) {
    const mode = e.currentTarget.dataset.mode || 'pending'
    const userId = e.currentTarget.dataset.id
    this.askUrge(mode, userId ? [userId] : [])
  },

  askUrge(mode, userIds) {
    if (this.data.rosterState !== 'ready') {
      wx.showToast({ title: '名单生成中，完成后可催办', icon: 'none' })
      return
    }
    this.setData({
      showUrge: true,
      urgeMode: mode || 'pending',
      urgeUserIds: userIds || [],
      urgeResult: null
    })
  },

  closeUrge() {
    if (this.data.urgeSending) return
    this.setData({ showUrge: false })
  },

  onUrgeMode(e) {
    this.setData({ urgeMode: e.currentTarget.dataset.value })
  },

  async confirmUrge() {
    if (this.data.urgeSending) return
    this.setData({ urgeSending: true, urgeResult: null })
    try {
      const data = await adminTask.urge(this.taskId, this.data.urgeMode, this.data.urgeUserIds)
      this.setData({ urgeResult: data, urgeSending: false })
      this.loadList(true)
      this.loadStats(true)
    } catch (err) {
      this.setData({ urgeSending: false })
    }
  },

  /* --------------------------------- 退回 --------------------------------- */

  openReturn(e) {
    const detail = this.data.userDetail
    const dataset = (e && e.currentTarget && e.currentTarget.dataset) || {}
    const userId = dataset.id || (detail && detail.userId)
    if (!userId) return
    const name = dataset.name || (detail && detail.user && detail.user.name)
    const base = Math.max((this.data.task && this.data.task.deadlineMs) || 0, Date.now() + 24 * 3600 * 1000)
    const picker = time.splitPickerValue(base)
    this.setData({
      showUser: false,
      showReturn: true,
      returnUserId: userId,
      returnName: name || '',
      returnNote: '',
      returnDate: picker.date,
      returnTime: picker.time
    })
  },

  closeReturn() {
    if (this.data.returning) return
    this.setData({ showReturn: false })
  },

  onReturnNote(e) {
    this.setData({ returnNote: e.detail.value })
  },

  onReturnDate(e) {
    this.setData({ returnDate: e.detail.value })
  },

  onReturnTime(e) {
    this.setData({ returnTime: e.detail.value })
  },

  async confirmReturn() {
    const note = String(this.data.returnNote || '').trim()
    if (!note) {
      wx.showToast({ title: '请填写退回原因', icon: 'none' })
      return
    }
    const ms = time.joinPickerValue(this.data.returnDate, this.data.returnTime)
    if (!ms) {
      wx.showToast({ title: '请选择修改截止时间', icon: 'none' })
      return
    }
    this.setData({ returning: true })
    try {
      await adminTask.returnSubmission(this.taskId, this.data.returnUserId, note, ms)
      this.setData({ showReturn: false, returning: false })
      wx.showToast({ title: '已退回', icon: 'success' })
      this.loadList(true)
      this.loadStats(true)
    } catch (err) {
      this.setData({ returning: false })
    }
  },

  /* --------------------------------- 导出 --------------------------------- */

  openExport() {
    if (this.data.rosterState !== 'ready') {
      wx.showToast({ title: '名单生成中，完成后可导出', icon: 'none' })
      return
    }
    this.setData({ showExport: true, exportFormat: 'xlsx', exportInfo: null, exportResult: null })
  },

  closeExport() {
    if (this.data.exporting) return
    this.setData({ showExport: false })
  },

  onExportFormat(e) {
    this.setData({ exportFormat: e.currentTarget.dataset.value })
  },

  async confirmExport() {
    if (this.data.exporting) return
    this.setData({ exporting: true, exportResult: null, exportInfo: { status: 'processing', progress: 0 } })
    try {
      const created = await adminTaskCreateExport(this.taskId, this.data.exportFormat)
      if (created.status === 'done') {
        this.setData({
          exporting: false,
          exportResult: {
            exportId: created.exportId,
            rowCount: created.rowCount,
            sizeText: time.formatSize(created.size),
            status: 'done'
          }
        })
        return
      }
      const finalData = await require('../../../services/exporter').poll(created.exportId, (info) => {
        this.setData({ exportInfo: info })
      })
      this.setData({
        exporting: false,
        exportResult: {
          exportId: finalData.exportId,
          rowCount: finalData.rowCount,
          sizeText: time.formatSize(finalData.size),
          status: finalData.status,
          errorMsg: finalData.errorMsg
        }
      })
    } catch (err) {
      this.setData({
        exporting: false,
        exportResult: { status: 'failed', errorMsg: (err && err.message) || '导出失败，请重试' }
      })
    }
  },

  async downloadExport() {
    const result = this.data.exportResult
    if (!result || result.status !== 'done') return
    if (this.data.exportFormat === 'csv') {
      wx.showToast({ title: 'CSV 请使用“转发到聊天”发送', icon: 'none', duration: 2500 })
      return
    }
    try {
      wx.showLoading({ title: '正在下载', mask: true })
      const file = await require('../../../services/exporter').download(result.exportId)
      wx.hideLoading()
      wx.openDocument({
        filePath: file.tempFilePath,
        fileType: this.data.exportFormat,
        showMenu: true,
        fail() {
          wx.showToast({ title: '打开失败，请转发文件', icon: 'none' })
        }
      })
    } catch (err) {
      wx.hideLoading()
      wx.showToast({ title: '下载失败，请重试', icon: 'none' })
    }
  },

  async shareExport() {
    const result = this.data.exportResult
    if (!result || result.status !== 'done') return
    try {
      wx.showLoading({ title: '正在准备', mask: true })
      const file = await require('../../../services/exporter').download(result.exportId)
      wx.hideLoading()
      if (!wx.shareFileMessage) {
        wx.showToast({ title: '当前微信版本不支持转发', icon: 'none' })
        return
      }
      wx.shareFileMessage({
        filePath: file.tempFilePath,
        fileName: file.fileName,
        fail() {
          wx.showToast({ title: '转发失败', icon: 'none' })
        }
      })
    } catch (err) {
      wx.hideLoading()
      wx.showToast({ title: '准备文件失败', icon: 'none' })
    }
  },

  /* -------------------------------- 更多操作 ------------------------------- */

  openMore() {
    this.setData({ showMore: true })
  },

  closeMore() {
    this.setData({ showMore: false })
  },

  fromMoreOpenExtend() {
    const picker = time.splitPickerValue((this.data.task && this.data.task.deadlineMs) || Date.now())
    this.setData({ showMore: false, showExtend: true, extendDate: picker.date, extendTime: picker.time })
  },

  fromMoreOpenReminders() {
    const task = this.data.task || {}
    const offsets = task.reminderOffsets || []
    this.setData({
      showMore: false,
      showReminders: true,
      reminderDraft: offsets.slice(),
      reminderOptions: reminderOptionsOf(offsets),
      reminderEnabledDraft: !!task.reminderEnabled
    })
  },

  fromMoreOpenLogs() {
    this.setData({ showMore: false, showLogs: true, logsLoading: true, logs: [], logsSummary: [] })
    this.loadLogs()
  },

  fromMoreOpenAudit() {
    this.setData({ showMore: false, showAudit: true, auditLoading: true, auditItems: [] })
    this.loadAudit()
  },

  fromMoreOpenMedia() {
    this.setData({ showMore: false, showMedia: true, mediaLoading: true, mediaItems: [] })
    this.loadMedia()
  },

  async fromMoreRepair() {
    if (this.data.repairing) return
    this.setData({ showMore: false, repairing: true })
    try {
      const data = await adminTask.repairRoster(this.taskId, true)
      wx.showToast({ title: data.repaired ? '名单已修复' : '名单修复中', icon: 'none' })
      this.refreshAll(true)
    } catch (err) {
      // 错误已提示
    } finally {
      this.setData({ repairing: false })
    }
  },

  fromMoreOpenExport() {
    this.setData({ showMore: false })
    this.openExport()
  },

  fromMoreAppend() {
    this.setData({ showMore: false })
    wx.navigateTo({
      url: `/pages/admin/participants/index?mode=append&taskId=${this.taskId}`,
      events: {
        selected: async (payload) => {
          try {
            const data = await adminTask.appendParticipants(this.taskId, payload.ids || [])
            wx.showToast({ title: `已追加 ${data.added} 人`, icon: 'none' })
            this.refreshAll(true)
          } catch (err) {}
        }
      }
    })
  },

  fromMoreArchive() {
    this.setData({ showMore: false, showArchive: true, archiveReason: '' })
  },

  closeExtend() {
    this.setData({ showExtend: false })
  },

  onExtendDate(e) {
    this.setData({ extendDate: e.detail.value })
  },

  onExtendTime(e) {
    this.setData({ extendTime: e.detail.value })
  },

  async confirmExtend() {
    const ms = time.joinPickerValue(this.data.extendDate, this.data.extendTime)
    if (!ms) {
      wx.showToast({ title: '请选择截止时间', icon: 'none' })
      return
    }
    try {
      await adminTask.extendDeadline(this.taskId, ms)
      this.setData({ showExtend: false })
      wx.showToast({ title: '已延期', icon: 'success' })
      this.refreshAll(true)
    } catch (err) {}
  },

  closeReminders() {
    this.setData({ showReminders: false })
  },

  toggleDraftOffset(e) {
    const value = Number(e.currentTarget.dataset.value)
    const list = this.data.reminderDraft.slice()
    const index = list.indexOf(value)
    if (index >= 0) list.splice(index, 1)
    else {
      if (list.length >= LIMITS.maxReminders) {
        wx.showToast({ title: '最多 3 个提醒', icon: 'none' })
        return
      }
      list.push(value)
    }
    this.setData({ reminderDraft: list, reminderOptions: reminderOptionsOf(list) })
  },

  onDraftEnabled(e) {
    this.setData({ reminderEnabledDraft: e.detail.value })
  },

  async saveReminders() {
    try {
      await adminTask.updateReminders(this.taskId, this.data.reminderDraft, this.data.reminderEnabledDraft)
      this.setData({ showReminders: false })
      wx.showToast({ title: '已保存', icon: 'success' })
      this.refreshAll(true)
    } catch (err) {}
  },

  async loadLogs() {
    try {
      const data = await adminTask.listReminderLogs(this.taskId)
      this.setData({
        logsLoading: false,
        logs: data.items || [],
        logsSummary: data.summary || []
      })
    } catch (err) {
      this.setData({ logsLoading: false })
    }
  },

  closeLogs() {
    this.setData({ showLogs: false })
  },

  async loadAudit() {
    try {
      const data = await adminTask.listAudit({ targetType: 'task', targetId: this.taskId, pageSize: 50 })
      this.setData({ auditLoading: false, auditItems: data.items || [] })
    } catch (err) {
      this.setData({ auditLoading: false })
    }
  },

  closeAudit() {
    this.setData({ showAudit: false })
  },

  async loadMedia() {
    try {
      const data = await adminTask.listMediaPending(this.taskId)
      this.setData({ mediaLoading: false, mediaItems: data.items || [] })
    } catch (err) {
      this.setData({ mediaLoading: false })
    }
  },

  closeMedia() {
    if (this.data.mediaBusy) return
    this.setData({ showMedia: false })
  },

  async reviewMediaItem(e) {
    if (this.data.mediaBusy) return
    const { id, result } = e.currentTarget.dataset
    this.setData({ mediaBusy: true })
    try {
      await adminTask.reviewMedia(id, result)
      wx.showToast({ title: result === 'rejected' ? '已下架' : '已通过', icon: 'success' })
      await this.loadMedia()
      this.loadList(true)
      this.loadStats(true)
    } catch (err) {
      // 错误已提示
    } finally {
      this.setData({ mediaBusy: false })
    }
  },

  /** P1-6：复核页查看原图（显式 media_review 通道，管理员可见并写审计） */
  async previewMedia(e) {
    const id = e.currentTarget.dataset.id
    const item = this.data.mediaItems.find((row) => row.id === id)
    if (!item) return
    try {
      const data = await fileService.getFileUrl(id, 'media_review')
      const ext = data.ext || String(item.fileName || '').split('.').pop()
      fileUtil.openUrl(data.url, ext)
    } catch (err) {
      wx.showToast({ title: '图片暂不可查看', icon: 'none' })
    }
  },

  closeArchive() {
    this.setData({ showArchive: false })
  },

  onArchiveReason(e) {
    this.setData({ archiveReason: e.detail.value })
  },

  async confirmArchive() {
    try {
      await adminTask.archive(this.taskId, this.data.archiveReason)
      this.setData({ showArchive: false })
      wx.showToast({ title: '任务已作废', icon: 'success' })
      setTimeout(() => wx.navigateBack(), 500)
    } catch (err) {}
  }
})

/** 单独包装避免在 Page 内部重复 require */
function adminTaskCreateExport(taskId, format) {
  return require('../../../services/exporter').create(taskId, format)
}
