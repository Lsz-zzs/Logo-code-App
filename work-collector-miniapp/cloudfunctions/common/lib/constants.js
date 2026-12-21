'use strict'

/**
 * 全局常量：双端同源的唯一事实来源之一（小程序端 miniprogram/utils/constants.js 为同步副本，
 * 修改时必须两边一起改，tests/constants.test.js 会校验关键数值）。
 */

const COLLECTIONS = {
  USERS: 'users',
  TASKS: 'tasks',
  SUBMISSIONS: 'submissions',
  SUBMISSION_FILES: 'submission_files',
  REMINDERS: 'reminders',
  REMINDER_LOGS: 'reminder_logs',
  MESSAGES: 'messages',
  EXPORTS: 'exports',
  AUDIT_LOGS: 'audit_logs',
  CONFIG: 'config'
}

/** 附件类型定义（fileType -> acceptExt 的唯一实现点） */
const FILE_TYPES = {
  image: {
    key: 'image',
    label: '图片',
    acceptExt: ['jpg', 'jpeg', 'png', 'webp'],
    defaultMinCount: 1,
    defaultMaxCount: 9,
    defaultMaxSizeMB: 10,
    openMode: 'previewImage'
  },
  pdf: {
    key: 'pdf',
    label: 'PDF',
    acceptExt: ['pdf'],
    defaultMinCount: 1,
    defaultMaxCount: 5,
    defaultMaxSizeMB: 10,
    openMode: 'openDocument'
  },
  word: {
    key: 'word',
    label: 'Word',
    acceptExt: ['doc', 'docx'],
    defaultMinCount: 1,
    defaultMaxCount: 5,
    defaultMaxSizeMB: 10,
    openMode: 'openDocument'
  },
  excel: {
    key: 'excel',
    label: 'Excel',
    acceptExt: ['xls', 'xlsx'],
    defaultMinCount: 1,
    defaultMaxCount: 5,
    defaultMaxSizeMB: 10,
    openMode: 'openDocument'
  }
}

const FILE_TYPE_KEYS = ['image', 'pdf', 'word', 'excel']

const LIMITS = {
  titleMaxLength: 40,
  descriptionMaxLength: 1000,
  ruleLabelMaxLength: 20,
  nameMaxLength: 20,
  deptMaxLength: 40,
  studentNoMaxLength: 20,
  phoneMaxLength: 20,
  fileNameMaxLength: 100,
  reviewNoteMaxLength: 200,
  messageTitleMaxLength: 30,
  messageContentMaxLength: 200,
  templateMaxLength: 100,
  regexMaxLength: 200,

  maxFilesPerTask: 30,
  maxParticipants: 2000,
  maxExportRows: 2000,
  maxReminders: 3,
  minReminderMinutes: 10,
  maxReminderMinutes: 10080,

  minFileSizeMB: 1,
  maxFileSizeMB: 20,
  minRuleMinCount: 0,
  maxRuleMinCount: 20,
  minRuleMaxCount: 1,
  maxRuleMaxCount: 20,

  urgeMaxUsers: 200,
  urgeIntervalMs: 10 * 60 * 1000,
  uploadTicketTtlMs: 2 * 60 * 60 * 1000,
  /** 云存储临时链接有效期（微信侧 2 小时），接口返回的 expireAt 必须与之一致（P2-17） */
  tempUrlTtlMs: 2 * 60 * 60 * 1000,
  exportExpireMs: 7 * 24 * 60 * 60 * 1000,
  exportDedupeMs: 60 * 1000,
  /** 导出 processing 超过该时长视为僵死，读取/维护时置失败（P1-11） */
  exportStaleMs: 10 * 60 * 1000,
  /** 图片异步内容安全检测超过该时长无结果则降级为 unknown，转人工复核（P1-6） */
  mediaCheckDowngradeMs: 24 * 60 * 60 * 1000,
  /** 同步图片检测 imgSecCheck 的官方上限（1MB），超过则走异步检测 */
  imgSecCheckMaxBytes: 1024 * 1024,
  publishMinLeadMs: 10 * 60 * 1000,
  defaultRevisionHours: 24,

  maxReminderSendsPerRun: 300,
  maxReminderTasksPerRun: 30,
  maxRosterPerRun: 1000
}

const SUBMISSION_STATUS = {
  PENDING: 'pending',
  SUBMITTED: 'submitted',
  NEED_REVISION: 'need_revision',
  SUBMITTED_LOCKED: 'submitted_locked',
  OVERDUE: 'overdue',
  REVISION_EXPIRED: 'revision_expired'
}

/** 六个提交态标签，必须与设计文档 3.1.1 逐字一致 */
const SUBMISSION_STATUS_LABELS = {
  pending: '待提交',
  need_revision: '待修改',
  submitted: '已提交',
  submitted_locked: '已提交（已截止）',
  overdue: '已截止（未交）',
  revision_expired: '已截止（待修改超期）'
}

const TASK_STATUS = {
  DRAFT: 'draft',
  PUBLISHED: 'published',
  CLOSED: 'closed',
  ARCHIVED: 'archived'
}

const TASK_STATUS_LABELS = {
  draft: '草稿',
  published: '进行中',
  closed: '已截止',
  archived: '已作废'
}

/**
 * 用户端四个 Tab：submitted_locked 归“已截止”Tab（设计 C-05，需求裁决第 1 条）。
 */
const USER_TABS = [
  { key: 'pending', label: '待提交', statuses: ['pending'] },
  { key: 'need_revision', label: '待修改', statuses: ['need_revision'] },
  { key: 'submitted', label: '已提交', statuses: ['submitted'] },
  { key: 'closed', label: '已截止', statuses: ['submitted_locked', 'overdue', 'revision_expired'] }
]

const ADMIN_TASK_FILTERS = [
  { key: 'published', label: '进行中', statuses: ['published'] },
  { key: 'closed', label: '已截止', statuses: ['closed'] },
  { key: 'draft', label: '草稿', statuses: ['draft'] },
  { key: 'archived', label: '已作废', statuses: ['archived'] }
]

const MESSAGE_TYPES = {
  TASK_PUBLISHED: 'task_published',
  REMINDER: 'reminder',
  URGE: 'urge',
  REVISION: 'revision',
  TASK_CHANGED: 'task_changed',
  TASK_CLOSED: 'task_closed'
}

/** 消息中心筛选 chips：全部/提醒/催办/退回/任务 */
const MESSAGE_FILTERS = [
  { key: 'all', label: '全部', types: [] },
  { key: 'reminder', label: '提醒', types: ['reminder'] },
  { key: 'urge', label: '催办', types: ['urge'] },
  { key: 'revision', label: '退回', types: ['revision'] },
  {
    key: 'task',
    label: '任务',
    types: ['task_published', 'task_changed', 'task_closed']
  }
]

const REMINDER_TYPE = {
  THRESHOLD: 'threshold',
  MANUAL_URGE: 'manual_urge',
  REVISION: 'revision'
}

const REMINDER_LOG_STATUS = {
  SENT: 'sent',
  FAILED: 'failed',
  SKIPPED_NO_QUOTA: 'skipped_no_quota',
  SKIPPED_SATISFIED: 'skipped_satisfied',
  SKIPPED_DUPLICATE: 'skipped_duplicate',
  SKIPPED_RATE_LIMITED: 'skipped_rate_limited',
  SKIPPED_NO_TEMPLATE: 'skipped_no_template',
  PENDING: 'pending'
}

const DEFAULT_REMINDER_OFFSETS = [1440, 60]

/** config/app 默认值（真实值由 tools/db/seed-config.mjs 写入） */
const DEFAULT_APP_CONFIG = {
  env: 'test',
  adminWhitelist: [],
  contentCheckEnabled: true,
  /** 订阅消息模板：占位空串，上线前替换为真实模板 ID */
  subscribeTemplates: {
    deadline: { templateId: '', page: 'pages/user/task-detail/index' },
    revision: { templateId: '', page: 'pages/user/task-detail/index' }
  },
  limits: {
    maxParticipants: LIMITS.maxParticipants,
    maxExportRows: LIMITS.maxExportRows,
    maxFilesPerTask: LIMITS.maxFilesPerTask
  }
}

const JOB_LOCK = {
  CLOSE_TASKS: 'job_lock_closeTasks',
  SCAN_REMINDERS: 'job_lock_scanReminders'
}

module.exports = {
  COLLECTIONS,
  FILE_TYPES,
  FILE_TYPE_KEYS,
  LIMITS,
  SUBMISSION_STATUS,
  SUBMISSION_STATUS_LABELS,
  TASK_STATUS,
  TASK_STATUS_LABELS,
  USER_TABS,
  ADMIN_TASK_FILTERS,
  MESSAGE_TYPES,
  MESSAGE_FILTERS,
  REMINDER_TYPE,
  REMINDER_LOG_STATUS,
  DEFAULT_REMINDER_OFFSETS,
  DEFAULT_APP_CONFIG,
  JOB_LOCK
}
