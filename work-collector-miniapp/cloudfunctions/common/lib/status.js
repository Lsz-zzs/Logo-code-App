'use strict'

const { SUBMISSION_STATUS_LABELS, USER_TABS } = require('./constants')
const { AppError, ERR } = require('./errors')
const { formatDateTime } = require('./time')

/**
 * 状态机唯一实现点（架构 4.6）。row 为 submissions 文档，task 为 tasks 文档，now 为服务端毫秒时间。
 * 客户端只展示接口返回的 effectiveStatus，不自行推导。
 */
function deriveSubmissionStatus(row, task, now) {
  if (!row || !task) return null
  if (task.status === 'archived') return 'archived'

  if (row.status === 'need_revision') {
    const revisionDeadlineMs = row.revisionDeadlineMs
    if (revisionDeadlineMs && now >= revisionDeadlineMs) return 'revision_expired'
    // 修改窗口独立于任务截止：先判 revisionDeadline，再判任务截止
    return 'need_revision'
  }
  // 修改窗口已过（定时器或 recompute 已回写）：保留“修改已截止”语义，
  // 不要因为 satisfied=false 退化成 overdue，否则详情文案与统计口径不一致
  if (row.status === 'revision_expired') return 'revision_expired'

  const closed = task.status === 'closed' || (typeof task.deadlineMs === 'number' && now >= task.deadlineMs)
  if (closed) return row.satisfied ? 'submitted_locked' : 'overdue'
  return row.satisfied ? 'submitted' : 'pending'
}

/** 任务的有效状态：published 且已到截止时间，读时懒计算为 closed（容忍定时器延迟） */
function deriveTaskStatus(task, now) {
  if (!task) return null
  if (task.status === 'published' && typeof task.deadlineMs === 'number' && now >= task.deadlineMs) {
    return 'closed'
  }
  return task.status
}

function statusLabel(status) {
  return SUBMISSION_STATUS_LABELS[status] || ''
}

function tabOfStatus(status) {
  const tab = USER_TABS.find((item) => item.statuses.indexOf(status) >= 0)
  return tab ? tab.key : ''
}

function isUploadable(status) {
  return status === 'pending' || status === 'need_revision' || status === 'submitted'
}

function isSubmittable(status) {
  return status === 'pending' || status === 'need_revision' || status === 'submitted'
}

/**
 * 五桶统计：已交 = submitted + submitted_locked；已截止未交 = overdue + revision_expired。
 * 返回的 submitted/needRevision/pending/closedUnsubmitted 之和恒等于 total（验收裁决第 1 条）。
 */
function summarize(countsByStatus, rosterCount) {
  const c = Object.assign(
    {
      pending: 0,
      need_revision: 0,
      submitted: 0,
      submitted_locked: 0,
      overdue: 0,
      revision_expired: 0
    },
    countsByStatus || {}
  )
  const submitted = (c.submitted || 0) + (c.submitted_locked || 0)
  const needRevision = c.need_revision || 0
  const pending = c.pending || 0
  const closedUnsubmitted = (c.overdue || 0) + (c.revision_expired || 0)
  const sum = submitted + needRevision + pending + closedUnsubmitted
  const total = typeof rosterCount === 'number' ? rosterCount : sum
  return {
    total,
    submitted,
    needRevision,
    pending,
    closedUnsubmitted,
    overdueByRevision: c.revision_expired || 0,
    sum,
    closed: sum === total,
    raw: c
  }
}

function progressPercent(submitted, total) {
  if (!total || total <= 0) return 0
  return Math.floor((submitted / total) * 100)
}

/** 必填进度按“必填分组数”计（设计 C-11） */
function computeRequiredProgress(rules, ruleCounts) {
  const list = Array.isArray(rules) ? rules : []
  const counts = ruleCounts || {}
  const requiredRules = list.filter((rule) => rule && rule.required)
  const requiredTotal = requiredRules.length
  const requiredDone = requiredRules.filter((rule) => (counts[rule.key] || 0) >= (rule.minCount || 0)).length
  return { requiredDone, requiredTotal }
}

/** 返回未满足的必填分组明细，用于服务端与客户端提示 */
function findMissingRequired(rules, ruleCounts) {
  const list = Array.isArray(rules) ? rules : []
  const counts = ruleCounts || {}
  const missing = []
  list.forEach((rule) => {
    if (!rule || !rule.required) return
    const have = counts[rule.key] || 0
    const need = rule.minCount || 0
    if (have < need) {
      missing.push({ ruleKey: rule.key, label: rule.label, need, have })
    }
  })
  return missing
}

function buildMissingMessage(missing) {
  const list = Array.isArray(missing) ? missing : []
  if (list.length === 0) return ''
  if (list.length === 1) {
    const item = list[0]
    return `「${item.label}」还需 ${Math.max(item.need - item.have, 0)} 个文件`
  }
  return `以下必填项未完成：${list.map((item) => item.label).join('、')}`
}

/** 是否满足全部必填分组 */
function isSatisfied(rules, ruleCounts) {
  return findMissingRequired(rules, ruleCounts).length === 0
}

function isTaskClosed(task, now) {
  if (!task) return true
  if (task.status === 'archived') return true
  return task.status === 'closed' || (typeof task.deadlineMs === 'number' && now >= task.deadlineMs)
}

/**
 * 统一“当前是否可上传/删除/提交”的唯一判定点（P0-1）。
 * 关键：任务截止后，管理员退回并给出独立修改截止时间时，只要未超过 revisionDeadlineMs，
 * need_revision 仍然可操作；只有 overdue / submitted_locked / revision_expired / archived 才拒绝。
 * fileSvc / submitSvc / taskUser 必须共用本函数，避免“能删不能传”的不一致。
 */
function canOperateSubmission(task, submission, now) {
  if (!task || !submission) return { allowed: false, reason: 'not_found', effectiveStatus: null }
  const at = typeof now === 'number' ? now : Date.now()
  const effectiveStatus = deriveSubmissionStatus(submission, task, at)
  if (effectiveStatus === 'archived') return { allowed: false, reason: 'archived', effectiveStatus }
  if (effectiveStatus === 'need_revision') return { allowed: true, reason: '', effectiveStatus }
  if (effectiveStatus === 'pending' || effectiveStatus === 'submitted') {
    return { allowed: true, reason: '', effectiveStatus }
  }
  if (effectiveStatus === 'revision_expired') return { allowed: false, reason: 'revision_expired', effectiveStatus }
  if (effectiveStatus === 'submitted_locked') return { allowed: false, reason: 'submitted_locked', effectiveStatus }
  return { allowed: false, reason: 'overdue', effectiveStatus }
}

function operateErrorMessage(task, submission, reason) {
  if (reason === 'archived') return '任务已作废，无法再操作'
  if (reason === 'revision_expired') {
    const deadlineMs = (submission && submission.revisionDeadlineMs) || (task && task.deadlineMs)
    return `修改时间已于 ${deadlineMs ? formatDateTime(deadlineMs) : ''} 截止，如需补交请联系管理员`
  }
  return `该任务已于 ${task && task.deadlineMs ? formatDateTime(task.deadlineMs) : ''} 截止，无法再提交，如需补交请联系管理员`
}

/**
 * P1-B：附件增减/内容安全下架后，把 raw status 回写成“有效状态”。
 * 必须覆盖 submitted_locked 等所有活动状态：否则已截止任务删掉附件后 raw 仍是
 * submitted_locked，按 raw 聚合的统计算已交，而详情/导出按 effectiveStatus 显示 overdue。
 * need_revision 保留独立修改窗口语义（超时才转 revision_expired）。
 */
function nextStatusAfterRecompute(task, submission, satisfied, now) {
  if (!submission) return null
  if (!task) return submission.status
  const at = typeof now === 'number' ? now : Date.now()
  if (task.status === 'archived') return submission.status
  if (submission.status === 'need_revision') {
    if (submission.revisionDeadlineMs && at >= submission.revisionDeadlineMs) return 'revision_expired'
    return 'need_revision'
  }
  // P1-2：revision_expired 必须保持到用户“实际重提”（submitSvc 显式写 submitted）。
  // recompute 只由删除附件/图片复核触发，不能把未提交用户复活成已交。
  if (submission.status === 'revision_expired') return 'revision_expired'
  const closed = isTaskClosed(task, at)
  if (closed) return satisfied ? 'submitted_locked' : 'overdue'
  return satisfied ? 'submitted' : 'pending'
}

/** 是否处于可被 recompute 回写的活动状态（archived 等终态保持原样） */
function isRecomputableStatus(status) {
  return ['pending', 'submitted', 'submitted_locked', 'overdue', 'need_revision', 'revision_expired'].indexOf(status) >= 0
}

/** 不可操作时统一抛错，错误码与文案由状态机决定（fileSvc / submitSvc / taskUser 共用） */
function assertOperableSubmission(task, submission, now) {
  const gate = canOperateSubmission(task, submission, now)
  if (!gate.allowed) {
    throw new AppError(ERR.E_DEADLINE_PASSED, operateErrorMessage(task, submission, gate.reason), { reason: gate.reason })
  }
  return gate
}

module.exports = {
  deriveSubmissionStatus,
  deriveTaskStatus,
  statusLabel,
  tabOfStatus,
  isUploadable,
  isSubmittable,
  summarize,
  progressPercent,
  computeRequiredProgress,
  findMissingRequired,
  buildMissingMessage,
  isSatisfied,
  isTaskClosed,
  canOperateSubmission,
  assertOperableSubmission,
  nextStatusAfterRecompute,
  isRecomputableStatus
}
