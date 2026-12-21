'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const {
  buildExportHeader,
  buildExportRows,
  formatFileList,
  csvEscape,
  buildCsv
} = require('../cloudfunctions/common/lib/exportRows')

const NOW = 1766300000000

const TASK = {
  _id: 'task1',
  status: 'closed',
  deadlineMs: NOW - 1000,
  rules: [
    { key: 'r1', label: '身份证正面', required: true },
    { key: 'r2', label: '报名表', required: true }
  ]
}

function row(overrides) {
  return Object.assign(
    {
      _id: 'task1__u1',
      taskId: 'task1',
      userId: 'u1',
      status: 'submitted',
      satisfied: true,
      version: 2,
      ruleCounts: { r1: 1, r2: 1 },
      firstSubmittedAt: NOW - 7200000,
      submittedAt: NOW - 3600000,
      revisionDeadline: null,
      reviewNote: '',
      userSnapshot: { name: '张三', dept: '2023级计算机1班', studentNo: '2023001', phone: '13800138000' }
    },
    overrides
  )
}

test('导出表头：9 个基础列 + 每分组一列 + 3 个尾部列（需求 12.3）', () => {
  const header = buildExportHeader(TASK)
  assert.equal(header.length, 9 + TASK.rules.length + 3)
  assert.deepEqual(header.slice(0, 5), ['序号', '姓名', '部门', '学号/工号', '手机号'])
  assert.equal(header[9], '身份证正面(个)')
  assert.equal(header[10], '报名表(个)')
  assert.deepEqual(header.slice(-3), ['文件清单', '退回原因', '修改截止时间'])
})

test('导出行：行数 = 名单行数（含未交者），列数与表头一致', () => {
  const submissions = [
    row(),
    row({
      _id: 'task1__u2',
      userId: 'u2',
      status: 'pending',
      satisfied: false,
      ruleCounts: { r1: 0, r2: 0 },
      version: 0,
      firstSubmittedAt: null,
      submittedAt: null,
      userSnapshot: { name: '李四', dept: '2023级计算机2班', studentNo: '', phone: '' }
    })
  ]
  const rows = buildExportRows({ task: TASK, submissions, filesBySubmission: {}, nowMs: NOW })
  assert.equal(rows.length, 2)
  assert.equal(rows[0].length, buildExportHeader(TASK).length)
  assert.equal(rows[0][0], 1)
  assert.equal(rows[1][0], 2)
  // 排序按姓名：张三 vs 李四（zh 排序）
  const names = rows.map((r) => r[1]).sort()
  assert.deepEqual(names, ['张三', '李四'].sort())
  const zhangsan = rows.find((r) => r[1] === '张三')
  assert.equal(zhangsan[5], '已提交（已截止）')
  const lisi = rows.find((r) => r[1] === '李四')
  assert.equal(lisi[5], '已截止（未交）')
  assert.equal(lisi[8], 0)
})

test('导出行：待修改态标签与退回原因、修改截止时间', () => {
  const submissions = [
    row({
      status: 'need_revision',
      satisfied: false,
      reviewNote: '报名表缺签字',
      revisionDeadline: NOW + 3600000
    })
  ]
  const rows = buildExportRows({ task: TASK, submissions, filesBySubmission: {}, nowMs: NOW })
  assert.equal(rows[0][5], '待修改')
  assert.equal(rows[0][rows[0].length - 2], '报名表缺签字')
  assert.notEqual(rows[0][rows[0].length - 1], '')
})

test('文件清单格式：分组名：文件名（大小）；换行分隔', () => {
  const files = [
    { ruleKey: 'r1', fileName: '2023001_张三_身份证.jpg', size: 1.2 * 1024 * 1024, status: 'active' },
    { ruleKey: 'r2', fileName: '2023001_张三_报名表.pdf', size: 0.8 * 1024 * 1024, status: 'active' },
    { ruleKey: 'r2', fileName: '已删除.pdf', size: 1024, status: 'deleted' }
  ]
  const text = formatFileList(files, TASK.rules)
  assert.equal(text, '身份证正面：2023001_张三_身份证.jpg（1.2MB）\n报名表：2023001_张三_报名表.pdf（0.8MB）')
})

test('CSV 转义：逗号 / 引号 / 换行', () => {
  assert.equal(csvEscape('普通'), '普通')
  assert.equal(csvEscape('a,b'), '"a,b"')
  assert.equal(csvEscape('a"b'), '"a""b"')
  assert.equal(csvEscape('a\nb'), '"a\nb"')
  assert.equal(csvEscape(null), '')
})

test('CSV 组装：UTF-8 BOM + CRLF + 转义', () => {
  const csv = buildCsv(['姓名', '备注'], [['张三', 'a,b'], ['李四', '正常']])
  assert.equal(csv.charCodeAt(0), 0xfeff)
  assert.equal(csv.indexOf('\r\n') > 0, true)
  assert.match(csv, /"a,b"/)
})
