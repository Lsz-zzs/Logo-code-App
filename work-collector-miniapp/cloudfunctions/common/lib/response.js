'use strict'

const { ERROR_DEFS } = require('./errors')

function newTraceId() {
  return `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
}

function success(data, traceId) {
  return {
    ok: true,
    data: data || {},
    traceId: traceId || newTraceId(),
    serverTime: Date.now()
  }
}

/** 统一失败响应：不吐堆栈，未预期异常一律 E_INTERNAL（AC-L-07） */
function failure(err, traceId) {
  const code = err && err.code && ERROR_DEFS[err.code] ? err.code : 'E_INTERNAL'
  const def = ERROR_DEFS[code]
  const message = code === 'E_INTERNAL' ? def.message : err && err.message ? err.message : def.message
  if (code === 'E_INTERNAL') {
    // 留在云函数日志里供排查，但不返回给客户端
    console.error('[internal-error]', (err && err.stack) || err)
  }
  return {
    ok: false,
    code,
    message,
    detail: (err && err.detail) || null,
    traceId: traceId || newTraceId(),
    serverTime: Date.now()
  }
}

module.exports = { newTraceId, success, failure }
