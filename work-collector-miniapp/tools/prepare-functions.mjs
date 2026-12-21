#!/usr/bin/env node
/**
 * 把 cloudfunctions/common 复制到每个云函数的 node_modules/@collector/common。
 * 微信开发者工具不支持打包函数目录之外的 file: 依赖，因此上传前必须先执行本脚本，
 * 然后选择“上传并部署：所有文件”（不要选“云端安装依赖”）。
 *
 * 用法：npm run prepare:functions
 */
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const functionsDir = join(root, 'cloudfunctions')
const commonDir = join(functionsDir, 'common')

if (!existsSync(commonDir)) {
  console.error('缺少 cloudfunctions/common')
  process.exit(1)
}

const functions = readdirSync(functionsDir).filter((name) => {
  const full = join(functionsDir, name)
  return name !== 'common' && statSync(full).isDirectory()
})

functions.forEach((name) => {
  const target = join(functionsDir, name, 'node_modules', '@collector', 'common')
  mkdirSync(dirname(target), { recursive: true })
  rmSync(target, { recursive: true, force: true })
  cpSync(commonDir, target, {
    recursive: true,
    filter: (source) => source.indexOf('node_modules') < 0
  })
  console.log(`✓ ${name} -> node_modules/@collector/common`)
})

console.log(`\n共处理 ${functions.length} 个云函数。下一步：微信开发者工具逐个“上传并部署：所有文件”。`)
