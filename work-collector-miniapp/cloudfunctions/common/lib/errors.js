'use strict'

/** 错误码表（与架构 3.1 一致；文案与需求 6 章 / 设计 6 章一致） */
const ERROR_DEFS = {
  E_AUTH_REQUIRED: { message: '请先登录' },
  E_PROFILE_REQUIRED: { message: '请先完善个人资料' },
  E_PRIVACY_REQUIRED: { message: '请先阅读并同意《隐私保护指引》' },
  E_FORBIDDEN: { message: '无权限访问' },
  E_NOT_FOUND: { message: '内容不存在或已删除' },
  E_TASK_STATE: { message: '任务状态已变化，请刷新后重试' },
  E_DEADLINE_PASSED: { message: '任务已截止' },
  E_RULE_VIOLATION: { message: '不符合任务要求' },
  E_FILE_TYPE: { message: '文件类型不符合要求' },
  E_FILE_SIZE: { message: '文件大小超出限制' },
  E_FILE_NAME: { message: '文件命名不符合要求' },
  E_SUBMIT_INCOMPLETE: { message: '必填项未完成' },
  E_CONFLICT: { message: '已是最新版本' },
  E_RATE_LIMITED: { message: '操作过于频繁，请稍后再试' },
  E_CONTENT_RISK: { message: '内容包含敏感信息，请修改后重试' },
  E_QUOTA: { message: '数据量较大，请分批处理' },
  E_UNKNOWN_ACTION: { message: '不支持的操作' },
  E_ACCOUNT_DISABLED: { message: '账号已停用，请联系管理员' },
  E_INTERNAL: { message: '服务异常，请稍后重试' }
}

const ERR = Object.keys(ERROR_DEFS).reduce((acc, key) => {
  acc[key] = key
  return acc
}, {})

class AppError extends Error {
  constructor(code, message, detail) {
    const def = ERROR_DEFS[code] || ERROR_DEFS.E_INTERNAL
    super(message || def.message)
    this.name = 'AppError'
    this.code = ERROR_DEFS[code] ? code : ERR.E_INTERNAL
    this.detail = detail || null
    this.expected = true
  }
}

function isAppError(err) {
  return !!err && err.expected === true && typeof err.code === 'string'
}

module.exports = { ERROR_DEFS, ERR, AppError, isAppError }
