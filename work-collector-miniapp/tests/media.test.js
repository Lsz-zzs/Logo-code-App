'use strict'

/**
 * P1-6 图片内容安全可见性：未通过检测（pending/unknown）的图片
 * 不得进入管理员列表、导出与普通下载通道，只能上传者本人或复核通道查看。
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const { isImageExt, isMediaHidden } = require('../cloudfunctions/common/lib/fileSig')

const ROOT = path.join(__dirname, '..')

test('图片类型识别', () => {
  assert.equal(isImageExt('jpg'), true)
  assert.equal(isImageExt('JPEG'), true)
  assert.equal(isImageExt('png'), true)
  assert.equal(isImageExt('webp'), true)
  assert.equal(isImageExt('pdf'), false)
  assert.equal(isImageExt(''), false)
})

test('P1-6 可见性：pending/unknown/缺失 的图片隐藏，pass 可见，非图片不隐藏', () => {
  assert.equal(isMediaHidden({ ext: 'jpg', mediaCheck: 'pending' }), true)
  assert.equal(isMediaHidden({ ext: 'png', mediaCheck: 'unknown' }), true)
  assert.equal(isMediaHidden({ ext: 'jpeg', mediaCheck: undefined }), true)
  assert.equal(isMediaHidden({ ext: 'jpg', mediaCheck: 'pass' }), false)
  assert.equal(isMediaHidden({ ext: 'jpg', mediaCheck: 'rejected' }), false)
  assert.equal(isMediaHidden({ ext: 'pdf', mediaCheck: 'pending' }), false)
})

test('P1-6/P1-A 结构回归：待审图片走复核通道，详情/导出不再静默丢行', () => {
  const fileSvc = fs.readFileSync(path.join(ROOT, 'cloudfunctions/fileSvc/index.js'), 'utf8')
  // Y4：他人视角仍不可见；上传者本人与复核通道可见
  assert.match(fileSvc, /C\.isReviewNeeded\(file\)/)
  assert.match(fileSvc, /C\.decorateFile\(file\)/)
  assert.match(fileSvc, /purpose === 'media_review'/)
  assert.match(fileSvc, /imgSecCheck/)
  assert.match(fileSvc, /mediaCheckAsync/)
  assert.equal(
    (fileSvc.match(/recomputeSubmission\(file\.submissionId, \{ bumpVersion: true \}\)/g) || []).length,
    2,
    '删除与下架都必须升版本'
  )
  // P1-A：管理员详情显示占位并计数，导出保留待审核行
  const admin = fs.readFileSync(path.join(ROOT, 'cloudfunctions/taskAdmin/index.js'), 'utf8')
  assert.match(admin, /C\.buildSubmissionFilesView/)
  assert.match(admin, /C\.decorateFile\(file\)/)
  assert.ok(!/\.filter\(\(file\) => !C\.isMediaHidden\(file\)\)/.test(admin), '详情不得过滤待审核图片')
  const exporter = fs.readFileSync(path.join(ROOT, 'cloudfunctions/exportSvc/index.js'), 'utf8')
  assert.ok(!/C\.isMediaHidden\(file\)/.test(exporter), '导出不得过滤待审核图片')
  const rows = fs.readFileSync(path.join(ROOT, 'cloudfunctions/common/lib/exportRows.js'), 'utf8')
  assert.match(rows, /exportFileSuffix/)
  const page = fs.readFileSync(path.join(ROOT, 'miniprogram/pages/admin/task-stats/index.js'), 'utf8')
  assert.match(page, /previewMedia/)
  assert.match(page, /'media_review'/)
})
