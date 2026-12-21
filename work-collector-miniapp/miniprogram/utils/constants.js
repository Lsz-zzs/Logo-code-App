'use strict'

/**
 * 小程序端常量：与 cloudfunctions/common/lib/constants.js 同源（双端同源，修改时两边同步）。
 * tests/constants.test.js 会校验关键值一致。
 */

const FILE_TYPES = {
  image: { key: 'image', label: '图片', acceptExt: ['jpg', 'jpeg', 'png', 'webp'], defaultMaxCount: 9, defaultMaxSizeMB: 10, openMode: 'previewImage' },
  pdf: { key: 'pdf', label: 'PDF', acceptExt: ['pdf'], defaultMaxCount: 5, defaultMaxSizeMB: 10, openMode: 'openDocument' },
  word: { key: 'word', label: 'Word', acceptExt: ['doc', 'docx'], defaultMaxCount: 5, defaultMaxSizeMB: 10, openMode: 'openDocument' },
  excel: { key: 'excel', label: 'Excel', acceptExt: ['xls', 'xlsx'], defaultMaxCount: 5, defaultMaxSizeMB: 10, openMode: 'openDocument' }
}

const FILE_TYPE_KEYS = ['image', 'pdf', 'word', 'excel']

const LIMITS = {
  titleMaxLength: 40,
  descriptionMaxLength: 1000,
  ruleLabelMaxLength: 20,
  nameMaxLength: 20,
  deptMaxLength: 40,
  studentNoMaxLength: 20,
  maxFilesPerTask: 30,
  maxParticipants: 2000,
  maxExportRows: 2000,
  maxReminders: 3,
  minReminderMinutes: 10,
  maxReminderMinutes: 10080,
  minFileSizeMB: 1,
  maxFileSizeMB: 20,
  minRuleCount: 0,
  maxRuleCount: 20,
  maxRuleMaxCount: 20,
  urgeMaxUsers: 200,
  defaultRevisionHours: 24
}

const SUBMISSION_STATUS_LABELS = {
  pending: '待提交',
  need_revision: '待修改',
  submitted: '已提交',
  submitted_locked: '已提交（已截止）',
  overdue: '已截止（未交）',
  revision_expired: '已截止（待修改超期）'
}

const TASK_STATUS_LABELS = {
  draft: '草稿',
  published: '进行中',
  closed: '已截止',
  archived: '已作废'
}

const USER_TABS = [
  { key: 'pending', label: '待提交', statuses: ['pending'] },
  { key: 'need_revision', label: '待修改', statuses: ['need_revision'] },
  { key: 'submitted', label: '已提交', statuses: ['submitted'] },
  { key: 'closed', label: '已截止', statuses: ['submitted_locked', 'overdue', 'revision_expired'] }
]

const ADMIN_TASK_FILTERS = [
  { key: 'published', label: '进行中' },
  { key: 'closed', label: '已截止' },
  { key: 'draft', label: '草稿' },
  { key: 'archived', label: '已作废' }
]

const STATS_TABS = [
  { key: 'pending', label: '未交' },
  { key: 'revision', label: '待修改' },
  { key: 'submitted', label: '已交' },
  { key: 'all', label: '全部' }
]

const MESSAGE_FILTERS = [
  { key: 'all', label: '全部', types: [] },
  { key: 'reminder', label: '提醒', types: ['reminder'] },
  { key: 'urge', label: '催办', types: ['urge'] },
  { key: 'revision', label: '退回', types: ['revision'] },
  { key: 'task', label: '任务', types: ['task_published', 'task_changed', 'task_closed'] }
]

const REMINDER_PRESETS = [
  { label: '3 天', value: 4320 },
  { label: '24 小时', value: 1440 },
  { label: '1 小时', value: 60 },
  { label: '30 分钟', value: 30 }
]

module.exports = {
  FILE_TYPES,
  FILE_TYPE_KEYS,
  LIMITS,
  SUBMISSION_STATUS_LABELS,
  TASK_STATUS_LABELS,
  USER_TABS,
  ADMIN_TASK_FILTERS,
  STATS_TABS,
  MESSAGE_FILTERS,
  REMINDER_PRESETS
}
