'use strict'

/** 第四轮 P2（上线前 16 项）回归：纯逻辑 + 结构断言 */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const C = require('../cloudfunctions/common')
const { drainBroadcast } = require('../cloudfunctions/common/lib/closeNotify')

const ROOT = path.join(__dirname, '..')
const read = (relative) => fs.readFileSync(path.join(ROOT, relative), 'utf8')

test('P2-8 CSV 公式注入：= + - @ 与制表符开头前置单引号', () => {
  assert.equal(C.csvEscape('=SUM(A1)'), "'=SUM(A1)")
  assert.equal(C.csvEscape('+86'), "'+86")
  assert.equal(C.csvEscape('-1'), "'-1")
  assert.equal(C.csvEscape('@cmd'), "'@cmd")
  assert.equal(C.csvEscape('\tfoo'), '\tfoo')
  assert.equal(C.csvEscape('\t=SUM(A1)'), "'\t=SUM(A1)")
  assert.equal(C.csvEscape(' =SUM(A1)'), "' =SUM(A1)")
  assert.equal(C.csvEscape('正常文本'), '正常文本')
  // 含逗号仍正确转义，且不重复加引号
  assert.equal(C.csvEscape('=a,b'), '"\'=a,b"')
})

test('P2-4/Y3 消息幂等键确定性：同一 userId+bizKey 生成相同 _id，不同输入不同', () => {
  const a = C.messageIdOf('u1', 'task_closed:t1:e1')
  const b = C.messageIdOf('u1', 'task_closed:t1:e1')
  const c = C.messageIdOf('u2', 'task_closed:t1:e1')
  const d = C.messageIdOf('u1', 'task_closed:t1:e2')
  assert.equal(a, b)
  assert.notEqual(a, c)
  assert.notEqual(a, d)
  assert.match(a, /^m_[0-9a-f]{30}$/)

  const messages = read('cloudfunctions/common/lib/messages.js')
  assert.match(messages, /data\._id = messageIdOf\(message\.userId, bizKey\)/)
  const scheduler = read('cloudfunctions/scheduler/index.js')
  assert.match(scheduler, /task_closed:\$\{task\._id\}:e\$\{task\.closeEpoch \|\| 1\}/)
  assert.match(scheduler, /closeEpoch: \(task\.closeEpoch \|\| 0\) \+ 1/)
  const worker = read('cloudfunctions/worker/index.js')
  assert.match(worker, /task_closed:\$\{(?:task|leased)\._id\}:e\$\{(?:task|leased)\.closeEpoch \|\| 1\}/)
  const admin = read('cloudfunctions/taskAdmin/index.js')
  assert.match(admin, /task_changed:\$\{now\}:\$\{C\.newTraceId\(\)/)
})

test('P2-5 催办限频只统计已发送记录', () => {
  const admin = read('cloudfunctions/taskAdmin/index.js')
  assert.match(admin, /type: 'manual_urge',\s*\n\s*status: 'sent',\s*\n\s*createdAtMs: _\.gt\(now - C\.LIMITS\.urgeIntervalMs\)/)
})

test('P2-1 导出附件扫描上限覆盖 2000×30', () => {
  assert.ok(C.LIMITS.maxParticipants * C.LIMITS.maxFilesPerTask >= 60000)
  const exporter = read('cloudfunctions/exportSvc/index.js')
  assert.match(exporter, /maxScan: Math\.min\(C\.LIMITS\.maxParticipants \* C\.LIMITS\.maxFilesPerTask, 100000\)/)
  assert.ok(!/maxScan: 20000/.test(exporter))
})

test('P2-10 客户端不再直连云存储临时链接', () => {
  const util = read('miniprogram/utils/file.js')
  assert.ok(!/getTempFileURL/.test(util), '客户端不得保留 getTempFileURL')
  assert.match(util, /async function openFile\(file, getUrl\)/)
  const page = read('miniprogram/pages/user/task-detail/index.js')
  assert.match(page, /fileService\.getFileUrl\(target\.id, 'preview'\)/)
})

test('P2-16 已截止任务追加参与人落 overdue', () => {
  const admin = read('cloudfunctions/taskAdmin/index.js')
  const worker = read('cloudfunctions/worker/index.js')
  ;[admin, worker].forEach((source) => {
    assert.match(source, /const initialStatus = C\.isTaskClosed\(task, now\) \? 'overdue' : 'pending'/)
  })
  assert.equal(C.isTaskClosed({ status: 'closed', deadlineMs: Date.now() - 1 }, Date.now()), true)
})

test('P2-17 临时链接有效期统一 2 小时，文件保留期单独返回', () => {
  assert.equal(C.LIMITS.tempUrlTtlMs, 2 * 60 * 60 * 1000)
  assert.match(read('cloudfunctions/fileSvc/index.js'), /expireAtMs: Date\.now\(\) \+ C\.LIMITS\.tempUrlTtlMs/)
  const exporter = read('cloudfunctions/exportSvc/index.js')
  assert.match(exporter, /linkExpireAt: C\.formatDateTime\(Date\.now\(\) \+ C\.LIMITS\.tempUrlTtlMs\)/)
})

test('P2-19 隐私同意持久化：服务端落库并在登录返回', () => {
  const auth = read('cloudfunctions/auth/index.js')
  assert.match(auth, /privacyAgreedAtMs/)
  assert.match(auth, /if \(privacyAgreed && !user\.privacyAgreedAtMs\) patch\.privacyAgreedAtMs = now/)
  assert.match(auth, /privacyAgreed: !!user\.privacyAgreedAtMs/)
  assert.match(read('miniprogram/services/auth.js'), /privacyAgreed: !!privacyAgreed/)
  assert.match(read('miniprogram/pages/login/index.js'), /app\.login\(this\.data\.agreed\)/)
  assert.match(read('miniprogram/app.js'), /privacyAgreed: !!data\.privacyAgreed/)
})

test('N1 日维护名单回退条件不再是恒假', () => {
  // 对账口径已抽到 common（P1-01 与修改期过期落库共用），条件本身仍在
  const maintenance = read('cloudfunctions/common/lib/maintenance.js')
  assert.match(maintenance, /summary\.sum < \(task\.rosterCount \|\| 0\)/)
  assert.ok(!/task\.rosterCount \|\| 0\) > summary\.total/.test(maintenance))
  const scheduler = read('cloudfunctions/scheduler/index.js')
  assert.match(scheduler, /C\.recountTaskStats\(db, task\._id, now, \{ checkRoster: true \}\)/)
})

test('N4 审计日志展示可读 detail（含导出行数）', () => {
  const text = C.formatAuditDetail({ exportId: 'e1', format: 'xlsx', rowCount: 123, size: 2.5 * 1024 * 1024 })
  assert.match(text, /行数 123/)
  assert.match(text, /格式 xlsx/)
  assert.match(text, /大小 2\.5MB/)
  assert.equal(C.formatAuditDetail(null), '')
  const admin = read('cloudfunctions/taskAdmin/index.js')
  assert.match(admin, /detailText: C\.formatAuditDetail\(row\.detail\)/)
  assert.match(read('miniprogram/pages/admin/task-stats/index.wxml'), /item\.detailText/)
})

test('N6 云函数依赖精确锁定 + lockfile 已提交', () => {
  const functions = ['auth', 'exportSvc', 'fileSvc', 'msgSvc', 'scheduler', 'submitSvc', 'taskAdmin', 'taskUser', 'worker']
  functions.forEach((name) => {
    const pkg = JSON.parse(read(`cloudfunctions/${name}/package.json`))
    assert.equal(pkg.dependencies['wx-server-sdk'], '4.0.3', `${name} 必须精确锁定 wx-server-sdk`)
    assert.ok(fs.existsSync(path.join(ROOT, `cloudfunctions/${name}/package-lock.json`)), `${name} 缺少 package-lock.json`)
  })
  const exporter = JSON.parse(read('cloudfunctions/exportSvc/package.json'))
  assert.equal(exporter.dependencies.exceljs, '4.4.0')
})

test('Y2 截止通知查询使用等值标记，不再 neq + orderBy', () => {
  const scheduler = read('cloudfunctions/scheduler/index.js')
  assert.match(scheduler, /where\(\{ status: 'closed', closedNotified: false \}\)/)
  assert.ok(!/closedNotified: _\.neq\(true\)/.test(scheduler))
  const indexes = JSON.parse(read('tools/db/indexes.json'))
  const index = indexes.indexes.find((item) => item.name === 'idx_status_closed_notify')
  assert.ok(index, '缺少截止通知索引')
  assert.deepEqual(index.keys.map((key) => key.field), ['status', 'closedNotified', 'closedNotifyTouchedAtMs'])
})

test('Y3 截止通知租约：scheduler 与 worker 都受租约保护', () => {
  ;['cloudfunctions/scheduler/index.js', 'cloudfunctions/worker/index.js'].forEach((relative) => {
    const source = read(relative)
    assert.match(source, /closedNotifyLeaseUntilMs/)
    assert.match(source, /closedNotifyRunner/)
  })
})

test('Y4 fileSvc 统一 media.js 口径，无 isMediaHidden 双口径', () => {
  const fileSvc = read('cloudfunctions/fileSvc/index.js')
  assert.match(fileSvc, /C\.isReviewNeeded\(file\)/)
  assert.match(fileSvc, /C\.decorateFile\(file\)/)
  assert.ok(!/isMediaHidden/.test(fileSvc))
})

test('P2-2 截止通知查询与索引完全一致，不追加 _id 排序', () => {
  const scheduler = read('cloudfunctions/scheduler/index.js')
  const notifyStart = scheduler.indexOf('async function notifyPendingClosedTasks')
  const notifyBlock = scheduler.slice(notifyStart, notifyStart + 700)
  assert.match(notifyBlock, /orderBy\('closedNotifyTouchedAtMs', 'asc'\)/)
  assert.ok(!/orderBy\('_id'/.test(notifyBlock), '截止通知查询不得追加 _id 排序，否则索引失配')
  const indexes = JSON.parse(read('tools/db/indexes.json'))
  const index = indexes.indexes.find((item) => item.name === 'idx_status_closed_notify')
  assert.deepEqual(index.keys.map((key) => key.field), ['status', 'closedNotified', 'closedNotifyTouchedAtMs'])
})

test('P2-1 bench 可复现：根依赖含 exceljs 且脚本有回退提示', () => {
  const pkg = JSON.parse(read('package.json'))
  assert.equal(pkg.devDependencies.exceljs, '4.4.0')
  assert.equal(pkg.scripts.bench, 'node tools/bench-export.mjs')
  const bench = read('tools/bench-export.mjs')
  assert.match(bench, /function loadExcelJS/)
  assert.match(bench, /缺少 exceljs/)
  assert.match(bench, /exportSvc\/node_modules\/exceljs/)
})

test('P1-1 drainBroadcast：取到空页才 done，预算耗尽保持游标', async () => {
  const rows = Array.from({ length: 250 }, (_, i) => ({ _id: `u${i}`, updatedAtMs: 1 }))
  let clock = 0
  const result = await drainBroadcast({
    cursor: null,
    pageSize: 100,
    deadline: 0,
    now: () => clock,
    fetchPage: async () => {
      clock += 1
      return { items: rows.slice(0, 100), nextCursor: { v: 1, id: 'u99' } }
    },
    sendBatch: async (items) => items.length
  })
  assert.equal(result.done, false)
  assert.equal(result.sent, 0)
  assert.equal(result.cursor, null)
})
