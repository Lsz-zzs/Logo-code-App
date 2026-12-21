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

test('P1-6 结构回归：管理员列表/导出过滤待审图片，复核通道可见并升版本', () => {
  const fileSvc = fs.readFileSync(path.join(ROOT, 'cloudfunctions/fileSvc/index.js'), 'utf8')
  assert.match(fileSvc, /C\.isMediaHidden\(file\)/)
  assert.match(fileSvc, /purpose === 'media_review'/)
  assert.match(fileSvc, /imgSecCheck/)
  assert.match(fileSvc, /mediaCheckAsync/)
  assert.equal(
    (fileSvc.match(/recomputeSubmission\(file\.submissionId, \{ bumpVersion: true \}\)/g) || []).length,
    2,
    '删除与下架都必须升版本'
  )
  const admin = fs.readFileSync(path.join(ROOT, 'cloudfunctions/taskAdmin/index.js'), 'utf8')
  assert.match(admin, /C\.isMediaHidden\(file\)/)
  const exporter = fs.readFileSync(path.join(ROOT, 'cloudfunctions/exportSvc/index.js'), 'utf8')
  assert.match(exporter, /C\.isMediaHidden\(file\)/)
  const page = fs.readFileSync(path.join(ROOT, 'miniprogram/pages/admin/task-stats/index.js'), 'utf8')
  assert.match(page, /previewMedia/)
  assert.match(page, /'media_review'/)
})
