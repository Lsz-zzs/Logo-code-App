'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const {
  normalizeExt,
  acceptExtOf,
  expandTemplate,
  buildNamingExample,
  validateFileName,
  validateFileExt,
  validateFileSize,
  validateFileCount,
  validateTotalFiles,
  validateFileAgainstRule,
  validateReminderOffsets,
  validateRule,
  validateTaskForPublish,
  validateProfile,
  validateRevisionInput
} = require('../cloudfunctions/common/lib/validate')

const NOW = 1766300000000 // 2025-12-21 前后，仅用于日期占位
const USER = { name: '张三', studentNo: '2023001', dept: '2023级计算机1班' }

function task(overrides) {
  return Object.assign(
    {
      title: '2026届毕业生信息采集',
      description: '请按下表准备材料',
      deadlineMs: NOW + 3600 * 1000,
      scopeType: 'all',
      rules: [
        {
          key: 'r1',
          label: '身份证正面',
          fileType: 'image',
          required: true,
          minCount: 1,
          maxCount: 2,
          maxSizeMB: 10,
          naming: { mode: 'none' }
        }
      ],
      reminderOffsets: [1440, 60],
      reminderEnabled: true
    },
    overrides
  )
}

test('扩展名与类型映射', () => {
  assert.equal(normalizeExt('a.PDF'), 'pdf')
  assert.equal(normalizeExt('noext'), '')
  assert.deepEqual(acceptExtOf('image'), ['jpg', 'jpeg', 'png', 'webp'])
  assert.deepEqual(acceptExtOf('word'), ['doc', 'docx'])
  assert.deepEqual(acceptExtOf('unknown'), [])
})

test('类型校验：图片分组拒绝 gif/pdf/docx（AC-C-03）', () => {
  const rule = { fileType: 'image' }
  assert.equal(validateFileExt('a.jpg', rule).ok, true)
  assert.deepEqual(validateFileExt('a.gif', rule), {
    ok: false,
    code: 'E_FILE_TYPE',
    message: '仅支持 jpg/jpeg/png/webp'
  })
  assert.equal(validateFileExt('a.pdf', rule).ok, false)
  assert.equal(validateFileExt('a.docx', rule).ok, false)
})

test('大小校验：含上限与当前值（AC-C-04）', () => {
  assert.deepEqual(validateFileSize(8 * 1024 * 1024, 5), {
    ok: false,
    code: 'E_FILE_SIZE',
    message: '单个文件不能超过 5MB，当前 8.0MB'
  })
  assert.equal(validateFileSize(Math.round(4.9 * 1024 * 1024), 5).ok, true)
  assert.equal(validateFileSize(0, 5).ok, false)
})

test('数量校验：分组上限提示已上传数（AC-C-02）', () => {
  const result = validateFileCount({ maxCount: 2 }, 2, 0)
  assert.equal(result.ok, false)
  assert.equal(result.message, '该分组最多 2 个文件，已上传 2 个')
  // uploading 也占用名额，防并发超额
  assert.equal(validateFileCount({ maxCount: 2 }, 1, 1).ok, false)
})

test('总量校验：第 31 个文件被拒（AC-C-06）', () => {
  assert.equal(validateTotalFiles(30).ok, false)
  assert.equal(validateTotalFiles(30).message, '单个任务最多 30 个文件')
  assert.equal(validateTotalFiles(29).ok, true)
})

test('命名模板：合规通过，不合规提示示例（AC-D-01/D-02）', () => {
  const naming = {
    mode: 'template',
    template: '{学号}_{姓名}_报名表',
    position: 'prefix',
    example: '2023001_张三_报名表.pdf'
  }
  assert.equal(validateFileName('2023001_张三_报名表.pdf', naming, USER, NOW).ok, true)
  const bad = validateFileName('报名表.pdf', naming, USER, NOW)
  assert.equal(bad.ok, false)
  assert.equal(bad.message, '命名不符合要求，请使用：2023001_张三_报名表.pdf')
})

test('命名模板：缺学号时阻断并引导补全（AC-D-05 / Q6）', () => {
  const naming = { mode: 'template', template: '{学号}_{姓名}_报名表', position: 'prefix' }
  const result = validateFileName('张三_报名表.pdf', naming, { name: '张三' }, NOW)
  assert.equal(result.ok, false)
  assert.equal(result.code, 'E_PROFILE_REQUIRED')
  assert.equal(result.message, '请先在个人资料补充学号')
})

test('命名正则：合法与非法（AC-D-03/D-04）', () => {
  const naming = { mode: 'regex', regex: '^\\d{7}_.+\\.(pdf)$', example: '1234567_证明.pdf' }
  assert.equal(validateFileName('1234567_证明.pdf', naming, USER, NOW).ok, true)
  assert.equal(validateFileName('abc.pdf', naming, USER, NOW).ok, false)
  const invalid = validateFileName('abc.pdf', { mode: 'regex', regex: '([', example: 'x.pdf' }, USER, NOW)
  assert.equal(invalid.message, '正则表达式不合法')
})

test('命名：不限制时任意合法文件名通过（AC-D-07）', () => {
  assert.equal(validateFileName('随便起的名字.pdf', { mode: 'none' }, USER, NOW).ok, true)
  assert.equal(validateFileName('a.pdf', null, USER, NOW).ok, true)
})

test('模板展开与示例合成（AC-D-06）', () => {
  assert.equal(expandTemplate('{姓名}_{日期}_体检表', USER, NOW), `张三_${require('../cloudfunctions/common/lib/time').formatDateDigit(NOW)}_体检表`)
  const example = buildNamingExample({ mode: 'template', template: '{姓名}_{日期}_体检表' }, USER, NOW, 'pdf')
  assert.match(example, /^张三_\d{8}_体检表\.pdf$/)
})

test('综合校验顺序：类型 → 大小 → 数量 → 命名', () => {
  const rule = {
    fileType: 'image',
    maxCount: 2,
    maxSizeMB: 5,
    naming: { mode: 'template', template: '{学号}_{姓名}', position: 'prefix' }
  }
  const typeErr = validateFileAgainstRule({
    fileName: 'a.pdf',
    sizeBytes: 10 * 1024 * 1024,
    rule,
    user: USER,
    nowMs: NOW,
    activeCount: 2
  })
  assert.equal(typeErr.code, 'E_FILE_TYPE')
  const sizeErr = validateFileAgainstRule({
    fileName: 'a.jpg',
    sizeBytes: 10 * 1024 * 1024,
    rule,
    user: USER,
    nowMs: NOW,
    activeCount: 0
  })
  assert.equal(sizeErr.code, 'E_FILE_SIZE')
  const countErr = validateFileAgainstRule({
    fileName: '2023001_张三.jpg',
    sizeBytes: 1024,
    rule,
    user: USER,
    nowMs: NOW,
    activeCount: 2
  })
  assert.equal(countErr.code, 'E_RULE_VIOLATION')
  const nameErr = validateFileAgainstRule({
    fileName: '张三.jpg',
    sizeBytes: 1024,
    rule,
    user: USER,
    nowMs: NOW,
    activeCount: 0
  })
  assert.equal(nameErr.code, 'E_FILE_NAME')
})

test('提醒阈值：最多 3 个、不小于 10 分钟（AC-H-01/H-02）', () => {
  assert.equal(validateReminderOffsets([1440, 60]).ok, true)
  assert.equal(validateReminderOffsets([1440, 60, 30]).ok, true)
  assert.deepEqual(validateReminderOffsets([1440, 60, 30, 10]), {
    ok: false,
    field: 'reminderOffsets',
    message: '最多 3 个提醒'
  })
  assert.deepEqual(validateReminderOffsets([5]), {
    ok: false,
    field: 'reminderOffsets',
    message: '阈值不得小于 10 分钟'
  })
  assert.equal(validateReminderOffsets([60, 60]).ok, false)
})

test('发布校验：名称/截止/分组/总量（AC-B-02/B-03/B-04）', () => {
  const now = NOW
  assert.deepEqual(validateTaskForPublish(task({ title: '   ' }), now).errors[0], {
    field: 'title',
    message: '任务名称不能为空'
  })
  assert.equal(
    validateTaskForPublish(task({ title: '字'.repeat(41) }), now).errors[0].message,
    '任务名称不能超过 40 字'
  )
  assert.equal(
    validateTaskForPublish(task({ deadlineMs: now + 5 * 60 * 1000 }), now).errors.some((e) => e.message === '截止时间需晚于当前时间至少 10 分钟'),
    true
  )
  assert.equal(
    validateTaskForPublish(task({ rules: [] }), now).errors.some((e) => e.message === '至少需要 1 个附件要求'),
    true
  )
  const tooMany = task({
    rules: [
      { key: 'a', label: 'A', fileType: 'pdf', required: true, minCount: 0, maxCount: 20, maxSizeMB: 10 },
      { key: 'b', label: 'B', fileType: 'pdf', required: true, minCount: 0, maxCount: 20, maxSizeMB: 10 }
    ]
  })
  assert.equal(
    validateTaskForPublish(tooMany, now).errors.some((e) => e.message === '单个任务最多 30 个文件'),
    true
  )
  assert.equal(validateTaskForPublish(task({ deadlineMs: now + 11 * 60 * 1000 }), now).ok, true)
})

test('发布校验：指定人员至少 1 人、上限 2000（AC-B-09）', () => {
  assert.equal(
    validateTaskForPublish(task({ scopeType: 'assigned', participantIds: [] }), NOW).errors.some(
      (e) => e.message === '请选择至少 1 名参与人'
    ),
    true
  )
  const tooMany = Array.from({ length: 2001 }, (_, i) => `u${i}`)
  assert.equal(
    validateTaskForPublish(task({ scopeType: 'assigned', participantIds: tooMany }), NOW).errors.some(
      (e) => e.message === '最多选择 2000 人'
    ),
    true
  )
})

test('发布校验：单文件上限越界与正则错误（AC-C-05）', () => {
  const rule = {
    key: 'r1',
    label: '身份证',
    fileType: 'image',
    required: true,
    minCount: 1,
    maxCount: 2,
    maxSizeMB: 25,
    naming: { mode: 'none' }
  }
  assert.equal(validateRule(rule, 0).some((e) => e.message === '单文件上限需在 1–20MB 之间'), true)
  const regexRule = Object.assign({}, rule, {
    maxSizeMB: 10,
    naming: { mode: 'regex', regex: '([', example: 'a.pdf' }
  })
  assert.equal(validateRule(regexRule, 0).some((e) => e.message === '正则表达式不合法'), true)
  const badExample = Object.assign({}, rule, {
    maxSizeMB: 10,
    naming: { mode: 'regex', regex: '^\\d+$', example: 'abc.pdf' }
  })
  assert.equal(validateRule(badExample, 0).some((e) => e.message === '示例文件不符合该正则，请调整'), true)
})

test('资料校验：姓名/部门必填、手机号格式（AC-A-02）', () => {
  assert.equal(validateProfile({ name: '', dept: '' }).errors.length, 2)
  assert.deepEqual(validateProfile({ name: '张三', dept: '' }).errors[0], { field: 'dept', message: '请填写部门' })
  assert.equal(validateProfile({ name: '张三', dept: '教务处', phone: '123' }).errors[0].message, '请输入 11 位手机号')
  assert.equal(validateProfile({ name: '张三', dept: '教务处', phone: '13800138000' }).ok, true)
  assert.equal(validateProfile({ name: '张三', dept: '教务处' }).ok, true)
})

test('退回校验：原因必填、修改截止不早于原截止', () => {
  const t = { deadlineMs: NOW + 24 * 3600 * 1000 }
  assert.equal(validateRevisionInput({ note: '' }, t).errors[0].message, '请填写退回原因')
  assert.equal(
    validateRevisionInput({ note: '缺签字', revisionDeadlineMs: NOW }, t).errors[0].message,
    '修改截止时间不能早于任务截止时间'
  )
  const ok = validateRevisionInput({ note: '缺签字', revisionDeadlineMs: NOW + 48 * 3600 * 1000 }, t)
  assert.equal(ok.ok, true)
  // 默认 now+24h
  const def = validateRevisionInput({ note: '缺签字' }, { deadlineMs: NOW })
  assert.ok(def.revisionDeadlineMs > Date.now())
})
