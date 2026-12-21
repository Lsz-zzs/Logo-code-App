'use strict'

/**
 * 云函数 scheduler：定时触发器
 * - closeTasks（5 分钟）：截止置位 + 写 task_closed 站内消息（必发）
 * - scanReminders（10 分钟）：阈值提醒（订阅尽力 + 站内必达 + 幂等）
 * - dailyMaintenance（每日 03:10）：超时票据清理、过期导出清理、统计对账
 * 非 Timer 来源一律拒绝（架构 5.2）。
 */
const cloud = require('wx-server-sdk')
const C = require('@collector/common')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command
const $ = db.command.aggregate
const COLL = C.COLLECTIONS

/* ---------------------- P1-C：截止通知（预算 + 断点续跑） ---------------------- */

const CLOSE_NOTIFY_BUDGET_MS = 15000
const CLOSE_TASKS_PER_RUN = 10
const CLOSE_NOTIFY_PAGE_SIZE = 100
const CLOSE_NOTIFY_LEASE_MS = 60000

function closedBizKey(task) {
  // P2-4：重新开启后再次关闭会递增 closeEpoch，用户可收到新的截止通知
  return `task_closed:${task._id}:e${task.closeEpoch || 1}`
}

async function sendClosedBatch(task, rows) {
  const message = C.buildTaskClosedMessage(task)
  const bizKey = closedBizKey(task)
  let added = 0
  for (const group of C.chunk(rows, 20)) {
    // eslint-disable-next-line no-await-in-loop
    const results = await Promise.all(
      group.map((row) =>
        C.writeMessage(db, {
          userId: row.userId,
          type: message.type,
          taskId: task._id,
          taskTitle: task.title,
          title: message.title,
          content: message.content,
          // 幂等键带 closeEpoch：同一轮关闭只发一条，重开再关闭可再发
          bizKey
        })
      )
    )
    added += results.filter(Boolean).length
  }
  return added
}

/** Y3：事务内抢占任务租约；runner 使用每次调用唯一的 invocationId，同一 runner 并发也互斥 */
async function acquireNotifyLease(taskId, invocationId) {
  try {
    return await db.runTransaction(async (transaction) => {
      const doc = await transaction.collection(COLL.TASKS).doc(taskId).get()
      const task = (doc && doc.data) || null
      if (!task) return null
      const now = Date.now()
      if (!C.canAcquireLease(task, now, invocationId)) return null
      const leaseUntil = now + CLOSE_NOTIFY_LEASE_MS
      await transaction.collection(COLL.TASKS).doc(taskId).update({
        data: {
          closedNotifyLeaseUntilMs: leaseUntil,
          closedNotifyRunner: invocationId,
          updatedAt: new Date(now),
          updatedAtMs: now
        }
      })
      return Object.assign({}, task, { closedNotifyRunner: invocationId, closedNotifyLeaseUntilMs: leaseUntil })
    })
  } catch (err) {
    console.warn('[scheduler] 截止通知租约抢占失败', taskId, err && err.message)
    return null
  }
}

/** 只允许当前 invocationId 写回，避免过期 runner 覆盖游标/完成态 */
async function updateOwnedTask(taskId, invocationId, data) {
  const res = await db.collection(COLL.TASKS).where({ _id: taskId, closedNotifyRunner: invocationId }).update({ data })
  return (res && res.stats && res.stats.updated) || 0
}

/** 单个任务的续跑广播：从 task.closedNotifyCursor 开始，按预算推进并持久化 */
async function notifyClosedTask(task, deadline, invocationId) {
  const result = await C.drainBroadcast({
    cursor: task.closedNotifyCursor || null,
    pageSize: CLOSE_NOTIFY_PAGE_SIZE,
    deadline,
    cursorField: 'updatedAtMs',
    fetchPage: async (cursor, limit) => {
      const where = C.cursorWhere(_, { taskId: task._id }, cursor, 'updatedAtMs', 'desc')
      const res = await db
        .collection(COLL.SUBMISSIONS)
        .where(where)
        .orderBy('updatedAtMs', 'desc')
        .orderBy('_id', 'desc')
        .limit(limit)
        .get()
      const rows = res.data || []
      const last = rows[rows.length - 1]
      return { items: rows, nextCursor: rows.length === limit && last ? C.compositeCursor(last, 'updatedAtMs') : null }
    },
    sendBatch: (rows) => sendClosedBatch(task, rows),
    saveState: async ({ cursor, sentDelta }) => {
      const data = {
        closedNotifyCursor: cursor,
        closedNotified: false,
        // P2-7：每页都刷新 touched，崩溃后续跑不会反复优先同一任务
        closedNotifyTouchedAtMs: Date.now(),
        updatedAt: new Date(),
        updatedAtMs: Date.now()
      }
      if (sentDelta > 0) data.closedNotifyCount = _.inc(sentDelta)
      await updateOwnedTask(task._id, invocationId, data)
    }
  })
  if (result.done) {
    // P2-3：只统计当前 closeEpoch 的消息，避免“关闭→重开→再关闭”跨轮过计
    let delivered = 0
    try {
      const countRes = await db
        .collection(COLL.MESSAGES)
        .where({ taskId: task._id, type: C.MESSAGE_TYPES.TASK_CLOSED, bizKey: closedBizKey(task) })
        .count()
      delivered = (countRes && countRes.total) || 0
    } catch (err) {
      delivered = (task.closedNotifyCount || 0) + result.sent
    }
    await updateOwnedTask(task._id, invocationId, {
      closedNotified: true,
      closedNotifyCursor: null,
      closedNotifyCount: delivered,
      closedNotifiedAtMs: Date.now(),
      closedNotifyLeaseUntilMs: 0
    })
  } else {
    await updateOwnedTask(task._id, invocationId, {
      closedNotified: false,
      closedNotifyCursor: result.cursor,
      closedNotifyTouchedAtMs: Date.now(),
      updatedAt: new Date(),
      updatedAtMs: Date.now()
    })
  }
  return result
}

/**
 * 续跑所有未完成通知的已截止任务。
 * - Y1：共享时间预算内按 closedNotifyTouchedAtMs 轮转，避免首个大任务永久饿死后续任务；
 * - Y2：closedNotified 用等值 false（新任务必写），不再依赖 neq + orderBy 的索引组合；
 * - Y3：每次处理前取任务租约，避免 scheduler/worker 并发重复发送。
 */
async function notifyPendingClosedTasks(deadline, summary) {
  const res = await db
    .collection(COLL.TASKS)
    .where({ status: 'closed', closedNotified: false })
    // Y1/P2-2：按 touched 升序做 DB 级轮转，查询键与 idx_status_closed_notify 完全一致
    // （status, closedNotified, closedNotifyTouchedAtMs），不再追加 _id 排序导致索引失配
    .orderBy('closedNotifyTouchedAtMs', 'asc')
    .limit(CLOSE_TASKS_PER_RUN)
    .get()
  const tasks = res.data || []
  const invocationId = C.newTraceId()
  for (const task of tasks) {
    if (Date.now() >= deadline) {
      summary.pendingNotify += 1
      continue
    }
    try {
      // eslint-disable-next-line no-await-in-loop
      const leased = await acquireNotifyLease(task._id, invocationId)
      if (!leased) {
        summary.pendingNotify += 1
        continue
      }
      // eslint-disable-next-line no-await-in-loop
      const result = await notifyClosedTask(leased, deadline, invocationId)
      summary.messages += result.sent
      if (result.done) summary.notifiedTasks += 1
      else summary.pendingNotify += 1
    } catch (err) {
      console.warn('[scheduler] 截止通知续跑失败', task._id, err && err.message)
      summary.pendingNotify += 1
    }
  }
}

async function closeTasks(now) {
  const res = await db
    .collection(COLL.TASKS)
    .where({ status: 'published', deadlineMs: _.lte(now) })
    .limit(CLOSE_TASKS_PER_RUN)
    .get()
  const tasks = res.data || []
  const summary = { tasks: tasks.length, locked: 0, messages: 0, notifiedTasks: 0, pendingNotify: 0 }
  for (const task of tasks) {
    // 先置截止并写 closedNotified=false 标记；通知失败/超时由下一轮续跑
    // eslint-disable-next-line no-await-in-loop
    await db.collection(COLL.TASKS).doc(task._id).update({
      data: {
        status: 'closed',
        closedAt: new Date(now),
        closedAtMs: now,
        closedNotified: false,
        closedNotifyCursor: null,
        closedNotifyCount: 0,
        closedNotifyTouchedAtMs: 0,
        closedNotifyLeaseUntilMs: 0,
        // P2-4：每次关闭递增 epoch，重开再关闭的用户会收到新的 task_closed
        closeEpoch: (task.closeEpoch || 0) + 1,
        updatedAt: new Date(now),
        updatedAtMs: now
      }
    })
    // eslint-disable-next-line no-await-in-loop
    await db
      .collection(COLL.SUBMISSIONS)
      .where({ taskId: task._id, status: 'pending' })
      .update({ data: { status: 'overdue', updatedAt: new Date(now), updatedAtMs: now } })
    // eslint-disable-next-line no-await-in-loop
    await db
      .collection(COLL.SUBMISSIONS)
      .where({ taskId: task._id, status: 'submitted' })
      .update({ data: { status: 'submitted_locked', updatedAt: new Date(now), updatedAtMs: now } })
    // eslint-disable-next-line no-await-in-loop
    await db
      .collection(COLL.SUBMISSIONS)
      .where({ taskId: task._id, status: 'need_revision', revisionDeadlineMs: _.lte(now) })
      .update({ data: { status: 'revision_expired', updatedAt: new Date(now), updatedAtMs: now } })

    summary.locked += 1
  }

  // 本轮先给新截止的任务发通知，再续跑此前未完成的任务；总计不超过预算
  await notifyPendingClosedTasks(Date.now() + CLOSE_NOTIFY_BUDGET_MS, summary)
  return summary
}

async function acquireLock(lockId, now, leaseMs) {
  const current = await C.getDoc(db.collection(COLL.CONFIG), lockId)
  if (current && current.leaseUntilMs && current.leaseUntilMs > now) return false
  await C.setDoc(db.collection(COLL.CONFIG), lockId, {
    leaseUntilMs: now + leaseMs,
    runner: 'scheduler',
    updatedAt: new Date(now),
    updatedAtMs: now
  })
  return true
}

async function releaseLock(lockId) {
  try {
    await C.setDoc(db.collection(COLL.CONFIG), lockId, { leaseUntilMs: 0, updatedAt: new Date(), updatedAtMs: Date.now() })
  } catch (err) {
    console.warn('[scheduler] 释放锁失败', err && err.message)
  }
}

async function scanReminders(now) {
  const config = await C.loadAppConfig(db)
  const lockId = C.JOB_LOCK.SCAN_REMINDERS
  const locked = await acquireLock(lockId, now, 9 * 60 * 1000)
  if (!locked) return { skipped: 'locked' }

  const summary = {
    tasks: 0,
    inbox: 0,
    subscribeSent: 0,
    subscribeSkipped: 0,
    subscribeFailed: 0,
    skippedSatisfied: 0,
    budgetExceeded: false
  }
  try {
    const maxOffset = 10080
    const res = await db
      .collection(COLL.TASKS)
      .where({
        status: 'published',
        reminderEnabled: true,
        deadlineMs: _.gt(now).and(_.lte(now + maxOffset * 60 * 1000))
      })
      .orderBy('deadlineMs', 'asc')
      .limit(C.LIMITS.maxReminderTasksPerRun)
      .get()
    const tasks = res.data || []
    summary.tasks = tasks.length
    let budget = 0

    for (const task of tasks) {
      const offsets = task.reminderOffsets || []
      const remaining = C.remainingMinutes(task.deadlineMs, now)
      const offset = C.computeReminderOffset(remaining, offsets)
      if (!offset) continue
      const epoch = task.reminderEpoch || 1

      const submissionsRes = await C.pagedScan({
        pageSize: 100,
        maxScan: 2000,
        fetchPage: async (cursor, limit) => {
          const base = { taskId: task._id, status: _.in(['pending', 'need_revision']) }
          const where = C.cursorWhere(_, base, cursor, 'updatedAtMs', 'asc')
          const res = await db
            .collection(COLL.SUBMISSIONS)
            .where(where)
            .orderBy('updatedAtMs', 'asc')
            .orderBy('_id', 'asc')
            .limit(limit)
            .get()
          const rows = res.data || []
          const last = rows[rows.length - 1]
          return { items: rows, nextCursor: rows.length === limit && last ? C.compositeCursor(last, 'updatedAtMs') : null }
        }
      })
      const rows = submissionsRes.items

      for (const row of rows) {
        if (budget >= C.LIMITS.maxReminderSendsPerRun) {
          summary.budgetExceeded = true
          break
        }
        const inboxKey = C.buildIdempotencyKey({
          type: 'threshold',
          taskId: task._id,
          userId: row.userId,
          offsetMinutes: offset,
          channel: 'inbox',
          epoch
        })
        // eslint-disable-next-line no-await-in-loop
        const exists = await C.getDoc(db.collection(COLL.REMINDER_LOGS), inboxKey)
        if (exists) continue

        if (row.satisfied) {
          // eslint-disable-next-line no-await-in-loop
          await C.writeReminderLog(db, {
            idempotencyKey: inboxKey,
            taskId: task._id,
            userId: row.userId,
            type: 'threshold',
            offsetMinutes: offset,
            channel: 'inbox',
            status: 'skipped_satisfied'
          })
          continue
        }

        const message = C.buildReminderMessage(task, offset)
        // eslint-disable-next-line no-await-in-loop
        await C.writeMessage(db, {
          userId: row.userId,
          type: message.type,
          taskId: task._id,
          taskTitle: task.title,
          title: message.title,
          content: message.content,
          bizKey: inboxKey
        })
        // eslint-disable-next-line no-await-in-loop
        await C.writeReminderLog(db, {
          idempotencyKey: inboxKey,
          taskId: task._id,
          userId: row.userId,
          type: 'threshold',
          offsetMinutes: offset,
          channel: 'inbox',
          status: 'sent'
        })
        summary.inbox += 1
        budget += 1

        // eslint-disable-next-line no-await-in-loop
        const sub = await C.sendSubscribe({
          cloud,
          openid: row.userId,
          config,
          templateKey: 'deadline',
          task,
          submission: row
        })
        const status = sub.ok
          ? 'sent'
          : sub.skipped
            ? sub.errorCode === 'E_TEMPLATE_MISSING'
              ? 'skipped_no_template'
              : 'skipped_no_quota'
            : 'failed'
        // eslint-disable-next-line no-await-in-loop
        await C.writeReminderLog(db, {
          idempotencyKey: C.buildIdempotencyKey({
            type: 'threshold',
            taskId: task._id,
            userId: row.userId,
            offsetMinutes: offset,
            channel: 'subscribe',
            epoch
          }),
          taskId: task._id,
          userId: row.userId,
          type: 'threshold',
          offsetMinutes: offset,
          channel: 'subscribe',
          status,
          errorCode: sub.errorCode,
          errorMsg: sub.errorMsg
        })
        if (sub.ok) summary.subscribeSent += 1
        else if (sub.skipped) summary.subscribeSkipped += 1
        else summary.subscribeFailed += 1
      }
      if (summary.budgetExceeded) break

      // AC-H-04：已提交/已截止已提交且满足必填的用户不发提醒，但必须写 skipped_satisfied 留痕
      const satisfiedRes = await C.pagedScan({
        pageSize: 100,
        maxScan: 2000,
        fetchPage: async (cursor, limit) => {
          const base = { taskId: task._id, status: _.in(['submitted', 'submitted_locked']) }
          const where = C.cursorWhere(_, base, cursor, 'updatedAtMs', 'asc')
          const res = await db
            .collection(COLL.SUBMISSIONS)
            .where(where)
            .orderBy('updatedAtMs', 'asc')
            .orderBy('_id', 'asc')
            .limit(limit)
            .get()
          const rows = res.data || []
          const last = rows[rows.length - 1]
          return { items: rows, nextCursor: rows.length === limit && last ? C.compositeCursor(last, 'updatedAtMs') : null }
        }
      })
      for (const row of satisfiedRes.items) {
        if (budget >= C.LIMITS.maxReminderSendsPerRun) {
          summary.budgetExceeded = true
          break
        }
        const decision = C.shouldSkipThreshold(row)
        if (!decision.skip) continue
        const satisfiedKey = C.buildIdempotencyKey({
          type: 'threshold',
          taskId: task._id,
          userId: row.userId,
          offsetMinutes: offset,
          channel: 'inbox',
          epoch
        })
        // eslint-disable-next-line no-await-in-loop
        const exists = await C.getDoc(db.collection(COLL.REMINDER_LOGS), satisfiedKey)
        if (exists) continue
        // eslint-disable-next-line no-await-in-loop
        await C.writeReminderLog(db, {
          idempotencyKey: satisfiedKey,
          taskId: task._id,
          userId: row.userId,
          type: 'threshold',
          offsetMinutes: offset,
          channel: 'inbox',
          status: decision.reason
        })
        summary.skippedSatisfied += 1
        budget += 1
      }
      if (summary.budgetExceeded) break
    }
  } finally {
    await releaseLock(lockId)
  }
  return summary
}

/** P2-4：旧任务迁移分页执行（每轮最多 2000 条）。历史已截止任务默认视为“已通知”，
 * 避免升级当天对老任务批量补发 task_closed；如需补发，管理端把 closedNotified 置 false 即可。 */
async function migrateLegacyTasks(now) {
  let migrated = 0
  const scan = await C.pagedScan({
    pageSize: 100,
    maxScan: 2000,
    fetchPage: async (cursor, limit) => {
      const where = C.cursorWhere(_, { status: 'closed' }, cursor, 'updatedAtMs', 'asc')
      const res = await db
        .collection(COLL.TASKS)
        .where(where)
        .orderBy('updatedAtMs', 'asc')
        .orderBy('_id', 'asc')
        .limit(limit)
        .get()
      const rows = res.data || []
      const last = rows[rows.length - 1]
      return { items: rows, nextCursor: rows.length === limit && last ? C.compositeCursor(last, 'updatedAtMs') : null }
    }
  })
  for (const task of scan.items) {
    if (typeof task.closedNotified === 'boolean') continue
    // eslint-disable-next-line no-await-in-loop
    await db.collection(COLL.TASKS).doc(task._id).update({
      data: {
        closedNotified: true,
        closedNotifyCount: 0,
        closedNotifyCursor: null,
        closedNotifyTouchedAtMs: 0,
        closedNotifyLeaseUntilMs: 0,
        closeEpoch: task.closeEpoch || 1,
        closedNotifiedAtMs: task.closedAtMs || now,
        updatedAt: new Date(now),
        updatedAtMs: now
      }
    })
    migrated += 1
  }
  return migrated
}

/** P2-4：存量用户补 privacyAgreedAtMs=0（分页游标，单轮最多 2000） */
async function migrateLegacyUsers() {
  let migrated = 0
  try {
    const scan = await C.pagedScan({
      pageSize: 100,
      maxScan: 2000,
      fetchPage: async (cursor, limit) => {
        const base = { privacyAgreedAtMs: _.exists(false) }
        const where = C.cursorWhere(_, base, cursor, 'createdAtMs', 'asc')
        const res = await db
          .collection(COLL.USERS)
          .where(where)
          .orderBy('createdAtMs', 'asc')
          .orderBy('_id', 'asc')
          .limit(limit)
          .get()
        const rows = res.data || []
        const last = rows[rows.length - 1]
        return { items: rows, nextCursor: rows.length === limit && last ? C.compositeCursor(last, 'createdAtMs') : null }
      }
    })
    for (const user of scan.items) {
      // eslint-disable-next-line no-await-in-loop
      await db.collection(COLL.USERS).doc(user._id).update({ data: { privacyAgreedAtMs: 0 } })
      migrated += 1
    }
  } catch (err) {
    console.warn('[scheduler] 隐私字段迁移失败（需在控制台手工补 privacyAgreedAtMs=0）', err && err.message)
  }
  return migrated
}

async function dailyMaintenance(now) {
  const summary = {
    expiredTickets: 0,
    expiredExports: 0,
    staleExports: 0,
    mediaDowngraded: 0,
    reconciled: 0,
    rosterFlagged: 0,
    legacyTasks: 0,
    legacyUsers: 0
  }
  summary.legacyTasks = await migrateLegacyTasks(now)
  summary.legacyUsers = await migrateLegacyUsers()

  const ticketRes = await db
    .collection(COLL.SUBMISSION_FILES)
    .where({ status: 'uploading', ticketExpireAtMs: _.lte(now) })
    .limit(100)
    .get()
  for (const file of ticketRes.data || []) {
    // eslint-disable-next-line no-await-in-loop
    try {
      if (file.fileId) await cloud.deleteFile({ fileList: [file.fileId] })
    } catch (err) {
      console.warn('[scheduler] 清理超时文件失败', err && err.message)
    }
    // eslint-disable-next-line no-await-in-loop
    await db.collection(COLL.SUBMISSION_FILES).doc(file._id).update({
      data: { status: 'rejected', rejectCode: 'ticket_expired', updatedAt: new Date(now), updatedAtMs: now }
    })
    summary.expiredTickets += 1
  }

  const exportRes = await db
    .collection(COLL.EXPORTS)
    .where({ status: 'done', expireAtMs: _.lte(now) })
    .limit(50)
    .get()
  for (const doc of exportRes.data || []) {
    // eslint-disable-next-line no-await-in-loop
    try {
      if (doc.fileId) await cloud.deleteFile({ fileList: [doc.fileId] })
    } catch (err) {
      console.warn('[scheduler] 清理导出文件失败', err && err.message)
    }
    // eslint-disable-next-line no-await-in-loop
    await db.collection(COLL.EXPORTS).doc(doc._id).update({
      data: { status: 'expired', fileId: '', updatedAt: new Date(now), updatedAtMs: now }
    })
    summary.expiredExports += 1
  }

  // P1-11：清理僵死 processing（云函数超时被杀时 catch 不会执行）
  const staleRes = await db
    .collection(COLL.EXPORTS)
    .where({ status: 'processing', updatedAtMs: _.lt(now - C.LIMITS.exportStaleMs) })
    .limit(50)
    .get()
  for (const doc of staleRes.data || []) {
    // eslint-disable-next-line no-await-in-loop
    await db.collection(COLL.EXPORTS).doc(doc._id).update({
      data: { status: 'failed', errorMsg: '生成超时，请重试', updatedAt: new Date(now), updatedAtMs: now }
    })
    summary.staleExports += 1
  }

  // P1-6：异步内容安全结果无回调时，24h 后降级为 unknown 并交由人工复核，避免永远 pending
  const mediaRes = await db
    .collection(COLL.SUBMISSION_FILES)
    .where({ mediaCheck: 'pending', status: 'active', uploadedAtMs: _.lt(now - C.LIMITS.mediaCheckDowngradeMs) })
    .limit(100)
    .get()
  for (const file of mediaRes.data || []) {
    // eslint-disable-next-line no-await-in-loop
    await db.collection(COLL.SUBMISSION_FILES).doc(file._id).update({
      data: { mediaCheck: 'unknown', mediaCheckDowngradedAtMs: now, updatedAt: new Date(now), updatedAtMs: now }
    })
    summary.mediaDowngraded += 1
  }

  const taskRes = await db
    .collection(COLL.TASKS)
    .where({ status: _.in(['published', 'closed']) })
    .limit(20)
    .get()
  for (const task of taskRes.data || []) {
    // eslint-disable-next-line no-await-in-loop
    const agg = await db
      .collection(COLL.SUBMISSIONS)
      .aggregate()
      .match({ taskId: task._id })
      .group({ _id: '$status', count: $.sum(1) })
      .end()
    const counts = {}
    ;((agg && agg.list) || []).forEach((item) => {
      counts[item._id] = item.count
    })
    const summaryCounts = C.summarize(counts, task.rosterCount || undefined)
    const reconcilePatch = {
      stats: {
        submitted: summaryCounts.submitted,
        needRevision: summaryCounts.needRevision,
        pending: summaryCounts.pending,
        overdue: summaryCounts.closedUnsubmitted,
        total: summaryCounts.total
      },
      rosterCount: summaryCounts.total,
      updatedAt: new Date(now),
      updatedAtMs: now
    }
    // N1：用 raw 计数之和与登记人数比较（summaryCounts.total 直接取 rosterCount，原条件恒假）
    if (task.rosterState === 'ready' && summaryCounts.sum < (task.rosterCount || 0)) {
      reconcilePatch.rosterState = 'building'
      reconcilePatch.rosterCursorMs = 0
      reconcilePatch.rosterCursorIndex = 0
      summary.rosterFlagged += 1
    }
    // eslint-disable-next-line no-await-in-loop
    await db.collection(COLL.TASKS).doc(task._id).update({ data: reconcilePatch })
    summary.reconciled += 1
  }

  // 名单物化中断的任务在此续跑（worker 内部按 40s 预算分片）
  const buildingRes = await db
    .collection(COLL.TASKS)
    .where({ status: 'published', rosterState: 'building' })
    .limit(5)
    .get()
  summary.resumedRoster = 0
  for (const task of buildingRes.data || []) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const result = await cloud.callFunction({ name: 'worker', data: { job: 'materializeRoster', taskId: task._id } })
      if (result && result.result && result.result.done) summary.resumedRoster += 1
    } catch (err) {
      console.warn('[scheduler] 名单续跑失败', task._id, err && err.message)
    }
  }

  return summary
}

exports.main = async function main(event) {
  const now = Date.now()
  const traceId = C.newTraceId()
  try {
    if (!event || event.Type !== 'Timer') {
      throw new C.AppError(C.ERR.E_FORBIDDEN, '仅允许定时触发器调用')
    }
    const job = event.TriggerName || event.job || ''
    let data
    if (job === 'closeTasks') data = { job, result: await closeTasks(now) }
    else if (job === 'scanReminders') data = { job, result: await scanReminders(now) }
    else if (job === 'dailyMaintenance') data = { job, result: await dailyMaintenance(now) }
    else throw new C.AppError(C.ERR.E_UNKNOWN_ACTION, `未知定时任务：${job}`)
    console.log('[scheduler]', job, JSON.stringify(data.result))
    return C.success(data, traceId)
  } catch (err) {
    console.error('[scheduler] 失败', err && err.stack)
    return C.failure(err, traceId)
  }
}
