'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.join(__dirname, '..')
const MP = path.join(ROOT, 'miniprogram')

function readJson(relativePath) {
  return JSON.parse(fs.readFileSync(path.join(MP, relativePath), 'utf8'))
}

test('页面清单：11 个页面，四件套齐全', () => {
  const app = readJson('app.json')
  const pages = app.pages || []
  assert.equal(pages.length, 11)
  ;['pages/login/index', 'pages/user/tasks/index', 'pages/user/task-detail/index', 'pages/messages/index', 'pages/mine/index', 'pages/admin/tasks/index', 'pages/admin/task-edit/index', 'pages/admin/task-stats/index', 'pages/admin/participants/index'].forEach(
    (page) => {
      assert.equal(pages.indexOf(page) >= 0, true, `缺少页面 ${page}`)
    }
  )
  pages.forEach((page) => {
    ;['js', 'json', 'wxml', 'wxss'].forEach((ext) => {
      assert.equal(fs.existsSync(path.join(MP, `${page}.${ext}`)), true, `${page}.${ext} 不存在`)
      if (ext === 'json') JSON.parse(fs.readFileSync(path.join(MP, `${page}.${ext}`), 'utf8'))
    })
  })
})

test('全局组件：8 个组件四件套齐全', () => {
  const app = readJson('app.json')
  const components = app.usingComponents || {}
  assert.deepEqual(Object.keys(components).sort(), [
    'confirm-dialog',
    'countdown-text',
    'empty-state',
    'list-pager',
    'progress-bar',
    'search-bar',
    'sheet-panel',
    'status-tag'
  ])
  Object.keys(components).forEach((name) => {
    ;['js', 'json', 'wxml', 'wxss'].forEach((ext) => {
      assert.equal(fs.existsSync(path.join(MP, `${components[name]}.${ext}`)), true, `${name}.${ext} 不存在`)
    })
  })
})

test('自定义 tabBar：按角色渲染首项，消息/我的始终存在', () => {
  const app = readJson('app.json')
  assert.equal(app.tabBar.custom, true)
  const source = fs.readFileSync(path.join(MP, 'custom-tab-bar/index.js'), 'utf8')
  assert.match(source, /role === 'admin'/)
  assert.match(source, /pages\/admin\/tasks\/index/)
  assert.match(source, /pages\/user\/tasks\/index/)
  assert.match(source, /pages\/messages\/index/)
  assert.match(source, /pages\/mine\/index/)
})

test('页面 JSON 均为合法 JSON 且无外部组件依赖', () => {
  const app = readJson('app.json')
  app.pages.forEach((page) => {
    const doc = readJson(`${page}.json`)
    if (doc.usingComponents && Object.keys(doc.usingComponents).length) {
      Object.keys(doc.usingComponents).forEach((name) => {
        assert.equal(
          Object.keys(app.usingComponents || {}).indexOf(name) >= 0,
          true,
          `${page} 引用了未声明组件 ${name}`
        )
      })
    }
  })
})

test('管理员页面与用户页面分离，且角色守卫存在', () => {
  const adminTasks = fs.readFileSync(path.join(MP, 'pages/admin/tasks/index.js'), 'utf8')
  const userTasks = fs.readFileSync(path.join(MP, 'pages/user/tasks/index.js'), 'utf8')
  assert.match(adminTasks, /guardRole\('admin'\)/)
  assert.match(userTasks, /guardRole\('user'\)/)
})

test('P1-3 管理子页同样有角色守卫', () => {
  const pages = [
    'pages/admin/task-edit/index.js',
    'pages/admin/task-stats/index.js',
    'pages/admin/participants/index.js'
  ]
  pages.forEach((page) => {
    const source = fs.readFileSync(path.join(MP, page), 'utf8')
    assert.match(source, /guardRole\('admin'\)/, `${page} 缺少管理端守卫`)
  })
})

test('P1-2 无必填分组时允许 0 文件提交', () => {
  const source = fs.readFileSync(path.join(MP, 'pages/user/task-detail/index.js'), 'utf8')
  assert.match(source, /requiredTotal > 0 && this\.data\.totalFiles === 0/)
  assert.ok(!/if \(this\.data\.totalFiles === 0\)/.test(source), '不应无条件拦截 0 文件提交')
})

test('P1-4 任务详情深链未登录时先登录并保留回跳目标', () => {
  const source = fs.readFileSync(path.join(MP, 'pages/user/task-detail/index.js'), 'utf8')
  assert.match(source, /redirectTo\(\{ url: `\/pages\/login\/index\?redirect=/)
  const login = fs.readFileSync(path.join(MP, 'pages/login/index.js'), 'utf8')
  assert.match(login, /afterLogin/)
  assert.match(login, /takeRedirect/)
  const cloud = fs.readFileSync(path.join(MP, 'services/cloud.js'), 'utf8')
  assert.match(cloud, /setRedirect/)
})

test('WXML 事件处理函数均在对应 JS 中定义', () => {
  const targets = []
  const app = readJson('app.json')
  app.pages.forEach((page) => targets.push(page))
  Object.keys(app.usingComponents || {}).forEach((name) => {
    targets.push(app.usingComponents[name].replace(/^\//, ''))
  })
  targets.push('custom-tab-bar/index')

  const missing = []
  targets.forEach((base) => {
    const wxmlPath = path.join(MP, `${base}.wxml`)
    const jsPath = path.join(MP, `${base}.js`)
    if (!fs.existsSync(wxmlPath) || !fs.existsSync(jsPath)) return
    const wxml = fs.readFileSync(wxmlPath, 'utf8')
    const js = fs.readFileSync(jsPath, 'utf8')
    const regex = /(?:bind|catch)(?::?[a-zA-Z]+)="([A-Za-z_$][\w$]*)"/g
    let match = regex.exec(wxml)
    while (match) {
      const handler = match[1]
      const defined =
        new RegExp(`\\b${handler}\\s*\\(`).test(js) || new RegExp(`\\b${handler}\\s*:`).test(js)
      if (!defined) missing.push(`${base}: ${handler}`)
      match = regex.exec(wxml)
    }
  })
  assert.deepEqual(missing, [])
})

test('WXML 标签闭合与配对', () => {
  const VOID = new Set(['input', 'image', 'icon', 'progress', 'switch', 'slider', 'checkbox', 'radio'])
  const targets = []
  const app = readJson('app.json')
  app.pages.forEach((page) => targets.push(page))
  Object.keys(app.usingComponents || {}).forEach((name) => {
    targets.push(app.usingComponents[name].replace(/^\//, ''))
  })
  targets.push('custom-tab-bar/index')

  const errors = []
  targets.forEach((base) => {
    const file = path.join(MP, `${base}.wxml`)
    if (!fs.existsSync(file)) return
    let source = fs.readFileSync(file, 'utf8').replace(/<!--[\s\S]*?-->/g, '')
    // 去掉 {{ }} 表达式，避免其中的 > 干扰标签解析
    source = source.replace(/\{\{[\s\S]*?\}\}/g, 'EXPR')
    const regex = /<(\/?)([a-zA-Z][\w-]*)([^>]*?)(\/?)>/g
    const stack = []
    let match = regex.exec(source)
    while (match) {
      const closing = match[1] === '/'
      const tag = match[2]
      const selfClosed = match[4] === '/'
      if (closing) {
        const last = stack.pop()
        if (last !== tag) errors.push(`${base}: 期望 </${last}>，实际 </${tag}>`)
      } else if (!selfClosed && !VOID.has(tag)) {
        stack.push(tag)
      }
      match = regex.exec(source)
    }
    if (stack.length) errors.push(`${base}: 未闭合标签 ${stack.join(', ')}`)
  })
  assert.deepEqual(errors, [])
})
