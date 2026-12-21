'use strict'

const { deriveSubmissionStatus } = require('./status')
const { SUBMISSION_STATUS_LABELS } = require('./constants')
const { formatDateTime, formatMegabytes } = require('./time')
const { exportFileSuffix } = require('./media')

/** 按需求 12.3 的固定列顺序组装表头 */
function buildExportHeader(task) {
  const rules = (task && task.rules) || []
  return [
    '序号',
    '姓名',
    '部门',
    '学号/工号',
    '手机号',
    '提交状态',
    '首次提交时间',
    '最近提交时间',
    '版本号'
  ]
    .concat(rules.map((rule) => `${rule.label}(个)`))
    .concat(['文件清单', '退回原因', '修改截止时间'])
}

/** 文件清单：分组名：文件名1（1.2MB）；文件名2（0.8MB），多分组用换行分隔 */
function formatFileList(files, rules) {
  const list = Array.isArray(files) ? files : []
  const ruleList = Array.isArray(rules) ? rules : []
  const groups = []
  const byRule = {}
  list.forEach((file) => {
    if (!file || (file.status && file.status !== 'active')) return
    const key = file.ruleKey || 'other'
    if (!byRule[key]) byRule[key] = []
    byRule[key].push(file)
  })
  const order = ruleList.map((rule) => rule.key).filter((key) => byRule[key])
  Object.keys(byRule).forEach((key) => {
    if (order.indexOf(key) < 0) order.push(key)
  })
  order.forEach((key) => {
    const rule = ruleList.find((item) => item.key === key)
    const label = rule ? rule.label : '附件'
    const parts = byRule[key]
      .map((file) => `${file.fileName}${exportFileSuffix(file)}（${formatMegabytes(file.size)}MB）`)
      .join('；')
    groups.push(`${label}：${parts}`)
  })
  return groups.join('\n')
}

/**
 * 组装导出行。submissions 为名单行（含 userSnapshot 快照），filesBySubmission 为
 * { [submissionId]: files[] }；行数恒等于名单行数（含未交者）。
 */
function buildExportRows(options) {
  const { task, submissions, filesBySubmission, nowMs } = options || {}
  const rules = (task && task.rules) || []
  const rowsData = Array.isArray(submissions) ? submissions.slice() : []
  const fileMap = filesBySubmission || {}
  const now = typeof nowMs === 'number' ? nowMs : Date.now()

  rowsData.sort((a, b) => {
    const na = (a.userSnapshot && a.userSnapshot.name) || ''
    const nb = (b.userSnapshot && b.userSnapshot.name) || ''
    return na.localeCompare(nb, 'zh-Hans-CN')
  })

  return rowsData.map((row, index) => {
    const snapshot = row.userSnapshot || {}
    const effective = deriveSubmissionStatus(row, task, now)
    const ruleCounts = row.ruleCounts || {}
    const files = fileMap[row._id] || []
    return [
      index + 1,
      snapshot.name || '',
      snapshot.dept || '',
      snapshot.studentNo || '',
      snapshot.phone || '',
      SUBMISSION_STATUS_LABELS[effective] || '',
      row.firstSubmittedAt ? formatDateTime(row.firstSubmittedAt) : '',
      row.submittedAt ? formatDateTime(row.submittedAt) : '',
      row.version || 0
    ]
      .concat(rules.map((rule) => ruleCounts[rule.key] || 0))
      .concat([
        formatFileList(files, rules),
        row.reviewNote || '',
        row.revisionDeadline ? formatDateTime(row.revisionDeadline) : ''
      ])
  })
}

function csvEscape(value) {
  if (value === null || value === undefined) return ''
  let text = String(value)
  // P2-8：防 CSV 公式注入，= + - @ 制表符/回车开头时前置单引号，Excel 按文本处理
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`
  }
  return text
}

/** CSV 兜底：UTF-8 BOM + CRLF，含逗号/换行/引号字段正确转义 */
function buildCsv(header, rows) {
  const lines = [header.map(csvEscape).join(',')]
  ;(rows || []).forEach((row) => {
    lines.push(row.map(csvEscape).join(','))
  })
  return `\uFEFF${lines.join('\r\n')}`
}

module.exports = { buildExportHeader, buildExportRows, formatFileList, csvEscape, buildCsv }
