'use strict'

const { FILE_TYPES, LIMITS } = require('./constants')
const { formatDateDigit, formatMegabytes } = require('./time')

/** 小写扩展名（不含点）；没有扩展名返回 '' */
function normalizeExt(fileName) {
  const name = String(fileName || '')
  const idx = name.lastIndexOf('.')
  if (idx <= 0 || idx === name.length - 1) return ''
  return name.slice(idx + 1).toLowerCase()
}

function baseName(fileName) {
  const name = String(fileName || '')
  const idx = name.lastIndexOf('.')
  return idx > 0 ? name.slice(0, idx) : name
}

function acceptExtOf(fileType) {
  const def = FILE_TYPES[fileType]
  return def ? def.acceptExt.slice() : []
}

/** 模板展开：{姓名} {学号} {部门} {日期} */
function expandTemplate(template, user, nowMs) {
  const u = user || {}
  return String(template || '')
    .replace(/\{姓名\}/g, u.name || '')
    .replace(/\{学号\}/g, u.studentNo || '')
    .replace(/\{部门\}/g, u.dept || '')
    .replace(/\{日期\}/g, formatDateDigit(nowMs || Date.now()))
}

function templateNeedsStudentNo(template) {
  return /\{学号\}/.test(String(template || ''))
}

/** 命名示例：模板模式自动合成，正则模式取管理员填写的 example */
function buildNamingExample(naming, user, nowMs, ext) {
  if (!naming) return ''
  const suffix = ext ? `.${String(ext).replace(/^\./, '')}` : ''
  if (naming.mode === 'template') {
    return `${expandTemplate(naming.template, user, nowMs)}${suffix}`
  }
  if (naming.mode === 'regex') {
    return naming.example || ''
  }
  return ''
}

/**
 * 命名校验：返回 {ok, code, message}
 * - mode none / 未配置 → 通过
 * - template：position=prefix 要求 basename 以展开串开头；position=both 要求开头或结尾匹配
 * - regex：new RegExp(regex, 'i').test(完整文件名)
 */
function validateFileName(fileName, naming, user, nowMs) {
  if (!naming || naming.mode === 'none' || (!naming.template && !naming.regex)) {
    return { ok: true }
  }
  const ext = normalizeExt(fileName)
  const example = buildNamingExample(naming, user, nowMs, ext)

  if (naming.mode === 'template') {
    if (templateNeedsStudentNo(naming.template) && !(user && user.studentNo)) {
      return { ok: false, code: 'E_PROFILE_REQUIRED', message: '请先在个人资料补充学号' }
    }
    const expanded = expandTemplate(naming.template, user, nowMs)
    if (!expanded) return { ok: true }
    const base = baseName(fileName)
    const prefixOk = base.indexOf(expanded) === 0
    const suffixOk = naming.position === 'both' && base.endsWith(expanded)
    if (prefixOk || suffixOk) return { ok: true }
    return {
      ok: false,
      code: 'E_FILE_NAME',
      message: `命名不符合要求，请使用：${example}`
    }
  }

  if (naming.mode === 'regex') {
    let re
    try {
      re = new RegExp(naming.regex, 'i')
    } catch (e) {
      return { ok: false, code: 'E_FILE_NAME', message: '正则表达式不合法' }
    }
    if (re.test(String(fileName))) return { ok: true }
    return {
      ok: false,
      code: 'E_FILE_NAME',
      message: `命名不符合要求，请使用：${example || '符合正则的文件名'}`
    }
  }

  return { ok: true }
}

function validateFileExt(fileName, rule) {
  const ext = normalizeExt(fileName)
  const accept = acceptExtOf(rule && rule.fileType)
  if (accept.length === 0) {
    return { ok: false, code: 'E_FILE_TYPE', message: '附件类型配置有误' }
  }
  if (accept.indexOf(ext) < 0) {
    return { ok: false, code: 'E_FILE_TYPE', message: `仅支持 ${accept.join('/')}` }
  }
  return { ok: true }
}

function validateFileSize(sizeBytes, maxSizeMB) {
  const size = Number(sizeBytes) || 0
  if (size <= 0) {
    return { ok: false, code: 'E_FILE_TYPE', message: '文件不合法，请重新选择' }
  }
  const limit = Number(maxSizeMB) || LIMITS.maxFileSizeMB
  if (size > limit * 1024 * 1024) {
    return {
      ok: false,
      code: 'E_FILE_SIZE',
      message: `单个文件不能超过 ${limit}MB，当前 ${formatMegabytes(size)}MB`
    }
  }
  return { ok: true }
}

function validateFileCount(rule, activeCount, uploadingCount) {
  const used = (Number(activeCount) || 0) + (Number(uploadingCount) || 0)
  const max = Number(rule && rule.maxCount) || 0
  if (used >= max) {
    return {
      ok: false,
      code: 'E_RULE_VIOLATION',
      message: `该分组最多 ${max} 个文件，已上传 ${Number(activeCount) || 0} 个`
    }
  }
  return { ok: true }
}

function validateTotalFiles(totalCount) {
  const total = Number(totalCount) || 0
  if (total >= LIMITS.maxFilesPerTask) {
    return {
      ok: false,
      code: 'E_RULE_VIOLATION',
      message: `单个任务最多 ${LIMITS.maxFilesPerTask} 个文件`
    }
  }
  return { ok: true }
}

/** 单文件综合校验（顺序：类型 → 大小 → 数量 → 命名，先报最贴近用户动作的错误） */
function validateFileAgainstRule(options) {
  const { fileName, sizeBytes, rule, user, nowMs, activeCount, uploadingCount, totalCount } = options || {}
  const typeResult = validateFileExt(fileName, rule)
  if (!typeResult.ok) return typeResult
  const sizeResult = validateFileSize(sizeBytes, rule && rule.maxSizeMB)
  if (!sizeResult.ok) return sizeResult
  const countResult = validateFileCount(rule, activeCount, uploadingCount)
  if (!countResult.ok) return countResult
  if (typeof totalCount === 'number') {
    const totalResult = validateTotalFiles(totalCount)
    if (!totalResult.ok) return totalResult
  }
  return validateFileName(fileName, rule && rule.naming, user, nowMs)
}

function validateReminderOffsets(offsets) {
  const list = Array.isArray(offsets) ? offsets : []
  if (list.length > LIMITS.maxReminders) {
    return { ok: false, field: 'reminderOffsets', message: '最多 3 个提醒' }
  }
  const seen = {}
  for (let i = 0; i < list.length; i += 1) {
    const value = list[i]
    if (!Number.isInteger(value)) {
      return { ok: false, field: 'reminderOffsets', message: '提醒阈值必须为整数分钟' }
    }
    if (value < LIMITS.minReminderMinutes) {
      return { ok: false, field: 'reminderOffsets', message: '阈值不得小于 10 分钟' }
    }
    if (value > LIMITS.maxReminderMinutes) {
      return { ok: false, field: 'reminderOffsets', message: '阈值不得超过 7 天（10080 分钟）' }
    }
    if (seen[value]) {
      return { ok: false, field: 'reminderOffsets', message: '提醒阈值不能重复' }
    }
    seen[value] = true
  }
  return { ok: true }
}

function validateRule(rule, index) {
  const errors = []
  const prefix = `第 ${index + 1} 组`
  const item = rule || {}
  if (!item.label || !String(item.label).trim()) {
    errors.push({ field: `rules[${index}].label`, message: `${prefix}：请填写附件名称` })
  } else if (String(item.label).length > LIMITS.ruleLabelMaxLength) {
    errors.push({ field: `rules[${index}].label`, message: `${prefix}：附件名称不能超过 20 字` })
  }
  if (!FILE_TYPES[item.fileType]) {
    errors.push({ field: `rules[${index}].fileType`, message: `${prefix}：请选择附件类型` })
  }
  const min = Number(item.minCount)
  const max = Number(item.maxCount)
  if (!Number.isInteger(min) || min < LIMITS.minRuleMinCount || min > LIMITS.maxRuleMinCount) {
    errors.push({ field: `rules[${index}].minCount`, message: `${prefix}：数量下限需在 0–20 之间` })
  }
  if (!Number.isInteger(max) || max < LIMITS.minRuleMaxCount || max > LIMITS.maxRuleMaxCount) {
    errors.push({ field: `rules[${index}].maxCount`, message: `${prefix}：数量上限需在 1–20 之间` })
  }
  if (Number.isInteger(min) && Number.isInteger(max) && min > max) {
    errors.push({ field: `rules[${index}].minCount`, message: `${prefix}：数量下限不能大于上限` })
  }
  const size = Number(item.maxSizeMB)
  if (!Number.isInteger(size) || size < LIMITS.minFileSizeMB || size > LIMITS.maxFileSizeMB) {
    errors.push({ field: `rules[${index}].maxSizeMB`, message: '单文件上限需在 1–20MB 之间' })
  }
  const naming = item.naming
  if (naming && naming.mode === 'template') {
    if (!naming.template || !String(naming.template).trim()) {
      errors.push({ field: `rules[${index}].naming.template`, message: `${prefix}：请填写命名模板` })
    } else if (String(naming.template).length > LIMITS.templateMaxLength) {
      errors.push({ field: `rules[${index}].naming.template`, message: `${prefix}：命名模板不能超过 100 字` })
    }
  }
  if (naming && naming.mode === 'regex') {
    if (!naming.regex) {
      errors.push({ field: `rules[${index}].naming.regex`, message: `${prefix}：请填写命名正则` })
    } else if (String(naming.regex).length > LIMITS.regexMaxLength) {
      errors.push({ field: `rules[${index}].naming.regex`, message: `${prefix}：正则表达式不能超过 200 字` })
    } else {
      let re = null
      try {
        re = new RegExp(naming.regex, 'i')
      } catch (e) {
        errors.push({ field: `rules[${index}].naming.regex`, message: '正则表达式不合法' })
      }
      if (re && naming.example && !re.test(naming.example)) {
        errors.push({ field: `rules[${index}].naming.example`, message: '示例文件不符合该正则，请调整' })
      }
    }
  }
  return errors
}

/**
 * 发布前全量校验（服务端唯一事实，客户端同规则做即时提示）。
 * 返回 {ok, errors:[{field,message}]}
 */
function validateTaskForPublish(task, nowMs) {
  const t = task || {}
  const now = typeof nowMs === 'number' ? nowMs : Date.now()
  const errors = []

  const title = String(t.title || '').trim()
  if (!title) {
    errors.push({ field: 'title', message: '任务名称不能为空' })
  } else if (title.length > LIMITS.titleMaxLength) {
    errors.push({ field: 'title', message: '任务名称不能超过 40 字' })
  }
  if (String(t.description || '').length > LIMITS.descriptionMaxLength) {
    errors.push({ field: 'description', message: '任务说明不能超过 1000 字' })
  }
  if (!Number.isFinite(t.deadlineMs) || t.deadlineMs < now + LIMITS.publishMinLeadMs) {
    errors.push({ field: 'deadline', message: '截止时间需晚于当前时间至少 10 分钟' })
  }

  const rules = Array.isArray(t.rules) ? t.rules : []
  if (rules.length === 0) {
    errors.push({ field: 'rules', message: '至少需要 1 个附件要求' })
  }

  const keys = {}
  let totalFiles = 0
  rules.forEach((rule, index) => {
    validateRule(rule, index).forEach((err) => errors.push(err))
    const key = rule && rule.key
    if (!key) {
      errors.push({ field: `rules[${index}].key`, message: `第 ${index + 1} 组：缺少分组标识` })
    } else if (keys[key]) {
      errors.push({ field: `rules[${index}].key`, message: `第 ${index + 1} 组：分组标识重复` })
    } else {
      keys[key] = true
    }
    totalFiles += Number(rule && rule.maxCount) || 0
  })
  if (rules.length > 0 && totalFiles > LIMITS.maxFilesPerTask) {
    errors.push({ field: 'rules', message: `单个任务最多 ${LIMITS.maxFilesPerTask} 个文件` })
  }

  const scopeType = t.scopeType
  if (scopeType !== 'all' && scopeType !== 'assigned') {
    errors.push({ field: 'scopeType', message: '请选择参与范围' })
  }
  if (scopeType === 'assigned') {
    const participants = Array.isArray(t.participantIds) ? t.participantIds : []
    if (participants.length === 0) {
      errors.push({ field: 'participantIds', message: '请选择至少 1 名参与人' })
    } else if (participants.length > LIMITS.maxParticipants) {
      errors.push({ field: 'participantIds', message: '最多选择 2000 人' })
    }
  }

  const reminderResult = validateReminderOffsets(t.reminderOffsets || [])
  if (!reminderResult.ok) {
    errors.push({ field: 'reminderOffsets', message: reminderResult.message })
  }

  return { ok: errors.length === 0, errors }
}

/** 用户资料校验 */
function validateProfile(profile) {
  const p = profile || {}
  const errors = []
  const name = String(p.name || '').trim()
  const dept = String(p.dept || '').trim()
  if (!name) errors.push({ field: 'name', message: '请填写姓名' })
  else if (name.length > LIMITS.nameMaxLength) errors.push({ field: 'name', message: '姓名不能超过 20 字' })
  if (!dept) errors.push({ field: 'dept', message: '请填写部门' })
  else if (dept.length > LIMITS.deptMaxLength) errors.push({ field: 'dept', message: '部门不能超过 40 字' })
  if (p.studentNo && String(p.studentNo).length > LIMITS.studentNoMaxLength) {
    errors.push({ field: 'studentNo', message: '学号不能超过 20 字' })
  }
  if (p.phone) {
    const phone = String(p.phone).trim()
    if (phone && !/^1\d{10}$/.test(phone)) {
      errors.push({ field: 'phone', message: '请输入 11 位手机号' })
    }
  }
  return { ok: errors.length === 0, errors }
}

/** 退回表单校验 */
function validateRevisionInput(input, task) {
  const data = input || {}
  const t = task || {}
  const now = Date.now()
  const errors = []
  const note = String(data.note || '').trim()
  if (!note) errors.push({ field: 'note', message: '请填写退回原因' })
  else if (note.length > LIMITS.reviewNoteMaxLength) {
    errors.push({ field: 'note', message: '退回原因不能超过 200 字' })
  }
  let revisionDeadlineMs = data.revisionDeadlineMs
  if (!Number.isFinite(revisionDeadlineMs)) {
    revisionDeadlineMs = now + LIMITS.defaultRevisionHours * 60 * 60 * 1000
  }
  if (typeof t.deadlineMs === 'number' && revisionDeadlineMs < t.deadlineMs) {
    errors.push({ field: 'revisionDeadline', message: '修改截止时间不能早于任务截止时间' })
  }
  return { ok: errors.length === 0, errors, revisionDeadlineMs }
}

module.exports = {
  normalizeExt,
  baseName,
  acceptExtOf,
  expandTemplate,
  templateNeedsStudentNo,
  buildNamingExample,
  validateFileName,
  validateFileExt,
  validateFileSize,
  validateFileCount,
  validateTotalFiles,
  validateFileAgainstRule,
  validateReminderOffsets,
  validateRule,
  validateTaskForPublish,
  validateProfile,
  validateRevisionInput
}
