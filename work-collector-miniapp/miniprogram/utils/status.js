'use strict'

const { SUBMISSION_STATUS_LABELS, TASK_STATUS_LABELS } = require('./constants')

/**
 * 前端只做展示映射：状态由接口返回的 effectiveStatus 决定（设计 8.3）。
 * tone 对应 styles/tokens.wxss 里的语义色，icon 对应 status-tag 组件的图标类。
 */
const SUBMISSION_META = {
  pending: { label: '待提交', tone: 'brand', icon: 'pending', canUpload: true, canSubmit: true },
  need_revision: { label: '待修改', tone: 'warning', icon: 'warning', canUpload: true, canSubmit: true },
  submitted: { label: '已提交', tone: 'success', icon: 'check', canUpload: true, canSubmit: true },
  submitted_locked: { label: '已提交（已截止）', tone: 'locked', icon: 'locked', canUpload: false, canSubmit: false },
  overdue: { label: '已截止（未交）', tone: 'neutral', icon: 'overdue', canUpload: false, canSubmit: false },
  revision_expired: { label: '已截止（待修改超期）', tone: 'neutral', icon: 'expired', canUpload: false, canSubmit: false }
}

const TASK_META = {
  draft: { label: '草稿', tone: 'neutral', icon: 'draft' },
  published: { label: '进行中', tone: 'brand', icon: 'dot' },
  closed: { label: '已截止', tone: 'neutral', icon: 'locked' },
  archived: { label: '已作废', tone: 'neutral', icon: 'overdue' }
}

function submissionMeta(status) {
  return Object.assign(
    { label: SUBMISSION_STATUS_LABELS[status] || '', tone: 'neutral', icon: 'pending', canUpload: false, canSubmit: false },
    SUBMISSION_META[status] || {}
  )
}

function taskMeta(status, rosterState) {
  if (status === 'published' && rosterState === 'building') {
    return { label: '名单生成中', tone: 'brand', icon: 'loading' }
  }
  return Object.assign({ label: TASK_STATUS_LABELS[status] || '', tone: 'neutral', icon: 'dot' }, TASK_META[status] || {})
}

function isPendingBucket(status) {
  return status === 'pending' || status === 'overdue'
}

function isRevisionBucket(status) {
  return status === 'need_revision' || status === 'revision_expired'
}

function isSubmittedBucket(status) {
  return status === 'submitted' || status === 'submitted_locked'
}

/** 任务详情顶部状态条：只允许出现一条，按设计 3.1.3 优先级 */
function bannerOf(task, submission) {
  if (!task) return null
  if (task.status === 'archived') return { tone: 'neutral', text: '任务已作废，仅可查看' }
  if (submission) {
    if (submission.effectiveStatus === 'need_revision') {
      return {
        tone: 'warning',
        text: `已退回修改，请在 ${submission.revisionDeadline} 前重交`,
        note: submission.reviewNote ? `原因：${submission.reviewNote}` : ''
      }
    }
    if (submission.effectiveStatus === 'revision_expired') {
      return {
        tone: 'neutral',
        text: `修改时间已于 ${submission.revisionDeadline} 截止，如需补交请联系管理员`,
        note: submission.reviewNote ? `原因：${submission.reviewNote}` : ''
      }
    }
    if (submission.effectiveStatus === 'overdue') {
      return { tone: 'neutral', text: `该任务已于 ${task.deadline} 截止` }
    }
    if (submission.effectiveStatus === 'submitted_locked') {
      return { tone: 'locked', text: '已提交（已截止），仅可查看' }
    }
  }
  const remain = task.deadlineMs - Date.now()
  if (remain > 0 && remain < 60 * 60 * 1000) {
    return { tone: 'warning', text: `即将截止，还剩 ${Math.max(Math.floor(remain / 60000), 1)} 分钟` }
  }
  return null
}

module.exports = {
  SUBMISSION_META,
  TASK_META,
  submissionMeta,
  taskMeta,
  isPendingBucket,
  isRevisionBucket,
  isSubmittedBucket,
  bannerOf
}
