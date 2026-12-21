'use strict'

/**
 * 文件魔数校验（架构 5.3 / A5）。输入为文件头字节（Uint8Array 或 Buffer）。
 * 返回 'ok' | 'mismatch' | 'unknown'
 */
const MAGIC = {
  jpg: ['ffd8ff'],
  jpeg: ['ffd8ff'],
  png: ['89504e47'],
  pdf: ['25504446'],
  doc: ['d0cf11e0'],
  xls: ['d0cf11e0'],
  docx: ['504b0304'],
  xlsx: ['504b0304'],
  webp: ['52494646'] // RIFF，还需在 offset 8 处校验 WEBP
}

const MIME_BY_EXT = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
}

function toBytes(input) {
  if (!input) return []
  if (Buffer.isBuffer(input)) return input
  if (input instanceof Uint8Array) return Buffer.from(input)
  if (Array.isArray(input)) return Buffer.from(input)
  return []
}

function toHex(bytes) {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

function asciiAt(buffer, offset, length) {
  if (buffer.length < offset + length) return ''
  return buffer.slice(offset, offset + length).toString('ascii')
}

function checkMagic(input, ext) {
  const buffer = toBytes(input)
  const key = String(ext || '').toLowerCase()
  if (buffer.length === 0) return 'mismatch'
  const prefixes = MAGIC[key]
  if (!prefixes) return 'unknown'
  const hex = toHex(buffer.slice(0, 8))
  const matched = prefixes.some((prefix) => hex.indexOf(prefix) === 0)
  if (!matched) return 'mismatch'
  if (key === 'webp' && buffer.length >= 12 && asciiAt(buffer, 8, 4) !== 'WEBP') {
    return 'mismatch'
  }
  return 'ok'
}

function mimeOfExt(ext) {
  return MIME_BY_EXT[String(ext || '').toLowerCase()] || 'application/octet-stream'
}

/** 由 MIME 反推扩展名（服务端仅作交叉校验，最终以扩展名为准） */
function extFromMime(mime) {
  const value = String(mime || '').toLowerCase()
  const found = Object.keys(MIME_BY_EXT).find((key) => MIME_BY_EXT[key] === value)
  return found || ''
}

/**
 * cloud://env.bucket/path → path（P1-10：confirmUpload 校验客户端回传 fileId 的真实路径与票据一致）
 * 非 cloud:// 或缺少路径分隔符时返回空串，调用方按不合法处理。
 */
function cloudPathOf(fileId) {
  const text = String(fileId || '')
  if (text.indexOf('cloud://') !== 0) return ''
  const index = text.indexOf('/', 'cloud://'.length)
  return index >= 0 ? text.slice(index + 1) : ''
}

const IMAGE_EXTS = ['jpg', 'jpeg', 'png', 'webp']

function isImageExt(ext) {
  return IMAGE_EXTS.indexOf(String(ext || '').toLowerCase()) >= 0
}

/**
 * P1-6 图片内容安全可见性：同步/异步检测未通过的图片（pending/unknown/缺失）
 * 不得对管理员列表与导出可见，只允许上传者本人与“复核”通道查看。
 */
function isMediaHidden(file) {
  if (!file) return true
  if (!isImageExt(file.ext)) return false
  const state = file.mediaCheck
  return state !== 'pass' && state !== 'rejected'
}

module.exports = {
  MAGIC,
  MIME_BY_EXT,
  checkMagic,
  mimeOfExt,
  extFromMime,
  toHex,
  cloudPathOf,
  isImageExt,
  isMediaHidden
}
