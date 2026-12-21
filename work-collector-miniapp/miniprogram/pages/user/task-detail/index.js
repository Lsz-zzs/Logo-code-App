'use strict'

const app = getApp()
const userTask = require('../../../services/userTask')
const fileService = require('../../../services/file')
const submitService = require('../../../services/submit')
const msgService = require('../../../services/msg')
const session = require('../../../store/session')
const config = require('../../../utils/config')
const fileUtil = require('../../../utils/file')
const time = require('../../../utils/time')
const statusUtil = require('../../../utils/status')
const { FILE_TYPES } = require('../../../utils/constants')

function buildRules(task, files, canOperate, user) {
  const rules = task.rules || []
  const counts = {}
  files.forEach((file) => {
    counts[file.ruleKey] = (counts[file.ruleKey] || 0) + 1
  })
  return rules.map((rule) => {
    const ruleFiles = files.filter((file) => file.ruleKey === rule.key)
    const def = FILE_TYPES[rule.fileType] || {}
    return Object.assign({}, rule, {
      files: ruleFiles,
      activeCount: ruleFiles.length,
      canUpload: canOperate && ruleFiles.length < rule.maxCount,
      acceptText: `支持 ${(rule.acceptExt || def.acceptExt || []).join(' / ')}，单个 ≤ ${rule.maxSizeMB}MB，最多 ${rule.maxCount} 个`,
      namingHint:
        rule.naming && rule.naming.mode !== 'none'
          ? `命名示例：${fileUtil.buildNamingExample(rule.naming, user, (rule.acceptExt || [])[0])}`
          : ''
    })
  })
}

Page({
  data: {
    taskId: '',
    loading: true,
    error: false,
    errorTip: '',
    task: null,
    submission: null,
    rules: [],
    banner: null,
    canOperate: false,
    lockReason: '',
    totalFiles: 0,
    requiredDone: 0,
    requiredTotal: 0,
    percent: 0,
    missingMessage: '',
    uploading: {},
    submitting: false,
    showSubmitConfirm: false,
    showSuccess: false,
    successInfo: null,
    showDeleteConfirm: false,
    pendingDelete: null,
    serverOffset: 0,
    timeSkewed: false
  },

  onLoad(options) {
    const taskId = options.taskId || ''
    this.taskId = taskId
    this.roundUploads = {}
    // AC-H-09：订阅消息/分享深链进入但未登录时，先登录并保留回跳目标
    if (!session.get() && taskId) {
      const target = `/pages/user/task-detail/index?taskId=${encodeURIComponent(taskId)}`
      wx.redirectTo({ url: `/pages/login/index?redirect=${encodeURIComponent(target)}` })
      return
    }
    if (!app.guardPrivacy()) return
    const offset = (app.globalData && app.globalData.serverTimeOffset) || 0
    this.setData({ taskId, serverOffset: offset, timeSkewed: time.isTimeSkewed(offset) })
    this.load(false)
  },

  async load(silent) {
    if (!silent) this.setData({ loading: true, error: false })
    try {
      const data = await userTask.taskDetail(this.data.taskId)
      const task = data.task
      const submission = data.mySubmission
      const user = session.user() || {}
      const rules = buildRules(task, data.files || [], data.canOperate, user)
      const counts = (submission && submission.ruleCounts) || {}
      const required = rules.filter((rule) => rule.required)
      const requiredDone = required.filter((rule) => (counts[rule.key] || 0) >= rule.minCount).length
      const missing = required
        .filter((rule) => (counts[rule.key] || 0) < rule.minCount)
        .map((rule) => ({ label: rule.label, need: rule.minCount, have: counts[rule.key] || 0 }))
      const missingMessage =
        missing.length === 0
          ? ''
          : missing.length === 1
            ? `「${missing[0].label}」还需 ${missing[0].need - missing[0].have} 个文件`
            : `以下必填项未完成：${missing.map((item) => item.label).join('、')}`

      this.setData({
        loading: false,
        error: false,
        task,
        submission,
        rules,
        banner: statusUtil.bannerOf(task, submission),
        canOperate: !!data.canOperate,
        lockReason: data.lockReason || '',
        totalFiles: (data.files || []).length,
        requiredDone,
        requiredTotal: required.length,
        percent: required.length ? Math.floor((requiredDone / required.length) * 100) : 100,
        missingMessage
      })
    } catch (err) {
      this.setData({
        loading: false,
        error: true,
        errorTip: err.code === 'E_FORBIDDEN' ? err.message : '任务加载失败，请稍后重试'
      })
    }
  },

  onRetry() {
    this.load(false)
  },

  onPullDownRefresh() {
    this.load(true).then(() => wx.stopPullDownRefresh())
  },

  chooseFile(e) {
    const ruleKey = e.currentTarget.dataset.key
    const rule = this.data.rules.find((item) => item.key === ruleKey)
    if (!rule || !rule.canUpload) return
    const remain = Math.min(rule.maxCount - rule.files.length, 9)
    if (remain <= 0) {
      wx.showToast({ title: `该分组最多 ${rule.maxCount} 个文件`, icon: 'none' })
      return
    }
    wx.chooseMessageFile({
      count: remain,
      type: 'file',
      extension: rule.acceptExt,
      success: (res) => {
        this.handlePicked(rule, res.tempFiles || [])
      },
      fail: () => {}
    })
  },

  async handlePicked(rule, tempFiles) {
    const user = session.user() || {}
    for (const picked of tempFiles) {
      const file = {
        name: picked.name,
        path: picked.path,
        size: picked.size
      }
      const activeCount = rule.files.length + (this.roundUploads[rule.key] || 0)
      const totalCount = this.data.totalFiles + this.countUploading()
      const check = fileUtil.validateClientFile({ file, rule, user, activeCount, totalCount })
      if (!check.ok) {
        if (check.code === 'E_PROFILE_REQUIRED') this.promptProfile()
        else wx.showToast({ title: check.message.slice(0, 40), icon: 'none', duration: 2500 })
        continue
      }
      await this.uploadOne(rule, file)
    }
    this.roundUploads = {}
    this.load(true)
  },

  countUploading() {
    return Object.keys(this.data.uploading).length
  },

  async uploadOne(rule, file) {
    const key = `uploading.${rule.key}`
    const ruleIndex = this.data.rules.findIndex((item) => item.key === rule.key)
    const rulePath = `rules[${ruleIndex}].uploading`
    const patch = { [key]: { percent: 0, name: file.name } }
    if (ruleIndex >= 0) patch[rulePath] = { percent: 0, name: file.name }
    this.setData(patch)
    try {
      await fileService.upload({
        taskId: this.data.taskId,
        ruleKey: rule.key,
        file,
        onProgress: (percent) => {
          const progressPatch = { [key]: { percent, name: file.name } }
          if (ruleIndex >= 0) progressPatch[rulePath] = { percent, name: file.name }
          this.setData(progressPatch)
        }
      })
      this.roundUploads[rule.key] = (this.roundUploads[rule.key] || 0) + 1
      wx.showToast({ title: '已上传', icon: 'success', duration: 800 })
    } catch (err) {
      if (err.code === 'E_PROFILE_REQUIRED') this.promptProfile()
      else wx.showToast({ title: (err.message || '上传失败').slice(0, 40), icon: 'none', duration: 2500 })
    } finally {
      const uploading = Object.assign({}, this.data.uploading)
      delete uploading[rule.key]
      const clearPatch = { uploading }
      if (ruleIndex >= 0) clearPatch[rulePath] = null
      this.setData(clearPatch)
    }
  },

  promptProfile() {
    wx.showModal({
      title: '资料不完整',
      confirmText: '去完善',
      success: (res) => {
        if (res.confirm) wx.navigateTo({ url: '/pages/profile/index?mode=edit' })
      }
    })
  },

  async previewFile(e) {
    const { id, rule } = e.currentTarget.dataset
    const ruleItem = this.data.rules.find((item) => item.key === rule)
    const file = ruleItem && ruleItem.files.find((item) => item.id === id)
    if (!file) return
    await fileUtil.openFile(file, async (target) => {
      const data = await fileService.getFileUrl(target.id, 'preview')
      return data.url
    })
  },

  askDelete(e) {
    const { id, rule } = e.currentTarget.dataset
    this.setData({ showDeleteConfirm: true, pendingDelete: { id, rule } })
  },

  async confirmDelete() {
    const pending = this.data.pendingDelete
    this.setData({ showDeleteConfirm: false, pendingDelete: null })
    if (!pending) return
    try {
      await fileService.deleteFile(pending.id)
      wx.showToast({ title: '已删除', icon: 'success' })
      this.load(true)
    } catch (err) {
      // 错误已由云函数返回并提示
    }
  },

  onSubmit() {
    if (!this.data.canOperate) return
    if (this.data.missingMessage) {
      wx.showToast({ title: this.data.missingMessage.slice(0, 40), icon: 'none', duration: 2500 })
      return
    }
    // AC-E-05：没有必填分组时允许 0 文件提交；有待办必填时才提示先上传
    if (this.data.requiredTotal > 0 && this.data.totalFiles === 0) {
      wx.showToast({ title: '请先上传材料', icon: 'none' })
      return
    }
    this.setData({ showSubmitConfirm: true })
  },

  async confirmSubmit() {
    if (this.data.submitting) return
    this.setData({ submitting: true })
    try {
      const version = this.data.submission ? this.data.submission.version : 0
      const data = await submitService.submit(this.data.taskId, version)
      this.setData({
        showSubmitConfirm: false,
        showSuccess: true,
        successInfo: {
          version: data.submission.version,
          submittedAt: data.submission.submittedAt
        }
      })
      app.refreshUnread()
      this.load(true)
    } catch (err) {
      this.setData({ showSubmitConfirm: false })
      if (err.code === 'E_CONFLICT') this.load(true)
    } finally {
      this.setData({ submitting: false })
    }
  },

  closeSuccess() {
    this.setData({ showSuccess: false })
  },

  closeSubmitConfirm() {
    if (this.data.submitting) return
    this.setData({ showSubmitConfirm: false })
  },

  closeDeleteConfirm() {
    this.setData({ showDeleteConfirm: false, pendingDelete: null })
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

  onShareAppMessage() {
    const task = this.data.task
    return {
      title: task ? `${task.title} · 收集管家` : '收集管家',
      path: `/pages/user/task-detail/index?taskId=${this.data.taskId}`
    }
  }
})
