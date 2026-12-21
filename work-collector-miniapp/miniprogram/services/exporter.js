'use strict'

const cloud = require('./cloud')

function create(taskId, format) {
  return cloud.call('exportSvc', 'create', { taskId, format: format || 'xlsx' })
}

function get(exportId) {
  return cloud.call('exportSvc', 'get', { exportId }, { silent: true })
}

function list(taskId) {
  return cloud.call('exportSvc', 'list', { taskId })
}

function fileUrl(exportId) {
  return cloud.call('exportSvc', 'fileUrl', { exportId })
}

/** 轮询导出状态：1s × 最多 60 次 */
function poll(exportId, onTick) {
  return new Promise((resolve, reject) => {
    let times = 0
    const tick = () => {
      times += 1
      get(exportId)
        .then((data) => {
          if (typeof onTick === 'function') onTick(data, times)
          if (data.status === 'done' || data.status === 'failed' || data.status === 'expired') {
            resolve(data)
            return
          }
          if (times >= 60) {
            reject({ code: 'E_TIMEOUT', message: '导出超时，请重试或改用 csv' })
            return
          }
          setTimeout(tick, 1000)
        })
        .catch(reject)
    }
    tick()
  })
}

/** 下载并打开 / 转发导出文件 */
function download(exportId) {
  return fileUrl(exportId).then(
    (data) =>
      new Promise((resolve, reject) => {
        wx.downloadFile({
          url: data.url,
          success(res) {
            if (res.statusCode === 200) resolve({ tempFilePath: res.tempFilePath, fileName: data.fileName })
            else reject({ code: 'E_NETWORK', message: '下载失败，请重试' })
          },
          fail() {
            reject({ code: 'E_NETWORK', message: '下载失败，请重试' })
          }
        })
      })
  )
}

module.exports = { create, get, list, fileUrl, poll, download }
