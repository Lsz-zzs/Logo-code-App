#!/usr/bin/env node
/**
 * 数据库安全规则静态检查：
 *   node tools/db/check-rules.mjs
 * 校验 10 个集合均定义、名称唯一、read/write 严格为 false、索引引用的集合都存在。
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))))
const collectionsPath = join(root, 'tools/db/collections.json')
const indexesPath = join(root, 'tools/db/indexes.json')

function fail(message) {
  console.error(`✗ ${message}`)
  process.exitCode = 1
}

function main() {
  const collections = JSON.parse(readFileSync(collectionsPath, 'utf8'))
  const indexes = JSON.parse(readFileSync(indexesPath, 'utf8'))
  const errors = []

  const list = collections.collections || []
  if (list.length !== 10) errors.push(`集合数量应为 10，实际 ${list.length}`)
  const names = new Set()
  list.forEach((item) => {
    if (!item.name) errors.push('存在未命名集合')
    if (names.has(item.name)) errors.push(`集合名重复：${item.name}`)
    names.add(item.name)
    if (!item.rules) errors.push(`${item.name} 缺少安全规则`)
    else {
      if (item.rules.read !== false) errors.push(`${item.name} 的 read 必须为 false`)
      if (item.rules.write !== false) errors.push(`${item.name} 的 write 必须为 false`)
      const keys = Object.keys(item.rules)
      if (keys.length !== 2) errors.push(`${item.name} 的安全规则只应包含 read/write`)
    }
  })

  const indexNames = new Set()
  ;(indexes.indexes || []).forEach((index) => {
    if (!names.has(index.collection)) errors.push(`索引 ${index.name} 指向不存在的集合 ${index.collection}`)
    const key = `${index.collection}.${index.name}`
    if (indexNames.has(key)) errors.push(`索引重复：${key}`)
    indexNames.add(key)
    if (!Array.isArray(index.keys) || index.keys.length === 0) errors.push(`索引 ${index.name} 缺少字段`)
  })

  if (errors.length) {
    errors.forEach(fail)
    console.error(`\n规则检查失败：${errors.length} 个问题`)
    process.exit(1)
  }
  console.log(`✓ 集合 ${list.length} 个，全部 read=false / write=false`)
  console.log(`✓ 索引 ${(indexes.indexes || []).length} 个，引用集合均存在`)
}

main()
