'use strict'

const crypto = require('crypto')
const { COLLECTIONS, MESSAGE_TYPES, LIMITS } = require('./constants')
const { formatDateTime } = require('./time')

/** P2-4/Y3：同一 userId+bizKey 生成确定性 _id，依赖主键唯一实现原子去重（并发也不会重复） */
function messageIdOf(userId, bizKey) {
  const digest = crypto.createHash('sha1').update(`${userId}|${bizKey}`).digest('hex')
  return `m_${digest.slice(0, 30)}`
}

function clip(text, max) {
  const value = String(text || '')
  return value.length > max ? value.slice(0, max) : value
}

/** 站内消息文案（逐条对齐设计 2.12 / 6 章） */
function buildTaskPublishedMessage(task) {
  return {
    type: MESSAGE_TYPES.TASK_PUBLISHED,
    title: clip(`新任务：${task.title}`, LIMITS.messageTitleMaxLength),
    content: clip(`截止 ${formatDateTime(task.deadlineMs)}，请按要求提交材料。`, LIMITS.messageContentMaxLength)
  }
}

function buildReminderMessage(task, offsetMinutes) {
  const label = offsetMinutes >= 1440 ? `${Math.round(offsetMinutes / 1440)} 天` : `${offsetMinutes} 分钟`
  return {
    type: MESSAGE_TYPES.REMINDER,
    title: '任务即将截止',
    content: clip(`「${task.title}」将于 ${formatDateTime(task.deadlineMs)} 截止，还剩约 ${label}，请尽快提交。`, LIMITS.messageContentMaxLength)
  }
}

function buildUrgeMessage(task, submission) {
  const extra =
    submission && submission.status === 'need_revision'
      ? `退回原因：${submission.reviewNote || '请按管理员要求修改'}；修改截止 ${formatDateTime(submission.revisionDeadlineMs)}。`
      : `截止 ${formatDateTime(task.deadlineMs)}，请尽快提交。`
  return {
    type: MESSAGE_TYPES.URGE,
    title: clip(`催办：${task.title}`, LIMITS.messageTitleMaxLength),
    content: clip(extra, LIMITS.messageContentMaxLength)
  }
}

function buildRevisionMessage(task, submission) {
  return {
    type: MESSAGE_TYPES.REVISION,
    title: '你有一条材料被退回',
    content: clip(
      `「${task.title}」${submission.reviewNote || ''}；请在 ${formatDateTime(submission.revisionDeadlineMs)} 前重新提交。`,
      LIMITS.messageContentMaxLength
    )
  }
}

function buildTaskClosedMessage(task) {
  return {
    type: MESSAGE_TYPES.TASK_CLOSED,
    title: clip(`任务已截止：${task.title}`, LIMITS.messageTitleMaxLength),
    content: clip(`该任务已于 ${formatDateTime(task.deadlineMs)} 截止，如需补交请联系管理员。`, LIMITS.messageContentMaxLength)
  }
}

function buildTaskChangedMessage(task, reason) {
  return {
    type: MESSAGE_TYPES.TASK_CHANGED,
    title: clip(`任务信息有更新：${task.title}`, LIMITS.messageTitleMaxLength),
    content: clip(reason || `截止时间调整为 ${formatDateTime(task.deadlineMs)}。`, LIMITS.messageContentMaxLength)
  }
}

/**
 * 写站内消息（必达通道）。bizKey 存在时先查重，避免同一提醒重复写消息。
 * 返回 true 表示新写入，false 表示已存在。
 */
async function writeMessage(db, message) {
  const now = Date.now()
  const bizKey = message.bizKey || ''
  if (bizKey) {
    try {
      const exists = await db
        .collection(COLLECTIONS.MESSAGES)
        .where({ userId: message.userId, bizKey })
        .limit(1)
        .get()
      if (exists.data && exists.data.length) return false
    } catch (err) {
      // 查询失败时继续写入，宁多一条不丢一条
    }
  }
  const data = {
    userId: message.userId,
    type: message.type,
    taskId: message.taskId || '',
    taskTitle: message.taskTitle || '',
    title: clip(message.title, LIMITS.messageTitleMaxLength),
    content: clip(message.content, LIMITS.messageContentMaxLength),
    readAt: null,
    readAtMs: null,
    bizKey,
    createdAt: new Date(now),
    createdAtMs: now
  }
  if (bizKey) data._id = messageIdOf(message.userId, bizKey)
  try {
    await db.collection(COLLECTIONS.MESSAGES).add({ data })
    return true
  } catch (err) {
    // 并发写入时主键冲突：说明另一路已写入，视为已存在
    if (bizKey) {
      try {
        const exists = await db
          .collection(COLLECTIONS.MESSAGES)
          .where({ userId: message.userId, bizKey })
          .limit(1)
          .get()
        if (exists.data && exists.data.length) return false
      } catch (e) {
        // 查询也失败时按失败抛出，交由调用方重试
      }
    }
    throw err
  }
}

async function unreadCount(db, userId) {
  try {
    const res = await db
      .collection(COLLECTIONS.MESSAGES)
      .where({ userId, readAtMs: null })
      .count()
    return (res && res.total) || 0
  } catch (err) {
    return 0
  }
}

module.exports = {
  buildTaskPublishedMessage,
  buildReminderMessage,
  buildUrgeMessage,
  buildRevisionMessage,
  buildTaskClosedMessage,
  buildTaskChangedMessage,
  writeMessage,
  unreadCount,
  messageIdOf
}
