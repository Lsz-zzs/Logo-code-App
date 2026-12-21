'use strict'

/** 时间工具：以服务端时间为唯一时间源（AC-G-08），内部统一毫秒时间戳 */
const TZ_OFFSET_MS = 8 * 60 * 60 * 1000

function pad2(n) {
  return n < 10 ? `0${n}` : `${n}`
}

/** 解析 'YYYY-MM-DD HH:mm[:ss]' / 毫秒数 / Date，返回毫秒或 null */
function parseDateTime(input) {
  if (input === null || input === undefined || input === '') return null
  if (typeof input === 'number') return Number.isFinite(input) ? input : null
  if (input instanceof Date) return input.getTime()
  const s = String(input).trim()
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

/** 日期选择器值 'YYYY-MM-DD' 与时间选择器 'HH:mm' */
function splitPickerValue(ms) {
  const text = formatDateTime(ms) || formatDateTime(Date.now())
  const parts = text.split(' ')
  return { date: parts[0], time: parts[1] }
}

function joinPickerValue(date, time) {
  if (!date || !time) return null
  return toMinuteMs(`${date} ${time}`)
}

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

function countdownState(remainingMs) {
  const remain = Number(remainingMs) || 0
  if (remain <= 0) return 'closed'
  if (remain < 10 * 60 * 1000) return 'urgent'
  if (remain <= 60 * 60 * 1000) return 'soon'
  return 'normal'
}

function formatSize(bytes) {
  const n = Number(bytes) || 0
  if (n <= 0) return '0KB'
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)}MB`
  return `${Math.max(1, Math.round(n / 1024))}KB`
}

/** 服务端时间校准：返回 offset = serverTime - Date.now() */
function calcOffset(serverTime) {
  if (!Number.isFinite(serverTime)) return 0
  return serverTime - Date.now()
}

/** 使用 offset 后的“当前服务端时间” */
function serverNow(offset) {
  return Date.now() + (Number(offset) || 0)
}

function isTimeSkewed(offset) {
  return Math.abs(Number(offset) || 0) > 2 * 60 * 1000
}

module.exports = {
  parseDateTime,
  toMinuteMs,
  formatDateTime,
  formatShortDateTime,
  formatDateDigit,
  splitPickerValue,
  joinPickerValue,
  remainingText,
  countdownState,
  formatSize,
  calcOffset,
  serverNow,
  isTimeSkewed
}
