'use strict'

/**
 * 第五阶段评审 P1 项的结构回归：这些能力依赖云数据库/云函数运行时，
 * 沙箱内无法做真实集成，用源码约束确保关键接线不会被改回旧实现。
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.join(__dirname, '..')
const read = (relative) => fs.readFileSync(path.join(ROOT, relative), 'utf8')

test('P1-5 提醒：已提交用户写 skipped_satisfied 日志', () => {
  const source = read('cloudfunctions/scheduler/index.js')
  assert.match(source, /'submitted', 'submitted_locked'/)
  assert.match(source, /shouldSkipThreshold\(row\)/)
  assert.match(source, /summary\.skippedSatisfied/)
})

test('P1-7 角色实时判定：业务入口使用 resolveActor', () => {
  ;['taskAdmin', 'taskUser', 'fileSvc', 'submitSvc', 'msgSvc', 'exportSvc'].forEach((fn) => {
    const source = read(`cloudfunctions/${fn}/index.js`)
    assert.match(source, /resolveActor\(db, OPENID, config\)/, `${fn} 未使用白名单实时角色`)
    assert.ok(!/const role = C\.roleOf\(user\)/.test(source), `${fn} 仍在用 users.role 鉴权`)
  })
})

test('P1-8 名单：发布先 building，失败可 repairRoster 续跑', () => {
  const admin = read('cloudfunctions/taskAdmin/index.js')
  assert.match(admin, /rosterState: 'building'/)
  assert.match(admin, /case 'repairRoster'/)
  const worker = read('cloudfunctions/worker/index.js')
  assert.match(worker, /rosterState === 'ready'/)
  const scheduler = read('cloudfunctions/scheduler/index.js')
  // 统计对账已收敛到 common 的共享实现（P1-01），日维护只负责调度
  const maintenance = read('cloudfunctions/common/lib/maintenance.js')
  assert.match(maintenance, /patch\.rosterState = 'building'/)
  assert.match(scheduler, /C\.recountTaskStats\(db, task\._id, now, \{ checkRoster: true \}\)/)
  // N5：必须断言真实条件（raw 计数之和小于登记人数），不能只匹配无关的 building 赋值
  assert.match(maintenance, /summary\.sum < \(task\.rosterCount \|\| 0\)/)
})

test('P1-9 审计入口：管理端可加载 listAudit', () => {
  const service = read('miniprogram/services/adminTask.js')
  assert.match(service, /function listAudit/)
  const page = read('miniprogram/pages/admin/task-stats/index.js')
  assert.match(page, /loadAudit/)
  const wxml = read('miniprogram/pages/admin/task-stats/index.wxml')
  assert.match(wxml, /操作日志/)
})

test('P1-6 图片复核：待复核列表 + 人工通过/下架 + 每日降级', () => {
  const fileSvc = read('cloudfunctions/fileSvc/index.js')
  assert.match(fileSvc, /listMediaPending/)
  assert.match(fileSvc, /reviewMedia/)
  const scheduler = read('cloudfunctions/scheduler/index.js')
  assert.match(scheduler, /mediaCheck: 'unknown'/)
  const wxml = read('miniprogram/pages/admin/task-stats/index.wxml')
  assert.match(wxml, /图片复核/)
})

test('P1-11 导出僵死回收：读取/创建/日维护三处置失败', () => {
  const source = read('cloudfunctions/exportSvc/index.js')
  assert.match(source, /EXPORT_STALE_MS = C\.LIMITS\.exportStaleMs/)
  assert.equal((source.match(/status: 'failed'/g) || []).length >= 2, true)
  const scheduler = read('cloudfunctions/scheduler/index.js')
  assert.match(scheduler, /C\.LIMITS\.exportStaleMs/)
  assert.match(scheduler, /summary\.staleExports/)
})
