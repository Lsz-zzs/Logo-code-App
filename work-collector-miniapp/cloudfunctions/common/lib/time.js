'use strict'

/**
 * 时间工具：全部以 Asia/Shanghai（UTC+8）展示，内部统一用毫秒时间戳。
 * 不直接使用 new Date('YYYY-MM-DD HH:mm')，避免 iOS/Node 解析差异。
 */
const TZ_OFFSET_MS = 8 * 60 * 60 * 1000

function pad2(n) {
  return n < 10 ? `0${n}` : `${n}`
}

/** 解析 'YYYY-MM-DD HH:mm[:ss]' / Date / 毫秒数 / ISO 字符串，返回毫秒或 null */
function parseDateTime(input) {
  if (input === null || input === undefined || input === '') return null
  if (typeof input === 'number') return Number.isFinite(input) ? input : null
  if (input instanceof Date) {
    const t = input.getTime()
    return Number.isNaN(t) ? null : t
  }
  if (typeof input === 'string') {
    const s = input.trim()
    const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(s)
    if (m) {
      return (
        Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] || 0)) -
        TZ_OFFSET_MS
      )
    }
    const t = Date.parse(s)
    return Number.isNaN(t) ? null : t
  }
  return null
}

/** 精确到分钟（秒与毫秒归零） */
function toMinuteMs(input) {
  const ms = parseDateTime(input)
  if (ms === null) return null
  return Math.floor(ms / 60000) * 60000
}

function formatDateTime(ms) {
  const n = typeof ms === 'number' ? ms : parseDateTime(ms)
  if (n === null || n === undefined) return ''
  const d = new Date(n + TZ_OFFSET_MS)
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(
    d.getUTCMinutes()
  )}`
}

function formatShortDateTime(ms) {
  const n = typeof ms === 'number' ? ms : parseDateTime(ms)
  if (n === null || n === undefined) return ''
  const d = new Date(n + TZ_OFFSET_MS)
  return `${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`
}

function formatDateDigit(ms) {
  const n = typeof ms === 'number' ? ms : parseDateTime(ms)
  if (n === null || n === undefined) return ''
  const d = new Date(n + TZ_OFFSET_MS)
  return `${d.getUTCFullYear()}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}`
}

/** 剩余时间文案：剩 X 天 X 小时 / 剩 X 小时 X 分 / 剩 X 分钟 / 已截止 */
function remainingText(remainingMs) {
  const remain = Number(remainingMs) || 0
  if (remain <= 0) return '已截止'
  const totalMinutes = Math.floor(remain / 60000)
  const days = Math.floor(totalMinutes / (24 * 60))
  const hours = Math.floor((totalMinutes % (24 * 60)) / 60)
  const minutes = totalMinutes % 60
  if (days > 0) return `剩 ${days} 天 ${hours} 小时`
  if (hours > 0) return `剩 ${hours} 小时 ${minutes} 分`
  return `剩 ${Math.max(minutes, 1)} 分钟`
}

/** 倒计时视觉分档：normal / soon(≤60min) / urgent(<10min) / closed */
function countdownState(remainingMs) {
  const remain = Number(remainingMs) || 0
  if (remain <= 0) return 'closed'
  if (remain < 10 * 60 * 1000) return 'urgent'
  if (remain <= 60 * 60 * 1000) return 'soon'
  return 'normal'
}

/** 1.2MB / 820KB */
function formatSize(bytes) {
  const n = Number(bytes) || 0
  if (n <= 0) return '0KB'
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)}MB`
  return `${Math.max(1, Math.round(n / 1024))}KB`
}

function formatMegabytes(bytes) {
  const n = Number(bytes) || 0
  return (n / 1024 / 1024).toFixed(1)
}

/** 设备时间偏差是否超过 2 分钟（AC-G-08） */
function isTimeSkewed(serverTime, localTime) {
  if (!Number.isFinite(serverTime) || !Number.isFinite(localTime)) return false
  return Math.abs(serverTime - localTime) > 2 * 60 * 1000
}

module.exports = {
  TZ_OFFSET_MS,
  parseDateTime,
  toMinuteMs,
  formatDateTime,
  formatShortDateTime,
  formatDateDigit,
  remainingText,
  countdownState,
  formatSize,
  formatMegabytes,
  isTimeSkewed
}
