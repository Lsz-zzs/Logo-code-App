#!/usr/bin/env node
/**
 * 静态检查：
 *  1) 所有 .js/.mjs 通过 node --check（语法）
 *  2) 所有 .json 可解析
 *  3) app.json 页面四件套齐全、全局组件存在、custom tabBar 存在
 *  4) 每个云函数目录包含 index.js 与 package.json
 * 用法：npm run check
 */
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { join, extname, relative, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const skipDirs = new Set(['node_modules', 'miniprogram_npm', '.git', 'coverage'])

function walk(dir, files = []) {
  for (const entry of readdirSync(dir)) {
    if (skipDirs.has(entry)) continue
    const full = join(dir, entry)
    const stat = statSync(full)
    if (stat.isDirectory()) walk(full, files)
    else files.push(full)
  }
  return files
}

const files = walk(root)
const jsFiles = files.filter((file) => ['.js', '.mjs'].includes(extname(file)))
const jsonFiles = files.filter((file) => extname(file) === '.json')
const errors = []

for (const file of jsFiles) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' })
  } catch (error) {
    errors.push(`${relative(root, file)} 语法错误：${String(error.stderr || error.message).split('\n')[0]}`)
  }
}

const jsonCache = new Map()
for (const file of jsonFiles) {
  try {
    jsonCache.set(file, JSON.parse(readFileSync(file, 'utf8')))
  } catch (error) {
    errors.push(`${relative(root, file)} JSON 解析失败：${error.message}`)
  }
}

const appJsonPath = join(root, 'miniprogram/app.json')
const appJson = jsonCache.get(appJsonPath)
if (!appJson) {
  errors.push('缺少 miniprogram/app.json')
} else {
  ;(appJson.pages || []).forEach((page) => {
    ;['js', 'json', 'wxml', 'wxss'].forEach((ext) => {
      const target = join(root, 'miniprogram', `${page}.${ext}`)
      if (!existsSync(target)) errors.push(`页面缺少文件：${page}.${ext}`)
    })
  })
  const components = appJson.usingComponents || {}
  Object.keys(components).forEach((name) => {
    const target = join(root, 'miniprogram', `${components[name]}.js`)
    if (!existsSync(target)) errors.push(`全局组件不存在：${name} -> ${components[name]}`)
  })
  if (!appJson.tabBar || appJson.tabBar.custom !== true) errors.push('tabBar 必须为自定义（custom: true）')
  ;((appJson.tabBar && appJson.tabBar.list) || []).forEach((item) => {
    if ((appJson.pages || []).indexOf(item.pagePath) < 0) {
      errors.push(`tabBar 页面未注册：${item.pagePath}`)
    }
  })
  if (!existsSync(join(root, 'miniprogram/custom-tab-bar/index.js'))) errors.push('缺少自定义 tabBar')
}

const functionsDir = join(root, 'cloudfunctions')
if (existsSync(functionsDir)) {
  readdirSync(functionsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .forEach((entry) => {
      const fnDir = join(functionsDir, entry.name)
      if (!existsSync(join(fnDir, 'index.js'))) errors.push(`云函数 ${entry.name} 缺少 index.js`)
      if (!existsSync(join(fnDir, 'package.json'))) errors.push(`云函数 ${entry.name} 缺少 package.json`)
    })
}

if (errors.length) {
  errors.forEach((message) => console.error(`✗ ${message}`))
  console.error(`\n静态检查失败：${errors.length} 个问题`)
  process.exit(1)
}

console.log(`✓ JS 语法检查通过：${jsFiles.length} 个文件`)
console.log(`✓ JSON 解析通过：${jsonFiles.length} 个文件`)
console.log(`✓ 页面四件套、全局组件、自定义 tabBar 检查通过`)
console.log(`✓ 云函数目录结构检查通过`)
