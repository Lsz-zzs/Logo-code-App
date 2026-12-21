'use strict'

/**
 * 第十轮测试/安全阶段 P1 回归：
 * - P1-02：confirmUpload 必须在“确认时”重新走状态机（截止前开票、截止后确认不得写入附件）；
 * - P1-01：need_revision 超过 revisionDeadlineMs 必须落库 revision_expired（不限定任务状态），
 *          且 extendDeadline 要按新截止重算受影响行，保证五桶统计闭合。
 * 沙箱没有真实云数据库，落库行为用注入式假库验证，接线用源码结构断言。
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const {
  deriveSubmissionStatus,
  canOperateSubmission,
  assertOperableSubmission,
  summarize
} = require('../cloudfunctions/common/lib/status')
const { runRevisionExpiry, expireRevisionRows, recountTaskStats, reopenRevisionRows } = require('../cloudfunctions/common/lib/maintenance')

const ROOT = path.join(__dirname, '..')
const read = (relative) => fs.readFileSync(path.join(ROOT, relative), 'utf8')
const HOUR = 60 * 60 * 1000
const NOW = 1766300000000

/** 取某个顶层函数源码（含紧邻的文档注释，到下一个顶层 async function 为止） */
function sliceFunction(source, name) {
  const start = source.indexOf(`async function ${name}(`)
  assert.ok(start >= 0, `未找到函数 ${name}`)
  const docAt = source.lastIndexOf('/**', start)
  const hasDoc = docAt >= 0 && source.slice(docAt, start).trimEnd().endsWith('*/')
  const from = hasDoc ? docAt : start
  const next = source.indexOf('\nasync function ', start + 1)
  const stop = next > 0 ? next : source.length
  return source.slice(from, stop)
}

/* --------------------------------- 假库 --------------------------------- */

function clone(doc) {
  return JSON.parse(JSON.stringify(doc))
}

function createFakeDb(store) {
  const command = {
    lte: (value) => ({ $op: 'lte', value }),
    in: (values) => ({ $op: 'in', value: values }),
    aggregate: { sum: (n) => ({ $sum: n }) }
  }

  function matchValue(actual, expected) {
    if (expected && typeof expected === 'object' && expected.$op) {
      if (expected.$op === 'lte') return typeof actual === 'number' && actual <= expected.value
      if (expected.$op === 'in') return expected.value.indexOf(actual) >= 0
      return false
    }
    return actual === expected
  }

  function matchDoc(doc, cond) {
    return Object.keys(cond || {}).every((key) => matchValue(doc[key], cond[key]))
  }

  function collection(name) {
    const rows = () => {
      if (!store[name]) store[name] = []
      return store[name]
    }
    function query() {
      const state = { cond: {}, order: null, size: 0 }
      const api = {
        where(cond) {
          state.cond = cond || {}
          return api
        },
        orderBy(field, dir) {
          state.order = { field, dir }
          return api
        },
        limit(n) {
          state.size = n
          return api
        },
        async get() {
          let list = rows().filter((doc) => matchDoc(doc, state.cond))
          if (state.order) {
            const { field, dir } = state.order
            list = list.slice().sort((a, b) => {
              const av = a[field]
              const bv = b[field]
              const diff = av === bv ? 0 : av > bv ? 1 : -1
              return dir === 'desc' ? -diff : diff
            })
          }
          if (state.size) list = list.slice(0, state.size)
          return { data: list.map(clone) }
        },
        async update({ data }) {
          let updated = 0
          rows().forEach((doc) => {
            if (!matchDoc(doc, state.cond)) return
            Object.assign(doc, data)
            updated += 1
          })
          return { stats: { updated } }
        }
      }
      return api
    }

    return {
      where: (cond) => query().where(cond),
      doc(id) {
        return {
          async get() {
            const found = rows().find((doc) => doc._id === id)
            if (!found) throw new Error('document does not exist')
            return { data: clone(found) }
          },
          async update({ data }) {
            const found = rows().find((doc) => doc._id === id)
            if (!found) throw new Error('document does not exist')
            Object.assign(found, data)
            return { stats: { updated: 1 } }
          }
        }
      },
      aggregate() {
        const state = { cond: {}, group: null }
        const api = {
          match(cond) {
            state.cond = cond || {}
            return api
          },
          group(spec) {
            state.group = spec
            return api
          },
          async end() {
            const buckets = {}
            rows().forEach((doc) => {
              if (!matchDoc(doc, state.cond)) return
              const key = doc[String(state.group._id).replace('$', '')]
              buckets[key] = (buckets[key] || 0) + Number(state.group.count.$sum || 0)
            })
            const list = Object.keys(buckets).map((key) => ({ _id: key, count: buckets[key] }))
            return { list }
          }
        }
        return api
      }
    }
  }

  return { db: { command, collection }, _: command, store }
}

/* ------------------------------ P1-02 回归 ------------------------------ */

function openTask(deadlineMs) {
  return { _id: 't-open', status: 'published', deadlineMs, rules: [] }
}

function closedTask() {
  return { _id: 't-closed', status: 'closed', deadlineMs: NOW - 2 * HOUR, rules: [] }
}

test('P1-02 截止前开票、截止后确认：状态机拒绝并给出 overdue', () => {
  // 开票时任务还没截止；确认时（票据 TTL 内）已过截止，task 文档仍是 published
  const task = openTask(NOW - 1)
  const submission = { _id: 't-open__u1', status: 'pending', satisfied: false, revisionDeadlineMs: 0 }
  const gate = canOperateSubmission(task, submission, NOW)
  assert.equal(gate.allowed, false)
  assert.equal(gate.reason, 'overdue')
  assert.equal(deriveSubmissionStatus(submission, task, NOW), 'overdue')
  assert.throws(
    () => assertOperableSubmission(task, submission, NOW),
    (err) => err.code === 'E_DEADLINE_PASSED' && err.detail && err.detail.reason === 'overdue'
  )
})

test('P1-02 任务作废后确认：状态机拒绝并给出 archived', () => {
  const task = { _id: 't-arch', status: 'archived', deadlineMs: NOW + 2 * HOUR, rules: [] }
  const submission = { _id: 't-arch__u1', status: 'pending', satisfied: false }
  const gate = canOperateSubmission(task, submission, NOW)
  assert.equal(gate.allowed, false)
  assert.equal(gate.reason, 'archived')
  assert.throws(
    () => assertOperableSubmission(task, submission, NOW),
    (err) => err.code === 'E_DEADLINE_PASSED' && err.detail.reason === 'archived'
  )
})

test('P1-02 修改窗口内确认：closed 任务 + need_revision 未超期必须放行', () => {
  const task = closedTask()
  const submission = { _id: 't-closed__u1', status: 'need_revision', revisionDeadlineMs: NOW + 24 * HOUR }
  assert.equal(canOperateSubmission(task, submission, NOW).allowed, true)
  assert.doesNotThrow(() => assertOperableSubmission(task, submission, NOW))
  // 窗口一过必须拒绝（同一条确认路径）
  const expired = { _id: 't-closed__u2', status: 'need_revision', revisionDeadlineMs: NOW - 1 }
  assert.throws(
    () => assertOperableSubmission(task, expired, NOW),
    (err) => err.detail && err.detail.reason === 'revision_expired'
  )
})

test('P1-02 结构回归：confirmUpload 在写 active 之前重跑状态机，失败清理文件与票据', () => {
  const source = read('cloudfunctions/fileSvc/index.js')
  const body = sliceFunction(source, 'confirmUpload')
  const gateAt = body.indexOf('C.assertOperableSubmission(task, current, Date.now())')
  const activeAt = body.indexOf("status: 'active'")
  assert.ok(gateAt >= 0, 'confirmUpload 必须重新执行 assertOperableSubmission')
  assert.ok(activeAt > gateAt, '状态机判定必须早于写入 active')
  // 提交记录必须按票据重新读取（不能沿用开票时的快照）
  assert.match(body, /C\.getDoc\(db\.collection\(C\.COLLECTIONS\.SUBMISSIONS\), ticket\.submissionId\)/)
  // 拒绝路径必须删除已上传文件并把票据置 rejected
  assert.match(body, /await markRejected\(ticket, reason, err\.message, fileId\)/)
  assert.match(body, /throw err/)
})

/* ------------------------------ P1-01 回归 ------------------------------ */

function seedStore() {
  return {
    tasks: [
      {
        _id: 't1',
        status: 'closed',
        deadlineMs: NOW - 3 * HOUR,
        rosterCount: 3,
        rosterState: 'ready',
        stats: { submitted: 3, needRevision: 0, pending: 0, overdue: 0, total: 3 }
      },
      {
        _id: 't2',
        status: 'published',
        deadlineMs: NOW + 5 * HOUR,
        rosterCount: 1,
        rosterState: 'ready',
        stats: {}
      }
    ],
    submissions: [
      // 任务已关闭，修改期已过 → 必须落库 revision_expired
      { _id: 't1__a', taskId: 't1', status: 'need_revision', revisionDeadlineMs: NOW - 1 },
      // 修改期未到 → 保持 need_revision
      { _id: 't1__b', taskId: 't1', status: 'need_revision', revisionDeadlineMs: NOW + 6 * HOUR },
      // 已经落库过的超期行 → 幂等，不再计入
      { _id: 't1__c', taskId: 't1', status: 'revision_expired', revisionDeadlineMs: NOW - 2 * HOUR },
      // 任务仍在进行（published）也不影响扫描：修改窗口过期同样落库
      { _id: 't2__d', taskId: 't2', status: 'need_revision', revisionDeadlineMs: NOW - 1 }
    ]
  }
}

test('P1-01 扫描落库：不限定任务状态，超期行置 revision_expired 并幂等', async () => {
  const { db, _, store } = createFakeDb(seedStore())
  const first = await runRevisionExpiry(db, _, NOW)
  assert.equal(first.expired, 2, 't1__a 与 t2__d 必须落库过期')
  assert.equal(first.tasks, 2, '受影响任务需重算统计')

  const byId = {}
  store.submissions.forEach((row) => {
    byId[row._id] = row
  })
  assert.equal(byId['t1__a'].status, 'revision_expired')
  assert.equal(byId['t2__d'].status, 'revision_expired')
  assert.equal(byId['t1__a'].revisionExpiredAtMs, NOW)
  assert.equal(byId['t1__b'].status, 'need_revision', '窗口未过的行不得被误置过期')
  assert.equal(byId['t1__c'].status, 'revision_expired')

  const second = await expireRevisionRows(db, _, NOW)
  assert.equal(second.expired, 0, '重复执行必须幂等')
})

test('P1-01 落库后五桶闭合：已截止未交计入 overdue，不再算待修改', async () => {
  const { db, _, store } = createFakeDb(seedStore())
  await runRevisionExpiry(db, _, NOW)
  const task = store.tasks.find((item) => item._id === 't1')
  // t1：a=revision_expired、b=need_revision、c=revision_expired → 已交 0 / 待修改 1 / 已截止未交 2
  assert.deepEqual(task.stats, { submitted: 0, needRevision: 1, pending: 0, overdue: 2, total: 3 })
  const summarized = summarize({ need_revision: 1, revision_expired: 2 }, 3)
  assert.equal(summarized.closedUnsubmitted, 2)
  assert.equal(summarized.needRevision, 1)
  assert.equal(summarized.closed, true, '五桶之和必须等于登记人数')
  assert.equal(summarized.overdueByRevision, 2)
})

test('P1-01 扫描预算：超过单轮上限时标记 truncated，剩余行留待下一轮', async () => {
  const store = {
    tasks: [{ _id: 't9', status: 'closed', deadlineMs: NOW - HOUR, rosterCount: 3, rosterState: 'ready', stats: {} }],
    submissions: [
      { _id: 't9__a', taskId: 't9', status: 'need_revision', revisionDeadlineMs: NOW - 1 },
      { _id: 't9__b', taskId: 't9', status: 'need_revision', revisionDeadlineMs: NOW - 1 },
      { _id: 't9__c', taskId: 't9', status: 'need_revision', revisionDeadlineMs: NOW - 1 }
    ]
  }
  const { db, _, store: rows } = createFakeDb(store)
  const result = await expireRevisionRows(db, _, NOW, { pageSize: 2, maxRows: 2 })
  assert.equal(result.expired, 2)
  assert.equal(result.truncated, true)
  const left = rows.submissions.filter((row) => row.status === 'need_revision')
  assert.equal(left.length, 1, '未处理的行保持 need_revision 等下一轮')
})

test('P1-01 统计对账：名单未齐的任务标记 building 以便续跑', async () => {
  const store = {
    tasks: [{ _id: 't8', status: 'closed', deadlineMs: NOW - HOUR, rosterCount: 5, rosterState: 'ready', stats: {} }],
    submissions: [{ _id: 't8__a', taskId: 't8', status: 'need_revision', revisionDeadlineMs: NOW - 1 }]
  }
  const { db } = createFakeDb(store)
  const counted = await recountTaskStats(db, 't8', NOW, { checkRoster: true })
  assert.equal(counted.rosterFlagged, true)
  assert.equal(store.tasks[0].rosterState, 'building')
})

test('P1-01 结构回归：关任务与日维护都调用扫描落库，且更新条件带 revisionDeadlineMs 复查', () => {
  const scheduler = read('cloudfunctions/scheduler/index.js')
  assert.match(sliceFunction(scheduler, 'expireRevisions'), /C\.runRevisionExpiry\(db, _, now\)/)
  assert.match(sliceFunction(scheduler, 'closeTasks'), /await expireRevisions\(now\)/)
  assert.match(sliceFunction(scheduler, 'dailyMaintenance'), /await expireRevisions\(now\)/)
  // 条件不依赖任务状态，且更新时复查 revisionDeadlineMs（避免与 extendDeadline 并发误置）
  const maintenance = read('cloudfunctions/common/lib/maintenance.js')
  assert.match(maintenance, /status: 'need_revision', revisionDeadlineMs: _\.lte\(at\)/)
  assert.match(maintenance, /status: 'revision_expired'/)
  assert.match(maintenance, /revisionExpiredAtMs/)
  assert.ok(!/task\.status === 'closed'/.test(maintenance), '扫描不得以任务状态为条件')
  // worker 提供按需补扫入口
  const worker = read('cloudfunctions/worker/index.js')
  assert.match(sliceFunction(worker, 'expireRevisions'), /C\.runRevisionExpiry\(db, _, now\)/)
  assert.match(worker, /job === 'expireRevisions'/)
})

test('P1-01 结构回归：extendDeadline 按新截止重算 need_revision 与 revision_expired', () => {
  const admin = read('cloudfunctions/taskAdmin/index.js')
  const body = sliceFunction(admin, 'extendDeadline')
  assert.match(body, /revisionDeadlineMs = deadlineMs \+ C\.LIMITS\.defaultRevisionHours \* 3600 \* 1000/)
  // P2-13：修改期相关两组行统一交给 common，先顺延 need_revision 再恢复 revision_expired
  assert.match(body, /await C\.reopenRevisionRows\(db, task\._id, revisionDeadlineMs, now\)/)
  assert.match(body, /needRevision: revised\.needRevision/)
  assert.match(body, /revisionExpired: revised\.revisionExpired/)
  assert.match(body, /reopenRows\(task\._id, 'overdue', \{ status: 'pending'/)
  assert.match(body, /reopenRows\(task\._id, 'submitted_locked', \{ status: 'submitted'/)
})

test('P2-13 延期计数不重复：revision_expired 恢复后不再被 need_revision 命中', async () => {
  const store = {
    tasks: [{ _id: 't3', status: 'closed', deadlineMs: NOW - HOUR, rosterCount: 2, rosterState: 'ready', stats: {} }],
    submissions: [
      { _id: 't3__a', taskId: 't3', status: 'revision_expired', revisionDeadlineMs: NOW - 2 * HOUR },
      { _id: 't3__b', taskId: 't3', status: 'need_revision', revisionDeadlineMs: NOW - 1 }
    ]
  }
  const { db } = createFakeDb(store)
  const newDeadline = NOW + 2 * HOUR
  const counted = await reopenRevisionRows(db, 't3', newDeadline, NOW)
  assert.deepEqual(counted, { needRevision: 1, revisionExpired: 1 }, '两组行数必须互不重叠')
  // 落库结果仍然正确：两行都是 need_revision，窗口顺延到新截止
  store.submissions.forEach((row) => {
    assert.equal(row.status, 'need_revision')
    assert.equal(row.revisionDeadlineMs, newDeadline)
  })
  assert.equal(counted.needRevision + counted.revisionExpired, 2, '合计等于受影响行数，不虚高')
})

test('P2-13 结构回归：先顺延 need_revision 再恢复 revision_expired', () => {
  const maintenance = read('cloudfunctions/common/lib/maintenance.js')
  const body = sliceFunction(maintenance, 'reopenRevisionRows')
  const needAt = body.indexOf("updateStatusRows(db, taskId, 'need_revision'")
  const expiredAt = body.indexOf("updateStatusRows(db, taskId, 'revision_expired'")
  assert.ok(needAt >= 0 && expiredAt > needAt, '必须先统计/顺延原有 need_revision，再恢复 revision_expired')
})

test('P2-15 截断口径：恰好等于上限且无剩余时不误报 truncated', async () => {
  const store = {
    tasks: [{ _id: 't7', status: 'closed', deadlineMs: NOW - HOUR, rosterCount: 2, rosterState: 'ready', stats: {} }],
    submissions: [
      { _id: 't7__a', taskId: 't7', status: 'need_revision', revisionDeadlineMs: NOW - 1 },
      { _id: 't7__b', taskId: 't7', status: 'need_revision', revisionDeadlineMs: NOW - 1 }
    ]
  }
  const { db, _, store: rows } = createFakeDb(store)
  const result = await expireRevisionRows(db, _, NOW, { pageSize: 2, maxRows: 2 })
  assert.equal(result.scanned, 2)
  assert.equal(result.expired, 2)
  assert.equal(result.truncated, false, '已无剩余行时不得标记截断')
  assert.equal(rows.submissions.filter((row) => row.status === 'need_revision').length, 0)
})

test('P2-15 截断口径：仍有剩余行时标记 truncated（下一轮清空后恢复 false）', async () => {
  const store = {
    tasks: [{ _id: 't6', status: 'closed', deadlineMs: NOW - HOUR, rosterCount: 3, rosterState: 'ready', stats: {} }],
    submissions: [
      { _id: 't6__a', taskId: 't6', status: 'need_revision', revisionDeadlineMs: NOW - 1 },
      { _id: 't6__b', taskId: 't6', status: 'need_revision', revisionDeadlineMs: NOW - 1 },
      { _id: 't6__c', taskId: 't6', status: 'need_revision', revisionDeadlineMs: NOW - 1 }
    ]
  }
  const { db, _, store: rows } = createFakeDb(store)
  const first = await expireRevisionRows(db, _, NOW, { pageSize: 2, maxRows: 2 })
  assert.equal(first.truncated, true)
  const second = await expireRevisionRows(db, _, NOW, { pageSize: 2, maxRows: 2 })
  assert.equal(second.expired, 1)
  assert.equal(second.truncated, false, '剩余清空后必须回到 false')
  assert.equal(rows.submissions.filter((row) => row.status === 'need_revision').length, 0)
})

test('P2-15 文档口径：worker 注释与“1000 行上限、无时间预算”实现一致', () => {
  const worker = read('cloudfunctions/worker/index.js')
  const body = sliceFunction(worker, 'expireRevisions')
  assert.ok(!/40s 预算/.test(body), '不得再声称 40 秒时间预算')
  assert.match(body, /单轮上限（1000 行、无时间预算）/)
  assert.match(body, /truncated=true/)
})

test('P1-01 延期后五桶仍闭合：终态清空，超期行回到 need_revision', () => {
  // extendDeadline 的落库语义：overdue→pending、submitted_locked→submitted、
  // revision_expired/need_revision→need_revision（窗口顺延到新截止 +24h）
  const before = { pending: 1, need_revision: 0, submitted: 2, overdue: 1, revision_expired: 2 }
  const after = { pending: 1, need_revision: 2, submitted: 2 }
  const summarized = summarize(after, 5)
  assert.equal(summarized.needRevision, 2)
  assert.equal(summarized.submitted, 2)
  assert.equal(summarized.closedUnsubmitted, 0, '延期重开后不得残留已截止未交')
  assert.equal(summarized.closed, true)
  assert.ok(summarize(before, 6).closed, '延期前的原始五桶本身是闭合的')
})
