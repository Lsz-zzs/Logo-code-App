'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const common = require('../cloudfunctions/common/lib/constants')
const mp = require('../miniprogram/utils/constants')

test('双端 FILE_TYPES 同源：类型、标签、扩展名、默认值一致', () => {
  assert.deepEqual(Object.keys(mp.FILE_TYPES), Object.keys(common.FILE_TYPES))
  common.FILE_TYPE_KEYS.forEach((key) => {
    assert.equal(mp.FILE_TYPES[key].label, common.FILE_TYPES[key].label)
    assert.deepEqual(mp.FILE_TYPES[key].acceptExt, common.FILE_TYPES[key].acceptExt)
    assert.equal(mp.FILE_TYPES[key].defaultMaxCount, common.FILE_TYPES[key].defaultMaxCount)
    assert.equal(mp.FILE_TYPES[key].defaultMaxSizeMB, common.FILE_TYPES[key].defaultMaxSizeMB)
  })
})

test('双端 LIMITS 关键值一致', () => {
  ;[
    'titleMaxLength',
    'descriptionMaxLength',
    'ruleLabelMaxLength',
    'maxFilesPerTask',
    'maxParticipants',
    'maxExportRows',
    'maxReminders',
    'minReminderMinutes',
    'maxFileSizeMB',
    'urgeMaxUsers'
  ].forEach((key) => {
    assert.equal(mp.LIMITS[key], common.LIMITS[key], `${key} 不一致`)
  })
})

test('双端状态标签逐字一致（C-05）', () => {
  assert.deepEqual(mp.SUBMISSION_STATUS_LABELS, common.SUBMISSION_STATUS_LABELS)
  assert.equal(mp.SUBMISSION_STATUS_LABELS.submitted_locked, '已提交（已截止）')
  assert.equal(mp.SUBMISSION_STATUS_LABELS.overdue, '已截止（未交）')
  assert.equal(mp.SUBMISSION_STATUS_LABELS.revision_expired, '已截止（待修改超期）')
})

test('用户端四个 Tab 与云函数一致，submitted_locked 归“已截止”', () => {
  assert.deepEqual(
    mp.USER_TABS.map((item) => ({ key: item.key, label: item.label, statuses: item.statuses })),
    common.USER_TABS.map((item) => ({ key: item.key, label: item.label, statuses: item.statuses }))
  )
  const closed = mp.USER_TABS.find((item) => item.key === 'closed')
  assert.deepEqual(closed.statuses, ['submitted_locked', 'overdue', 'revision_expired'])
})

test('消息筛选与任务筛选一致', () => {
  assert.deepEqual(
    mp.MESSAGE_FILTERS.map((item) => item.key),
    common.MESSAGE_FILTERS.map((item) => item.key)
  )
  assert.deepEqual(
    mp.ADMIN_TASK_FILTERS.map((item) => item.key),
    common.ADMIN_TASK_FILTERS.map((item) => item.key)
  )
})
