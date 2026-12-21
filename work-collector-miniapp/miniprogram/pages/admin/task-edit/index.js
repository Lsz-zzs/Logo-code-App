'use strict'

const adminTask = require('../../../services/adminTask')
const session = require('../../../store/session')
const fileUtil = require('../../../utils/file')
const time = require('../../../utils/time')
const validators = require('../../../utils/validators')
const { FILE_TYPES, FILE_TYPE_KEYS, LIMITS, REMINDER_PRESETS } = require('../../../utils/constants')

const TYPE_OPTIONS = FILE_TYPE_KEYS.map((key) => ({ key, label: FILE_TYPES[key].label }))
const SIZE_OPTIONS = Array.from({ length: LIMITS.maxFileSizeMB }, (_, i) => `${i + 1}MB`)
const PLACEHOLDERS = ['{姓名}', '{学号}', '{部门}', '{日期}']

function newRule(index) {
  return {
    key: `r${Date.now()}_${index}`,
    label: '',
    fileType: 'image',
    required: true,
    minCount: 1,
    maxCount: 3,
    maxSizeMB: 10,
    naming: { mode: 'none', template: '', regex: '', example: '', position: 'prefix' }
  }
}

function enrichRule(rule, user) {
  const def = FILE_TYPES[rule.fileType] || {}
  const acceptExt = rule.acceptExt && rule.acceptExt.length ? rule.acceptExt : def.acceptExt || []
  const naming = Object.assign({ mode: 'none', template: '', regex: '', example: '', position: 'prefix' }, rule.naming || {})
  return Object.assign({}, rule, {
    naming,
    namingMode: naming.mode,
    fileTypeIndex: Math.max(FILE_TYPE_KEYS.indexOf(rule.fileType), 0),
    fileTypeLabel: def.label || '请选择',
    acceptText: acceptExt.join(' / '),
    sizeIndex: Math.max(Number(rule.maxSizeMB || 10) - 1, 0),
    namingExample: fileUtil.buildNamingExample(naming, user, acceptExt[0])
  })
}

/** WXML 不支持方法调用，阈值选中状态在 JS 侧预计算 */
function reminderOptionsOf(offsets) {
  const list = Array.isArray(offsets) ? offsets : []
  return REMINDER_PRESETS.map((preset) => ({
    label: preset.label,
    value: preset.value,
    selected: list.indexOf(preset.value) >= 0
  }))
}

function blankForm() {
  const deadline = time.splitPickerValue(Date.now() + 24 * 3600 * 1000)
  return {
    title: '',
    description: '',
    deadlineDate: deadline.date,
    deadlineTime: deadline.time,
    rules: [enrichRule(newRule(0), session.user() || {})],
    scopeType: 'all',
    participantIds: [],
    participantBriefs: [],
    reminderOffsets: [1440, 60],
    reminderEnabled: true
  }
}

Page({
  data: {
    mode: 'create',
    taskId: '',
    loading: false,
    saving: false,
    publishing: false,
    task: null,
    form: blankForm(),
    errors: [],
    showErrors: false,
    typeOptions: TYPE_OPTIONS,
    sizeOptions: SIZE_OPTIONS,
    placeholders: PLACEHOLDERS,
    reminderPresets: REMINDER_PRESETS,
    reminderOptions: reminderOptionsOf([1440, 60]),
    maxFilesPerTask: LIMITS.maxFilesPerTask,
    showPublish: false,
    showExtend: false,
    extendDate: '',
    extendTime: '',
    showReminders: false,
    reminderDraft: [],
    reminderDraftOptions: [],
    reminderEnabledDraft: true,
    customOffset: '',
    showArchive: false,
    archiveReason: '',
    showAppend: false
  },

  onLoad(options) {
    // AC-A-04：管理子页角色守卫
    if (!getApp().guardRole('admin')) return
    const mode = options.mode === 'edit' ? 'edit' : options.mode === 'settings' ? 'settings' : 'create'
    const taskId = options.taskId || ''
    this.setData({ mode, taskId })
    wx.setNavigationBarTitle({ title: mode === 'create' ? '新建任务' : mode === 'edit' ? '编辑任务' : '任务设置' })
    if (taskId) this.load()
  },

  async load() {
    this.setData({ loading: true })
    try {
      const data = await adminTask.getTask(this.data.taskId)
      const task = data.task
      const picker = time.splitPickerValue(task.deadlineMs)
      const user = session.user() || {}
      const form = {
        title: task.title,
        description: task.description,
        deadlineDate: picker.date,
        deadlineTime: picker.time,
        rules: (task.rules || []).map((rule) => enrichRule(rule, user)),
        scopeType: task.scopeType,
        participantIds: task.participantIds || [],
        participantBriefs: [],
        reminderOffsets: (task.reminderOffsets || []).slice(),
        reminderEnabled: !!task.reminderEnabled
      }
      this.setData({
        task: Object.assign({}, task, {
          rules: (task.rules || []).map((rule) =>
            Object.assign({}, rule, { acceptExtText: (rule.acceptExt || []).join(' / ') })
          )
        }),
        form,
        reminderOptions: reminderOptionsOf(form.reminderOffsets),
        loading: false
      })
    } catch (err) {
      this.setData({ loading: false })
    }
  },

  /* ------------------------------- 基本信息 ------------------------------- */

  onInput(e) {
    const field = e.currentTarget.dataset.field
    const patch = {}
    patch[`form.${field}`] = e.detail.value
    this.setData(patch)
  },

  onDateChange(e) {
    this.setData({ 'form.deadlineDate': e.detail.value })
  },

  onTimeChange(e) {
    this.setData({ 'form.deadlineTime': e.detail.value })
  },

  onScopeChange(e) {
    this.setData({ 'form.scopeType': e.currentTarget.dataset.value })
  },

  /* ------------------------------ 附件要求 ------------------------------- */

  addRule() {
    if (this.data.form.rules.length >= 20) {
      wx.showToast({ title: '最多 20 组附件要求', icon: 'none' })
      return
    }
    const rules = this.data.form.rules.concat([enrichRule(newRule(this.data.form.rules.length), session.user() || {})])
    this.setData({ 'form.rules': rules })
  },

  removeRule(e) {
    const index = Number(e.currentTarget.dataset.index)
    const rules = this.data.form.rules.slice()
    rules.splice(index, 1)
    this.setData({ 'form.rules': rules })
  },

  onRuleInput(e) {
    const index = Number(e.currentTarget.dataset.index)
    const field = e.currentTarget.dataset.field
    const patch = {}
    patch[`form.rules[${index}].${field}`] = e.detail.value
    this.setData(patch)
  },

  onRuleTypeChange(e) {
    const index = Number(e.currentTarget.dataset.index)
    const option = TYPE_OPTIONS[Number(e.detail.value)]
    const def = FILE_TYPES[option.key]
    const patch = {}
    patch[`form.rules[${index}].fileType`] = option.key
    patch[`form.rules[${index}].fileTypeIndex`] = Number(e.detail.value)
    patch[`form.rules[${index}].fileTypeLabel`] = def.label
    patch[`form.rules[${index}].acceptText`] = def.acceptExt.join(' / ')
    patch[`form.rules[${index}].maxCount`] = def.defaultMaxCount
    patch[`form.rules[${index}].maxSizeMB`] = def.defaultMaxSizeMB
    patch[`form.rules[${index}].sizeIndex`] = def.defaultMaxSizeMB - 1
    this.setData(patch)
  },

  onRuleRequired(e) {
    const index = Number(e.currentTarget.dataset.index)
    const patch = {}
    patch[`form.rules[${index}].required`] = e.detail.value
    this.setData(patch)
  },

  onRuleStep(e) {
    const index = Number(e.currentTarget.dataset.index)
    const field = e.currentTarget.dataset.field
    const delta = Number(e.currentTarget.dataset.delta)
    const rule = this.data.form.rules[index]
    let value = Number(rule[field]) + delta
    if (field === 'minCount') value = Math.max(0, Math.min(value, rule.maxCount, LIMITS.maxRuleCount))
    if (field === 'maxCount') value = Math.max(1, Math.min(value, LIMITS.maxRuleMaxCount))
    const patch = {}
    patch[`form.rules[${index}].${field}`] = value
    if (field === 'maxCount' && rule.minCount > value) patch[`form.rules[${index}].minCount`] = value
    this.setData(patch)
  },

  onRuleSizeChange(e) {
    const index = Number(e.currentTarget.dataset.index)
    const size = Number(e.detail.value) + 1
    const patch = {}
    patch[`form.rules[${index}].maxSizeMB`] = size
    patch[`form.rules[${index}].sizeIndex`] = size - 1
    this.setData(patch)
  },

  onNamingMode(e) {
    const index = Number(e.currentTarget.dataset.index)
    const mode = e.currentTarget.dataset.mode
    const patch = {}
    patch[`form.rules[${index}].naming.mode`] = mode
    patch[`form.rules[${index}].namingMode`] = mode
    this.setData(patch, () => this.refreshExample(index))
  },

  onNamingPosition(e) {
    const index = Number(e.currentTarget.dataset.index)
    const patch = {}
    patch[`form.rules[${index}].naming.position`] = e.currentTarget.dataset.value
    this.setData(patch, () => this.refreshExample(index))
  },

  onNamingInput(e) {
    const index = Number(e.currentTarget.dataset.index)
    const field = e.currentTarget.dataset.field
    const patch = {}
    patch[`form.rules[${index}].naming.${field}`] = e.detail.value
    this.setData(patch, () => this.refreshExample(index))
  },

  appendPlaceholder(e) {
    const index = Number(e.currentTarget.dataset.index)
    const text = e.currentTarget.dataset.text
    const rule = this.data.form.rules[index]
    const template = `${rule.naming.template || ''}${text}`
    const patch = {}
    patch[`form.rules[${index}].naming.template`] = template
    this.setData(patch, () => this.refreshExample(index))
  },

  refreshExample(index) {
    const rule = this.data.form.rules[index]
    if (!rule) return
    const ext = (FILE_TYPES[rule.fileType] || {}).acceptExt
    const patch = {}
    patch[`form.rules[${index}].namingExample`] = fileUtil.buildNamingExample(rule.naming, session.user() || {}, ext && ext[0])
    this.setData(patch)
  },

  /* ------------------------------- 参与人 -------------------------------- */

  selectParticipants() {
    wx.navigateTo({
      url: '/pages/admin/participants/index?mode=select',
      events: {
        selected: (payload) => {
          this.setData({
            'form.participantIds': payload.ids || [],
            'form.participantBriefs': payload.briefs || []
          })
        }
      }
    })
  },

  removeParticipant(e) {
    const userId = e.currentTarget.dataset.id
    const ids = this.data.form.participantIds.filter((id) => id !== userId)
    const briefs = this.data.form.participantBriefs.filter((item) => item.userId !== userId)
    this.setData({ 'form.participantIds': ids, 'form.participantBriefs': briefs })
  },

  /* ------------------------------- 提醒设置 ------------------------------- */

  onReminderToggle(e) {
    this.setData({ 'form.reminderEnabled': e.detail.value })
  },

  toggleReminderOffset(e) {
    const value = Number(e.currentTarget.dataset.value)
    const offsets = this.data.form.reminderOffsets.slice()
    const index = offsets.indexOf(value)
    if (index >= 0) offsets.splice(index, 1)
    else {
      if (offsets.length >= LIMITS.maxReminders) {
        wx.showToast({ title: '最多 3 个提醒', icon: 'none' })
        return
      }
      offsets.push(value)
    }
    this.setData({ 'form.reminderOffsets': offsets, reminderOptions: reminderOptionsOf(offsets) })
  },

  onCustomOffset(e) {
    this.setData({ customOffset: e.detail.value })
  },

  addCustomOffset() {
    const value = Number(this.data.customOffset)
    if (!Number.isInteger(value) || value < LIMITS.minReminderMinutes) {
      wx.showToast({ title: '请输入不小于 10 的整数分钟', icon: 'none' })
      return
    }
    const offsets = this.data.form.reminderOffsets.slice()
    if (offsets.indexOf(value) >= 0) return
    if (offsets.length >= LIMITS.maxReminders) {
      wx.showToast({ title: '最多 3 个提醒', icon: 'none' })
      return
    }
    offsets.push(value)
    this.setData({ 'form.reminderOffsets': offsets, reminderOptions: reminderOptionsOf(offsets), customOffset: '' })
  },

  /* ------------------------------- 保存发布 ------------------------------- */

  collectPayload() {
    const form = this.data.form
    return {
      title: form.title,
      description: form.description,
      deadlineMs: time.joinPickerValue(form.deadlineDate, form.deadlineTime),
      rules: form.rules.map((rule, index) => ({
        key: rule.key || `r${index + 1}`,
        label: rule.label,
        fileType: rule.fileType,
        required: !!rule.required,
        minCount: Number(rule.minCount),
        maxCount: Number(rule.maxCount),
        maxSizeMB: Number(rule.maxSizeMB),
        naming: rule.naming
      })),
      scopeType: form.scopeType,
      participantIds: form.scopeType === 'assigned' ? form.participantIds : [],
      reminderOffsets: form.reminderOffsets,
      reminderEnabled: form.reminderEnabled
    }
  },

  validate() {
    const check = validators.validateTaskForm(this.collectPayload(), Date.now())
    this.setData({ errors: check.errors, showErrors: !check.ok })
    if (!check.ok) {
      wx.pageScrollTo({ scrollTop: 0, duration: 200 })
      wx.showToast({ title: check.errors[0].message.slice(0, 40), icon: 'none', duration: 2500 })
    }
    return check.ok
  },

  onSaveDraft() {
    this.saveDraft(false)
  },

  async saveDraft(silent) {    if (this.data.saving) return this.data.taskId
    this.setData({ saving: true })
    try {
      const payload = this.collectPayload()
      if (this.data.taskId) {
        await adminTask.updateDraft(this.data.taskId, payload)
      } else {
        const data = await adminTask.createDraft(payload)
        this.setData({ taskId: data.taskId, mode: 'edit' })
        wx.setNavigationBarTitle({ title: '编辑任务' })
      }
      if (!silent) wx.showToast({ title: '草稿已保存', icon: 'success' })
      return this.data.taskId
    } catch (err) {
      return ''
    } finally {
      this.setData({ saving: false })
    }
  },

  async onPublish() {
    if (!this.validate()) return
    const saved = await this.saveDraft(true)
    if (!saved) return
    this.setData({ showPublish: true })
  },

  closePublish() {
    if (this.data.publishing) return
    this.setData({ showPublish: false })
  },

  async confirmPublish() {
    if (this.data.publishing) return
    this.setData({ publishing: true })
    try {
      const data = await adminTask.publish(this.data.taskId)
      wx.showToast({ title: data.rosterState === 'ready' ? '已发布' : '发布成功，名单生成中', icon: 'none' })
      setTimeout(() => {
        wx.redirectTo({ url: `/pages/admin/task-stats/index?taskId=${this.data.taskId}` })
      }, 600)
    } catch (err) {
      this.setData({ showPublish: false })
    } finally {
      this.setData({ publishing: false })
    }
  },

  /* ------------------------------- 设置模式 ------------------------------- */

  openExtend() {
    const picker = time.splitPickerValue(this.data.task.deadlineMs)
    this.setData({ showExtend: true, extendDate: picker.date, extendTime: picker.time })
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
    const deadlineMs = time.joinPickerValue(this.data.extendDate, this.data.extendTime)
    if (!deadlineMs) {
      wx.showToast({ title: '请选择截止时间', icon: 'none' })
      return
    }
    try {
      await adminTask.extendDeadline(this.data.taskId, deadlineMs)
      this.setData({ showExtend: false })
      wx.showToast({ title: '已延期', icon: 'success' })
      this.load()
    } catch (err) {}
  },

  openReminders() {
    const offsets = this.data.task.reminderOffsets || []
    this.setData({
      showReminders: true,
      reminderDraft: offsets.slice(),
      reminderDraftOptions: reminderOptionsOf(offsets),
      reminderEnabledDraft: !!this.data.task.reminderEnabled
    })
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
    this.setData({ reminderDraft: list, reminderDraftOptions: reminderOptionsOf(list) })
  },

  onDraftEnabled(e) {
    this.setData({ reminderEnabledDraft: e.detail.value })
  },

  async saveReminders() {
    try {
      await adminTask.updateReminders(this.data.taskId, this.data.reminderDraft, this.data.reminderEnabledDraft)
      this.setData({ showReminders: false })
      wx.showToast({ title: '已保存', icon: 'success' })
      this.load()
    } catch (err) {}
  },

  openAppend() {
    wx.navigateTo({
      url: `/pages/admin/participants/index?mode=append&taskId=${this.data.taskId}`,
      events: {
        selected: async (payload) => {
          try {
            const data = await adminTask.appendParticipants(this.data.taskId, payload.ids || [])
            wx.showToast({ title: `已追加 ${data.added} 人`, icon: 'none' })
            this.load()
          } catch (err) {}
        }
      }
    })
  },

  openArchive() {
    this.setData({ showArchive: true, archiveReason: '' })
  },

  closeArchive() {
    this.setData({ showArchive: false })
  },

  onArchiveReason(e) {
    this.setData({ archiveReason: e.detail.value })
  },

  async confirmArchive() {
    try {
      await adminTask.archive(this.data.taskId, this.data.archiveReason)
      this.setData({ showArchive: false })
      wx.showToast({ title: '任务已作废', icon: 'success' })
      setTimeout(() => wx.navigateBack(), 500)
    } catch (err) {}
  },

  goStats() {
    wx.redirectTo({ url: `/pages/admin/task-stats/index?taskId=${this.data.taskId}` })
  }
})
