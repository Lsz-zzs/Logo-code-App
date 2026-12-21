'use strict'

/**
 * P1-01：修改期过期落库与任务统计对账（scheduler / worker 共用，db 由调用方注入）。
 *
 * 背景：closeTasks 只在“关闭那一刻”扫描一次 need_revision，关闭之后才到期的修改行
 * 没有任何作业会把 raw status 落库为 revision_expired：
 * - 统计（按 raw status 聚合）会把“已截止未交”算成“待修改”，五桶不闭合；
 * - canOperateSubmission 虽按 revisionDeadlineMs 实时判定，但 raw 一直是 need_revision，
 *   导出/对账口径与详情不一致。
 * 因此本模块不限定任务状态，按 revisionDeadlineMs 独立扫描落库，并重算受影响任务统计。
 */

const { COLLECTIONS } = require('./constants')
const { getDoc, chunk } = require('./db')
const { summarize } = require('./status')

const EXPIRE_PAGE_SIZE = 100
const EXPIRE_MAX_ROWS = 1000
const UPDATE_CONCURRENCY = 20

/**
 * 把 need_revision 且 revisionDeadlineMs<=now 的行落库为 revision_expired。
 * - 更新条件重复带上 status + revisionDeadlineMs：与 taskAdmin.extendDeadline 并发时，
 *   已顺延的行不会被误置为过期；
 * - 每轮以 _id 升序读取：处理过的行不再命中查询，天然向前推进，无需游标；
 * - 某一页一条都没更新时立即停止，避免条件不匹配导致死循环。
 */
async function expireRevisionRows(db, _, now, options) {
  const opts = options || {}
  const pageSize = opts.pageSize || EXPIRE_PAGE_SIZE
  const maxRows = opts.maxRows || EXPIRE_MAX_ROWS
  const at = typeof now === 'number' ? now : Date.now()
  const result = { scanned: 0, expired: 0, truncated: false, taskIds: [] }
  const seen = {}

  while (result.scanned < maxRows) {
    const limit = Math.min(pageSize, maxRows - result.scanned)
    // eslint-disable-next-line no-await-in-loop
    const res = await db
      .collection(COLLECTIONS.SUBMISSIONS)
      .where({ status: 'need_revision', revisionDeadlineMs: _.lte(at) })
      .orderBy('_id', 'asc')
      .limit(limit)
      .get()
    const rows = res.data || []
    if (!rows.length) break
    result.scanned += rows.length

    let changed = 0
    for (const group of chunk(rows, UPDATE_CONCURRENCY)) {
      // eslint-disable-next-line no-await-in-loop
      const outcomes = await Promise.all(
        group.map((row) =>
          db
            .collection(COLLECTIONS.SUBMISSIONS)
            .where({ _id: row._id, status: 'need_revision', revisionDeadlineMs: _.lte(at) })
            .update({
              data: {
                status: 'revision_expired',
                revisionExpiredAtMs: at,
                updatedAt: new Date(at),
                updatedAtMs: at
              }
            })
            .then((upd) => ((upd && upd.stats && upd.stats.updated) || 0) > 0)
            .catch((err) => {
              console.warn('[maintenance] 修改期过期落库失败', row._id, err && err.message)
              return false
            })
        )
      )
      group.forEach((row, index) => {
        if (!outcomes[index]) return
        changed += 1
        if (row.taskId && !seen[row.taskId]) {
          seen[row.taskId] = true
          result.taskIds.push(row.taskId)
        }
      })
    }
    result.expired += changed
    if (changed === 0) break
    if (rows.length < limit) break
  }
  // P2-15：只有“确实还剩未处理行”才算截断；恰好等于 maxRows 且已清空时不能误报
  if (result.scanned >= maxRows) {
    const rest = await db
      .collection(COLLECTIONS.SUBMISSIONS)
      .where({ status: 'need_revision', revisionDeadlineMs: _.lte(at) })
      .limit(1)
      .get()
    result.truncated = (rest.data || []).length > 0
  }
  return result
}

/** 按 raw status 聚合重算任务五桶统计（已交=submitted+submitted_locked，已截止未交=overdue+revision_expired） */
async function recountTaskStats(db, taskId, now, options) {
  const opts = options || {}
  const at = typeof now === 'number' ? now : Date.now()
  const task = await getDoc(db.collection(COLLECTIONS.TASKS), taskId)
  if (!task) return null
  const $ = db.command.aggregate
  const agg = await db
    .collection(COLLECTIONS.SUBMISSIONS)
    .aggregate()
    .match({ taskId })
    .group({ _id: '$status', count: $.sum(1) })
    .end()
  const counts = {}
  ;((agg && agg.list) || []).forEach((item) => {
    counts[item._id] = item.count
  })
  const summary = summarize(counts, task.rosterCount || undefined)
  const patch = {
    stats: {
      submitted: summary.submitted,
      needRevision: summary.needRevision,
      pending: summary.pending,
      overdue: summary.closedUnsubmitted,
      total: summary.total
    },
    rosterCount: summary.total,
    updatedAt: new Date(at),
    updatedAtMs: at
  }
  let rosterFlagged = false
  if (opts.checkRoster && task.rosterState === 'ready' && summary.sum < (task.rosterCount || 0)) {
    patch.rosterState = 'building'
    patch.rosterCursorMs = 0
    patch.rosterCursorIndex = 0
    rosterFlagged = true
  }
  await db.collection(COLLECTIONS.TASKS).doc(taskId).update({ data: patch })
  return { counts: summary, rosterFlagged }
}

/** 按状态批量回写（延期重算与过期落库共用同一批量语义） */
async function updateStatusRows(db, taskId, status, patch) {
  const res = await db
    .collection(COLLECTIONS.SUBMISSIONS)
    .where({ taskId, status })
    .update({ data: patch })
  return (res && res.stats && res.stats.updated) || 0
}

/**
 * P2-13：延期后按新截止重算修改期相关行。
 * 顺序有意义：先顺延“原有 need_revision”（此时 revision_expired 尚未被恢复，
 * 不会被重复计入），再把已落库的 revision_expired 恢复为 need_revision，
 * 因此返回的 needRevision / revisionExpired 是两组互不重叠的行数。
 */
async function reopenRevisionRows(db, taskId, revisionDeadlineMs, now) {
  const patch = {
    status: 'need_revision',
    revisionDeadline: new Date(revisionDeadlineMs),
    revisionDeadlineMs,
    updatedAt: new Date(now),
    updatedAtMs: now
  }
  const needRevision = await updateStatusRows(db, taskId, 'need_revision', patch)
  const revisionExpired = await updateStatusRows(db, taskId, 'revision_expired', patch)
  return { needRevision, revisionExpired }
}

/** 扫描落库 + 受影响任务统计对账（单个任务对账失败不影响其余任务） */
async function runRevisionExpiry(db, _, now, options) {
  const rows = await expireRevisionRows(db, _, now, options)
  const summary = { scanned: rows.scanned, expired: rows.expired, tasks: 0, truncated: rows.truncated }
  for (const taskId of rows.taskIds) {
    try {
      // eslint-disable-next-line no-await-in-loop
      await recountTaskStats(db, taskId, now)
      summary.tasks += 1
    } catch (err) {
      console.warn('[maintenance] 修改期过期后统计对账失败', taskId, err && err.message)
    }
  }
  return summary
}

module.exports = {
  expireRevisionRows,
  recountTaskStats,
  reopenRevisionRows,
  runRevisionExpiry
}
