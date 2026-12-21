'use strict'

const { FILE_TYPES, LIMITS } = require('./constants')
const time = require('./time')

function normalizeExt(fileName) {
  const name = String(fileName || '')
  const idx = name.lastIndexOf('.')
  if (idx <= 0 || idx === name.length - 1) return ''
  return name.slice(idx + 1).toLowerCase()
}

function baseName(fileName) {
  const name = String(fileName || '')
  const idx = name.lastIndexOf('.')
  return idx > 0 ? name.slice(0, idx) : name
}

function acceptExtOf(fileType) {
  const def = FILE_TYPES[fileType]
  return def ? def.acceptExt.slice() : []
}

function isImage(ext) {
  return ['jpg', 'jpeg', 'png', 'webp'].indexOf(String(ext || '').toLowerCase()) >= 0
}

function expandTemplate(template, user) {
  const u = user || {}
  return String(template || '')
    .replace(/\{姓名\}/g, u.name || '')
    .replace(/\{学号\}/g, u.studentNo || '')
    .replace(/\{部门\}/g, u.dept || '')
    .replace(/\{日期\}/g, time.formatDateDigit(Date.now()))
}

function buildNamingExample(naming, user, ext) {
  if (!naming) return ''
  const suffix = ext ? `.${String(ext).replace(/^\./, '')}` : ''
  if (naming.mode === 'template') return `${expandTemplate(naming.template, user)}${suffix}`
  if (naming.mode === 'regex') return naming.example || ''
  return ''
}

function validateNaming(fileName, naming, user) {
  if (!naming || naming.mode === 'none' || (!naming.template && !naming.regex)) return { ok: true }
  const ext = normalizeExt(fileName)
  const example = buildNamingExample(naming, user, ext)
  if (naming.mode === 'template') {
    if (/\{学号\}/.test(naming.template) && !(user && user.studentNo)) {
      return { ok: false, code: 'E_PROFILE_REQUIRED', message: '请先在个人资料补充学号' }
    }
    const expanded = expandTemplate(naming.template, user)
    if (!expanded) return { ok: true }
    const base = baseName(fileName)
    const prefixOk = base.indexOf(expanded) === 0
    const suffixOk = naming.position === 'both' && base.endsWith(expanded)
    if (prefixOk || suffixOk) return { ok: true }
    return { ok: false, code: 'E_FILE_NAME', message: `命名不符合要求，请使用：${example}` }
  }
  if (naming.mode === 'regex') {
    let re = null
    try {
      re = new RegExp(naming.regex, 'i')
    } catch (e) {
      return { ok: false, code: 'E_FILE_NAME', message: '命名规则配置有误，请联系管理员' }
    }
    if (re.test(fileName)) return { ok: true }
    return { ok: false, code: 'E_FILE_NAME', message: `命名不符合要求，请使用：${example || '符合管理员要求'}` }
  }
  return { ok: true }
}

/**
 * 客户端预校验（体验层）：类型 → 大小 → 数量 → 命名。
 * 返回 {ok, code, message}
 */
function validateClientFile(options) {
  const { file, rule, user, activeCount, totalCount } = options || {}
  if (!file || !rule) return { ok: false, message: '文件信息不完整' }
  const ext = normalizeExt(file.name)
  const accept = acceptExtOf(rule.fileType)
  if (accept.indexOf(ext) < 0) {
    return { ok: false, code: 'E_FILE_TYPE', message: `仅支持 ${accept.join('/')}` }
  }
  const limit = Number(rule.maxSizeMB) || LIMITS.maxFileSizeMB
  const size = Number(file.size) || 0
  if (size <= 0) return { ok: false, code: 'E_FILE_TYPE', message: '文件不合法，请重新选择' }
  if (size > limit * 1024 * 1024) {
    return {
      ok: false,
      code: 'E_FILE_SIZE',
      message: `单个文件不能超过 ${limit}MB，当前 ${(size / 1024 / 1024).toFixed(1)}MB`
    }
  }
  if ((Number(activeCount) || 0) >= (Number(rule.maxCount) || 0)) {
    return {
      ok: false,
      code: 'E_RULE_VIOLATION',
      message: `该分组最多 ${rule.maxCount} 个文件，已上传 ${activeCount} 个`
    }
  }
  if ((Number(totalCount) || 0) >= LIMITS.maxFilesPerTask) {
    return { ok: false, code: 'E_RULE_VIOLATION', message: `单个任务最多 ${LIMITS.maxFilesPerTask} 个文件` }
  }
  return validateNaming(file.name, rule.naming, user)
}

function toast(title) {
  wx.showToast({ title: String(title || '').slice(0, 40), icon: 'none', duration: 2500 })
}

function getTempUrl(fileId) {
  return new Promise((resolve, reject) => {
    wx.cloud.getTempFileURL({
      fileList: [fileId],
      success(res) {
        const item = res.fileList && res.fileList[0]
        if (item && item.tempFileURL) resolve(item.tempFileURL)
        else reject(new Error('文件不可访问'))
      },
      fail: reject
    })
  })
}

/** 通用打开：图片预览，文档下载后 openDocument */
function openUrl(url, ext) {
  const type = String(ext || '').toLowerCase()
  if (isImage(type)) {
    wx.previewImage({ urls: [url], current: url })
    return
  }
  wx.showLoading({ title: '正在打开', mask: true })
  wx.downloadFile({
    url,
    success(res) {
      wx.hideLoading()
      if (res.statusCode !== 200) {
        toast('下载失败，请稍后重试')
        return
      }
      wx.openDocument({
        filePath: res.tempFilePath,
        fileType: type,
        showMenu: true,
        fail() {
          toast('该格式无法预览，请下载后打开')
        }
      })
    },
    fail() {
      wx.hideLoading()
      toast('下载失败，请检查网络')
    }
  })
}

/** 打开附件：先由云存储换临时链接，再按类型预览 */
async function openFile(file) {
  try {
    const url = await getTempUrl(file.fileId)
    openUrl(url, file.ext || normalizeExt(file.fileName))
  } catch (err) {
    toast('文件不可访问，请稍后重试')
  }
}

function copyText(text) {
  wx.setClipboardData({
    data: String(text || ''),
    success() {
      wx.showToast({ title: '已复制', icon: 'success' })
    }
  })
}

module.exports = {
  normalizeExt,
  baseName,
  acceptExtOf,
  isImage,
  expandTemplate,
  buildNamingExample,
  validateNaming,
  validateClientFile,
  openFile,
  openUrl,
  copyText,
  toast
}
