'use strict'

const { COLLECTIONS } = require('./constants')
const { formatDateTime } = require('./time')

/**
 * 订阅消息（尽力通道）。模板 ID 未配置（占位）时安全跳过并记录原因，
 * 不抛异常、不阻断站内消息（验收裁决：无真实模板 ID 时安全跳过并记录）。
 */
function getTemplate(config, key) {
  const templates = (config && config.subscribeTemplates) || {}
  const tpl = templates[key]
  if (!tpl || !tpl.templateId || /^PLACEHOLDER/i.test(tpl.templateId)) return null
  return tpl
}

function buildData(task, submission, templateKey) {
  // 字段 key 由真实模板决定，这里给出一组可映射的通用键，上线前按模板改写
  return {
    thing1: { value: clip(task.title, 20) },
    time2: { value: formatDateTime(task.deadlineMs) },
    thing3: {
      value: clip(
        templateKey === 'revision'
          ? submission && submission.reviewNote
            ? submission.reviewNote
            : '材料已退回，请修改后重新提交'
          : '请尽快提交材料，截止前可修改',
        20
      )
    }
  }
}

function clip(text, max) {
  const value = String(text || '')
  return value.length > max ? value.slice(0, max) : value
}

/**
 * 发送订阅消息。
 * 返回 { ok, skipped, errorCode, errorMsg }
 */
async function sendSubscribe(options) {
  const { cloud, openid, config, templateKey, task, submission } = options || {}
  const tpl = getTemplate(config, templateKey)
  if (!tpl) {
    return { ok: false, skipped: true, errorCode: 'E_TEMPLATE_MISSING', errorMsg: '订阅消息模板未配置' }
  }
  const page = `${tpl.page || 'pages/user/task-detail/index'}?taskId=${task._id}`
  try {
    const res = await cloud.openapi.subscribeMessage.send({
      touser: openid,
      templateId: tpl.templateId,
      page,
      miniprogramState: options.miniprogramState || 'formal',
      lang: 'zh_CN',
      data: buildData(task, submission, templateKey)
    })
    return { ok: true, skipped: false, errorCode: '', errorMsg: '', result: res }
  } catch (err) {
    const errorCode = String((err && (err.errCode || err.errcode)) || '')
    const errorMsg = (err && (err.errMsg || err.message)) || '发送失败'
    if (errorCode === '43101' || /43101/.test(errorMsg)) {
      return { ok: false, skipped: true, errorCode: '43101', errorMsg: '用户未订阅或次数已用完' }
    }
    return { ok: false, skipped: false, errorCode, errorMsg }
  }
}

/** 写提醒日志：以幂等键为 _id，插入冲突即视为已处理 */
async function writeReminderLog(db, entry) {
  const now = Date.now()
  const data = {
    _id: entry.idempotencyKey,
    taskId: entry.taskId,
    userId: entry.userId,
    type: entry.type,
    offsetMinutes: Number.isFinite(entry.offsetMinutes) ? entry.offsetMinutes : null,
    channel: entry.channel,
    status: entry.status,
    errorCode: entry.errorCode || '',
    errorMsg: entry.errorMsg || '',
    operatorId: entry.operatorId || '',
    batchId: entry.batchId || '',
    idempotencyKey: entry.idempotencyKey,
    createdAt: new Date(now),
    createdAtMs: now
  }
  try {
    await db.collection(COLLECTIONS.REMINDER_LOGS).add({ data })
    return true
  } catch (err) {
    if (String(err && err.message).match(/duplicate|already exist|-502001/i)) return false
    console.error('[reminder-log] 写入失败', err && err.message)
    return false
  }
}

module.exports = { getTemplate, sendSubscribe, writeReminderLog, buildData }
