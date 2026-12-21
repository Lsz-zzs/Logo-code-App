'use strict'

const { isImageExt } = require('./fileSig')

/**
 * P1-A：待审核可见且计数一致。
 * 图片内容安全未出结果（pending）或无法判定（unknown）时，文件仍计入
 * submission.fileCount / ruleCounts / 导出文件清单，但标注“待审核”，
 * 且详情页不提供普通预览入口，只能走管理端“图片复核”。
 */
const MEDIA_STATUS_LABELS = {
  pass: '已通过',
  pending: '待审核',
  unknown: '待审核',
  rejected: '已下架'
}

/** 归一化媒体的内容安全状态；非图片一律视为 pass（不做图片检测） */
function mediaStatusOf(file) {
  if (!file || !isImageExt(file.ext)) return 'pass'
  const status = file.mediaCheck
  if (status === 'pass' || status === 'rejected' || status === 'pending' || status === 'unknown') return status
  // 历史数据或检测未落库：按待审核处理，避免静默放行
  return 'pending'
}

function mediaStatusLabel(file) {
  return MEDIA_STATUS_LABELS[mediaStatusOf(file)] || ''
}

/** 是否可以进入管理端“图片复核”流程（待审核/待定） */
function isReviewNeeded(file) {
  const status = mediaStatusOf(file)
  return status === 'pending' || status === 'unknown'
}

/** 详情行附加字段：管理端据此展示“待审核”占位与数量 */
function decorateFile(file) {
  const mediaStatus = mediaStatusOf(file)
  return {
    mediaStatus,
    mediaStatusLabel: MEDIA_STATUS_LABELS[mediaStatus] || '',
    reviewable: mediaStatus === 'pending' || mediaStatus === 'unknown',
    previewable: mediaStatus === 'pass' || mediaStatus === 'rejected'
  }
}

/** 详情文件列表视图：不过滤任何 active 文件，保证与统计计数一致 */
function buildSubmissionFilesView(files) {
  const list = Array.isArray(files) ? files : []
  const active = list.filter((file) => file && (!file.status || file.status === 'active'))
  const views = active.map((file) => Object.assign({ id: file._id || file.id }, decorateFile(file)))
  return {
    files: views,
    total: views.length,
    pendingReviewCount: views.filter((item) => item.reviewable).length
  }
}

/** 导出文件清单标注：文件名后追加内容安全状态，不丢行 */
function exportFileSuffix(file) {
  const status = mediaStatusOf(file)
  if (status === 'pending' || status === 'unknown') return '（待审核）'
  if (status === 'rejected') return '（已下架）'
  return ''
}

module.exports = {
  MEDIA_STATUS_LABELS,
  mediaStatusOf,
  mediaStatusLabel,
  isReviewNeeded,
  decorateFile,
  buildSubmissionFilesView,
  exportFileSuffix
}
