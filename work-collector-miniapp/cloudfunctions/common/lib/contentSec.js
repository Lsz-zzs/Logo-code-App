'use strict'

const { AppError, ERR } = require('./errors')

/**
 * 文本内容安全（security.msgSecCheck）。
 * 能力未开通/调用异常时降级放行并记录 degraded，避免阻断主流程（架构 5.4 / R4）。
 */
async function checkText(options) {
  const { cloud, openid, content, scene, enabled } = options || {}
  if (enabled === false) return { ok: true, degraded: true, reason: 'disabled' }
  const text = String(content || '').trim()
  if (!text) return { ok: true }
  if (!cloud || !cloud.openapi || !cloud.openapi.security) {
    return { ok: true, degraded: true, reason: 'api_unavailable' }
  }
  try {
    const res = await cloud.openapi.security.msgSecCheck({
      openid,
      scene: scene || 2,
      version: 2,
      content: text
    })
    const result = (res && res.result) || {}
    if (result.suggest === 'risky' || result.errCode === 87014) {
      return { ok: false, code: ERR.E_CONTENT_RISK, message: '内容包含敏感信息，请修改后重试' }
    }
    return { ok: true, label: result.label || 100 }
  } catch (err) {
    const msg = (err && (err.errMsg || err.message)) || ''
    if (/87014|risky/i.test(msg)) {
      return { ok: false, code: ERR.E_CONTENT_RISK, message: '内容包含敏感信息，请修改后重试' }
    }
    console.warn('[content-sec] 调用异常，降级放行：', msg)
    return { ok: true, degraded: true, reason: msg }
  }
}

async function assertTextSafe(options) {
  const result = await checkText(options)
  if (!result.ok) throw new AppError(result.code, result.message)
  return result
}

module.exports = { checkText, assertTextSafe }
