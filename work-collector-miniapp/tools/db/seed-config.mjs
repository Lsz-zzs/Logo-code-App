#!/usr/bin/env node
/**
 * 初始化 config/app（管理员白名单、订阅消息模板、限制）。
 *
 * 用法：
 *   npm i -D @cloudbase/node-sdk
 *   CLOUDBASE_ENV=your-env-id CLOUDBASE_SECRET_ID=xxx CLOUDBASE_SECRET_KEY=yyy \
 *   node tools/db/seed-config.mjs --admin=oXXXXXXXXXXXX --template-deadline=tmplId --template-revision=tmplId
 *
 * 说明：集合本身需先在云开发控制台创建（脚本只能写文档，不能建集合）。
 * 不传 --admin 时写空白名单，管理端将不可用（登录返回 maintenanceHint）。
 */
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

function argOf(name, fallback) {
  const prefix = `--${name}=`
  const found = process.argv.find((item) => item.startsWith(prefix))
  return found ? found.slice(prefix.length) : fallback
}

const env = process.env.CLOUDBASE_ENV || process.env.TCB_ENV || ''
if (!env) {
  console.error('缺少 CLOUDBASE_ENV 环境变量（云开发环境 ID）')
  process.exit(1)
}

let cloudbase
try {
  cloudbase = require('@cloudbase/node-sdk')
} catch (err) {
  console.error('未安装 @cloudbase/node-sdk，请先执行：npm i -D @cloudbase/node-sdk')
  console.error('也可以按 docs/deployment.md 在控制台手动写入 config/app。')
  process.exit(1)
}

const adminId = argOf('admin', '')
const deadlineTemplate = argOf('template-deadline', '')
const revisionTemplate = argOf('template-revision', '')

const config = {
  env,
  adminWhitelist: adminId ? [adminId] : [],
  contentCheckEnabled: true,
  subscribeTemplates: {
    deadline: { templateId: deadlineTemplate, page: 'pages/user/task-detail/index' },
    revision: { templateId: revisionTemplate, page: 'pages/user/task-detail/index' }
  },
  limits: {
    maxParticipants: 2000,
    maxExportRows: 2000,
    maxFilesPerTask: 30
  }
}

const app = cloudbase.init({
  env,
  secretId: process.env.CLOUDBASE_SECRET_ID,
  secretKey: process.env.CLOUDBASE_SECRET_KEY
})
const db = app.database()

db.collection('config')
  .doc('app')
  .set(config)
  .then(() => {
    console.log('✓ 已写入 config/app')
    console.log(JSON.stringify(config, null, 2))
    if (!adminId) console.warn('! adminWhitelist 为空，管理端不可用；请重新执行并传入 --admin=<openid>')
  })
  .catch((error) => {
    console.error('写入失败：', error && (error.message || error))
    process.exit(1)
  })
