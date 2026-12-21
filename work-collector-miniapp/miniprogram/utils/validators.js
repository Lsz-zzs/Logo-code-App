'use strict'

const { FILE_TYPES, LIMITS } = require('./constants')
const time = require('./time')

function validateProfile(profile) {
  const p = profile || {}
  const errors = {}
  const name = String(p.name || '').trim()
  const dept = String(p.dept || '').trim()
  if (!name) errors.name = '请填写姓名'
  else if (name.length > LIMITS.nameMaxLength) errors.name = '姓名不能超过 20 字'
  if (!dept) errors.dept = '请填写部门'
  else if (dept.length > LIMITS.deptMaxLength) errors.dept = '部门不能超过 40 字'
  if (p.studentNo && String(p.studentNo).length > LIMITS.studentNoMaxLength) errors.studentNo = '学号不能超过 20 字'
  if (p.phone && !/^1\d{10}$/.test(String(p.phone).trim())) errors.phone = '请输入 11 位手机号'
  return { ok: Object.keys(errors).length === 0, errors }
}

function validateRules(rules) {
  const errors = []
  const list = Array.isArray(rules) ? rules : []
  if (!list.length) {
    errors.push({ field: 'rules', message: '至少需要 1 个附件要求' })
  }
  let total = 0
  list.forEach((rule, index) => {
    const prefix = `第 ${index + 1} 组`
    if (!String(rule.label || '').trim()) errors.push({ field: `rules[${index}].label`, message: `${prefix}：请填写附件名称` })
    else if (String(rule.label).length > LIMITS.ruleLabelMaxLength) {
      errors.push({ field: `rules[${index}].label`, message: `${prefix}：附件名称不能超过 20 字` })
    }
    if (!FILE_TYPES[rule.fileType]) errors.push({ field: `rules[${index}].fileType`, message: `${prefix}：请选择附件类型` })
    const min = Number(rule.minCount)
    const max = Number(rule.maxCount)
    if (!Number.isInteger(min) || min < 0 || min > 20) {
      errors.push({ field: `rules[${index}].minCount`, message: `${prefix}：数量下限需在 0–20 之间` })
    }
    if (!Number.isInteger(max) || max < 1 || max > 20) {
      errors.push({ field: `rules[${index}].maxCount`, message: `${prefix}：数量上限需在 1–20 之间` })
    }
    if (min > max) errors.push({ field: `rules[${index}].minCount`, message: `${prefix}：数量下限不能大于上限` })
    const size = Number(rule.maxSizeMB)
    if (!Number.isInteger(size) || size < 1 || size > 20) {
      errors.push({ field: `rules[${index}].maxSizeMB`, message: '单文件上限需在 1–20MB 之间' })
    }
    total += max || 0
    if (rule.naming && rule.naming.mode === 'template' && !String(rule.naming.template || '').trim()) {
      errors.push({ field: `rules[${index}].naming.template`, message: `${prefix}：请填写命名模板` })
    }
    if (rule.naming && rule.naming.mode === 'regex') {
      let re = null
      try {
        re = new RegExp(rule.naming.regex, 'i')
      } catch (e) {
        errors.push({ field: `rules[${index}].naming.regex`, message: '正则表达式不合法' })
      }
      if (re && rule.naming.example && !re.test(rule.naming.example)) {
        errors.push({ field: `rules[${index}].naming.example`, message: '示例文件不符合该正则，请调整' })
      }
    }
  })
  if (list.length && total > LIMITS.maxFilesPerTask) {
    errors.push({ field: 'rules', message: `单个任务最多 ${LIMITS.maxFilesPerTask} 个文件` })
  }
  return errors
}

/** 本地发布前校验（与云函数同规则，服务端仍是唯一事实） */
function validateTaskForm(form, nowMs) {
  const f = form || {}
  const now = nowMs || Date.now()
  const errors = []
  const title = String(f.title || '').trim()
  if (!title) errors.push({ field: 'title', message: '任务名称不能为空' })
  else if (title.length > LIMITS.titleMaxLength) errors.push({ field: 'title', message: '任务名称不能超过 40 字' })
  if (String(f.description || '').length > LIMITS.descriptionMaxLength) {
    errors.push({ field: 'description', message: '任务说明不能超过 1000 字' })
  }
  if (!f.deadlineMs || f.deadlineMs < now + 10 * 60 * 1000) {
    errors.push({ field: 'deadline', message: '截止时间需晚于当前时间至少 10 分钟' })
  }
  validateRules(f.rules).forEach((err) => errors.push(err))
  if (f.scopeType === 'assigned' && !(f.participantIds || []).length) {
    errors.push({ field: 'participantIds', message: '请选择至少 1 名参与人' })
  }
  const offsets = f.reminderOffsets || []
  if (offsets.length > LIMITS.maxReminders) errors.push({ field: 'reminderOffsets', message: '最多 3 个提醒' })
  offsets.forEach((offset) => {
    if (!Number.isInteger(offset) || offset < LIMITS.minReminderMinutes) {
      errors.push({ field: 'reminderOffsets', message: '阈值不得小于 10 分钟' })
    }
  })
  return { ok: errors.length === 0, errors }
}

function firstError(errors) {
  return errors && errors.length ? errors[0].message : ''
}

/** 提醒阈值 chip 文案：截止前 24 小时 / 截止前 30 分钟 */
function offsetLabel(offset) {
  const value = Number(offset) || 0
  if (value >= 1440 && value % 1440 === 0) return `截止前 ${value / 1440} 天`
  if (value >= 60 && value % 60 === 0) return `截止前 ${value / 60} 小时`
  return `截止前 ${value} 分钟`
}

function defaultDeadlineMs(hours) {
  return time.toMinuteMs(time.formatDateTime(Date.now() + (Number(hours) || 24) * 3600 * 1000))
}

module.exports = {
  validateProfile,
  validateRules,
  validateTaskForm,
  firstError,
  offsetLabel,
  defaultDeadlineMs
}
