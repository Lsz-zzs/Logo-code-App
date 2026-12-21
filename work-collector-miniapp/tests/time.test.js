'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const {
  parseDateTime,
  toMinuteMs,
  formatDateTime,
  formatShortDateTime,
  formatDateDigit,
  remainingText,
  countdownState,
  formatSize,
  isTimeSkewed
} = require('../cloudfunctions/common/lib/time')

test('解析 "YYYY-MM-DD HH:mm" 为 Asia/Shanghai 时间', () => {
  const ms = parseDateTime('2026-12-24 18:00')
  assert.equal(formatDateTime(ms), '2026-12-24 18:00')
  assert.equal(ms, Date.UTC(2026, 11, 24, 10, 0, 0))
})

test('非法时间返回 null，不抛异常', () => {
  assert.equal(parseDateTime(''), null)
  assert.equal(parseDateTime('abc'), null)
  assert.equal(parseDateTime(undefined), null)
})

test('精确到分钟：秒与毫秒归零', () => {
  const ms = toMinuteMs('2026-12-24 18:00:59')
  assert.equal(formatDateTime(ms), '2026-12-24 18:00')
  assert.equal(ms % 60000, 0)
})

test('格式化：短时间与日期数字', () => {
  const ms = parseDateTime('2026-12-24 18:00')
  assert.equal(formatShortDateTime(ms), '12-24 18:00')
  assert.equal(formatDateDigit(ms), '20261224')
  assert.equal(formatDateTime(null), '')
})

test('倒计时文案（需求 4.5 / 设计 3.2）', () => {
  const hour = 3600 * 1000
  assert.equal(remainingText(2 * 24 * hour + 3 * hour), '剩 2 天 3 小时')
  assert.equal(remainingText(6 * hour + 20 * 60 * 1000), '剩 6 小时 20 分')
  assert.equal(remainingText(35 * 60 * 1000), '剩 35 分钟')
  assert.equal(remainingText(0), '已截止')
  assert.equal(remainingText(-1000), '已截止')
})

test('倒计时分档：normal / soon / urgent / closed', () => {
  const hour = 3600 * 1000
  assert.equal(countdownState(2 * hour), 'normal')
  assert.equal(countdownState(59 * 60 * 1000), 'soon')
  assert.equal(countdownState(9 * 60 * 1000), 'urgent')
  assert.equal(countdownState(0), 'closed')
})

test('文件大小格式化', () => {
  assert.equal(formatSize(1.2 * 1024 * 1024), '1.2MB')
  assert.equal(formatSize(820 * 1024), '820KB')
  assert.equal(formatSize(0), '0KB')
})

test('设备时间偏差 > 2 分钟才提示（AC-G-08）', () => {
  const now = Date.now()
  assert.equal(isTimeSkewed(now + 60 * 1000, now), false)
  assert.equal(isTimeSkewed(now + 3 * 60 * 1000, now), true)
})
