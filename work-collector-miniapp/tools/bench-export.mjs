'use strict'

/**
 * P2-5 导出压测：2000 人 × 30 文件（60000 行附件）时，纯组装 + ExcelJS 生成的真实耗时。
 * 运行：node tools/bench-export.mjs
 * 说明：不连接云数据库，DB 600 次分页查询的耗时需在真实云环境压测。
 */
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const C = require('../cloudfunctions/common')

/** P2-1：干净仓库直接 `npm install`（根 devDependency 已含 exceljs）即可复现；也兼容只装了 exportSvc 的场景 */
function loadExcelJS() {
  try {
    return require('exceljs')
  } catch (err) {
    try {
      return require('../cloudfunctions/exportSvc/node_modules/exceljs')
    } catch (inner) {
      console.error('[bench] 缺少 exceljs：请在根目录执行 npm install，或 (cd cloudfunctions/exportSvc && npm ci)')
      process.exit(1)
    }
  }
}

const ExcelJS = loadExcelJS()

const USER_COUNT = 2000
const FILES_PER_USER = 30
const NOW = Date.now()
const task = {
  _id: 'bench-task',
  title: '压测任务',
  deadlineMs: NOW + 3600 * 1000,
  rules: [{ key: 'r1', label: '证明材料', required: true, minCount: 1 }]
}

const submissions = []
const filesBySubmission = {}
for (let i = 0; i < USER_COUNT; i += 1) {
  const id = `bench-task__u${i}`
  submissions.push({
    _id: id,
    taskId: task._id,
    userId: `u${i}`,
    status: i % 5 === 0 ? 'overdue' : 'submitted_locked',
    satisfied: i % 5 !== 0,
    fileCount: FILES_PER_USER,
    ruleCounts: { r1: FILES_PER_USER },
    version: 1,
    firstSubmittedAt: new Date(NOW - 3600 * 1000),
    submittedAt: new Date(NOW - 60 * 1000),
    userSnapshot: { name: `用户${String(i).padStart(4, '0')}`, dept: '办公室', studentNo: `S${i}`, phone: '13800000000' }
  })
  filesBySubmission[id] = Array.from({ length: FILES_PER_USER }, (_, j) => ({
    _id: `${id}_f${j}`,
    submissionId: id,
    ruleKey: 'r1',
    fileName: `证明材料_${i}_${j}.pdf`,
    ext: 'pdf',
    size: 1024 * 1024,
    mediaCheck: 'pass',
    status: 'active'
  }))
}

const t0 = performance.now()
const header = C.buildExportHeader(task)
const rows = C.buildExportRows({ task, submissions, filesBySubmission, nowMs: NOW })
const t1 = performance.now()

const workbook = new ExcelJS.Workbook()
const sheet = workbook.addWorksheet('材料清单')
sheet.addRow(header)
rows.forEach((row) => sheet.addRow(row))
const t2 = performance.now()
const buffer = await workbook.xlsx.writeBuffer()
const t3 = performance.now()

const result = {
  users: USER_COUNT,
  files: USER_COUNT * FILES_PER_USER,
  exportedRows: rows.length,
  buildRowsMs: Math.round(t1 - t0),
  exceljsAddRowsMs: Math.round(t2 - t1),
  exceljsWriteMs: Math.round(t3 - t2),
  totalMs: Math.round(t3 - t0),
  bufferMB: Math.round((buffer.length / 1024 / 1024) * 10) / 10
}
console.log(JSON.stringify(result, null, 2))
