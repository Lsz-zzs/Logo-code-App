'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const { checkMagic, mimeOfExt, extFromMime, cloudPathOf } = require('../cloudfunctions/common/lib/fileSig')
const fs = require('node:fs')
const path = require('node:path')

function bytes(hex) {
  return Buffer.from(hex.replace(/\s/g, ''), 'hex')
}

test('魔数校验：PDF / PNG / JPG 通过（AC-L-03）', () => {
  assert.equal(checkMagic(bytes('255044462d312e34'), 'pdf'), 'ok')
  assert.equal(checkMagic(bytes('89504e470d0a1a0a'), 'png'), 'ok')
  assert.equal(checkMagic(bytes('ffd8ffe000104a46'), 'jpg'), 'ok')
  assert.equal(checkMagic(bytes('ffd8ffe000104a46'), 'jpeg'), 'ok')
})

test('魔数校验：伪造扩展名被识别为 mismatch', () => {
  // 声明 pdf，实际是 exe（MZ）
  assert.equal(checkMagic(bytes('4d5a900003000000'), 'pdf'), 'mismatch')
  // 声明 png，实际是 jpg
  assert.equal(checkMagic(bytes('ffd8ffe000104a46'), 'png'), 'mismatch')
})

test('魔数校验：doc/xls 与 docx/xlsx 的 OLE 与 ZIP 头', () => {
  assert.equal(checkMagic(bytes('d0cf11e0a1b11ae1'), 'doc'), 'ok')
  assert.equal(checkMagic(bytes('d0cf11e0a1b11ae1'), 'xls'), 'ok')
  assert.equal(checkMagic(bytes('504b030414000000'), 'docx'), 'ok')
  assert.equal(checkMagic(bytes('504b030414000000'), 'xlsx'), 'ok')
  assert.equal(checkMagic(bytes('504b030414000000'), 'doc'), 'mismatch')
})

test('魔数校验：WEBP 需 RIFF + WEBP', () => {
  const valid = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x24, 0, 0, 0]), Buffer.from('WEBP')])
  assert.equal(checkMagic(valid, 'webp'), 'ok')
  const invalid = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x24, 0, 0, 0]), Buffer.from('WAVE')])
  assert.equal(checkMagic(invalid, 'webp'), 'mismatch')
})

test('魔数校验：空文件与未知类型', () => {
  assert.equal(checkMagic(Buffer.alloc(0), 'pdf'), 'mismatch')
  assert.equal(checkMagic(bytes('25504446'), 'exe'), 'unknown')
  assert.equal(checkMagic(null, 'pdf'), 'mismatch')
})

test('MIME 映射', () => {
  assert.equal(mimeOfExt('pdf'), 'application/pdf')
  assert.equal(mimeOfExt('unknown'), 'application/octet-stream')
  assert.equal(extFromMime('image/png'), 'png')
})

test('P1-10 fileId 路径解析：cloud://env.bucket/path → path', () => {
  assert.equal(
    cloudPathOf('cloud://test-1.abc/attachments/test/t1/u1/rule/1-a.pdf'),
    'attachments/test/t1/u1/rule/1-a.pdf'
  )
  assert.equal(cloudPathOf('https://example.com/a.pdf'), '')
  assert.equal(cloudPathOf('cloud://test-1.abc'), '')
  assert.equal(cloudPathOf(''), '')
  assert.equal(cloudPathOf(null), '')
})

test('P1-1/P1-10 结构回归：删除附件升版本、confirmUpload 校验真实路径', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'cloudfunctions/fileSvc/index.js'), 'utf8')
  assert.match(source, /recomputeSubmission\(file\.submissionId, \{ bumpVersion: true \}\)/)
  assert.match(source, /cloudPathOf\(fileId\)/)
  assert.match(source, /actualPath !== String\(ticket\.cloudPath \|\| ''\)/)
})
