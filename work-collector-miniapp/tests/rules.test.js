'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.join(__dirname, '..')

function readJson(relativePath) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, relativePath), 'utf8'))
}

test('数据库集合：10 个集合，全部 read/write false', () => {
  const doc = readJson('tools/db/collections.json')
  assert.equal(doc.collections.length, 10)
  const names = doc.collections.map((item) => item.name)
  assert.deepEqual(names.sort(), [
    'audit_logs',
    'config',
    'exports',
    'messages',
    'reminder_logs',
    'reminders',
    'submission_files',
    'submissions',
    'tasks',
    'users'
  ])
  doc.collections.forEach((item) => {
    assert.deepEqual(item.rules, { read: false, write: false }, `${item.name} 必须关闭客户端读写`)
  })
})

test('索引定义：引用集合存在、名称唯一、字段非空', () => {
  const collections = readJson('tools/db/collections.json').collections.map((item) => item.name)
  const doc = readJson('tools/db/indexes.json')
  const seen = new Set()
  assert.ok(doc.indexes.length >= 20)
  doc.indexes.forEach((index) => {
    assert.equal(collections.indexOf(index.collection) >= 0, true, `${index.name} 集合不存在`)
    const key = `${index.collection}.${index.name}`
    assert.equal(seen.has(key), false, `索引重复 ${key}`)
    seen.add(key)
    assert.ok(index.keys.length > 0)
    index.keys.forEach((item) => {
      assert.ok(item.field)
      assert.equal(['asc', 'desc'].indexOf(item.order) >= 0, true)
    })
  })
})

test('关键查询索引覆盖（P2-14）：扫表查询必须有索引前缀覆盖', () => {
  const doc = readJson('tools/db/indexes.json')
  const keyFields = (index) => index.keys.map((item) => item.field)
  const covers = (index, want) => keyFields(index).slice(0, want.length).join(',') === want.join(',')
  const required = doc.required || []
  assert.ok(required.length >= 4, '缺少必需索引清单')
  required.forEach((item) => {
    const hit = doc.indexes.some((index) => index.collection === item.collection && covers(index, item.fields))
    assert.equal(hit, true, `缺少索引：${item.collection}(${item.fields.join(', ')})`)
  })
  // 定时扫描 need_revision + revisionDeadlineMs 不带 taskId，必须有不含 taskId 前缀的复合索引
  const scan = required.find((item) => item.collection === 'submissions' && item.fields.indexOf('revisionDeadlineMs') >= 0)
  assert.deepEqual(scan.fields, ['status', 'revisionDeadlineMs'])
  const found = doc.indexes.find((index) => index.collection === 'submissions' && index.name === 'idx_status_revision_deadline')
  assert.ok(found, '缺少 idx_status_revision_deadline')
  assert.deepEqual(keyFields(found), ['status', 'revisionDeadlineMs'])
})

test('定时触发器：closeTasks / scanReminders / dailyMaintenance 均为 7 段 cron', () => {
  const doc = readJson('cloudfunctions/scheduler/config.json')
  const names = doc.triggers.map((item) => item.name)
  assert.deepEqual(names, ['closeTasks', 'scanReminders', 'dailyMaintenance'])
  doc.triggers.forEach((trigger) => {
    assert.equal(trigger.type, 'timer')
    assert.equal(trigger.config.trim().split(/\s+/).length, 7, `${trigger.name} cron 需 7 段`)
  })
})

test('project.config.json 使用占位 AppID，不包含真实密钥', () => {
  const doc = readJson('project.config.json')
  assert.match(doc.appid, /^wx0{10,}$/)
  assert.equal(doc.miniprogramRoot, 'miniprogram/')
  assert.equal(doc.cloudfunctionRoot, 'cloudfunctions/')
  const text = JSON.stringify(doc).toLowerCase()
  assert.equal(text.indexOf('secret'), -1)
  assert.equal(text.indexOf('appsecret'), -1)
})

test('小程序配置：云环境与订阅模板均为占位值', () => {
  const config = require('../miniprogram/utils/config')
  assert.equal(config.CLOUD_ENV, 'YOUR_CLOUD_ENV_ID')
  assert.equal(config.SUBSCRIBE_TEMPLATE_IDS.deadline, '')
  assert.equal(config.SUBSCRIBE_TEMPLATE_IDS.revision, '')
})

test('云函数依赖 common 共享库（scheduler/worker 同样）', () => {
  const functions = fs
    .readdirSync(path.join(ROOT, 'cloudfunctions'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== 'common')
    .map((entry) => entry.name)
  assert.deepEqual(functions.sort(), [
    'auth',
    'exportSvc',
    'fileSvc',
    'msgSvc',
    'scheduler',
    'submitSvc',
    'taskAdmin',
    'taskUser',
    'worker'
  ])
  functions.forEach((name) => {
    const pkg = readJson(`cloudfunctions/${name}/package.json`)
    assert.equal(pkg.dependencies['@collector/common'], 'file:../common', `${name} 未依赖 common`)
    assert.ok(pkg.dependencies['wx-server-sdk'], `${name} 缺少 wx-server-sdk`)
  })
  const exportPkg = readJson('cloudfunctions/exportSvc/package.json')
  assert.ok(exportPkg.dependencies.exceljs)
})
