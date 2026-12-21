'use strict'

/**
 * 云函数 auth：登录、资料保存、角色识别。
 * 入参：{ action: 'login' | 'saveProfile' | 'getMe', payload: {} }
 */
const cloud = require('wx-server-sdk')
const C = require('@collector/common')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()

function sanitize(user) {
  if (!user) return null
  return {
    userId: user._id,
    name: user.name || '',
    dept: user.dept || '',
    studentNo: user.studentNo || '',
    phone: user.phone || '',
    role: user.role,
    status: user.status,
    profileComplete: !!user.profileComplete,
    subQuota: user.subQuota || {},
    privacyAgreedAtMs: user.privacyAgreedAtMs || 0
  }
}

async function handleLogin(openid, unionid, appConfig, payload, traceId) {
  const now = Date.now()
  let user = await C.loadUser(db, openid)
  const role = C.resolveRole(openid, appConfig)
  const privacyAgreed = !!(payload && payload.privacyAgreed)

  if (!user) {
    const doc = {
      _id: openid,
      openid,
      unionid: unionid || '',
      name: '',
      dept: '',
      studentNo: '',
      phone: '',
      role,
      status: 'active',
      subQuota: {},
      profileComplete: false,
      // P2-19：隐私同意持久化到用户档案，重装/清缓存后不重复要求且不可被客户端绕过
      privacyAgreedAtMs: privacyAgreed ? now : 0,
      searchKey: '',
      lastLoginAt: new Date(now),
      lastLoginAtMs: now,
      createdAt: new Date(now),
      createdAtMs: now,
      updatedAt: new Date(now),
      updatedAtMs: now
    }
    await C.addIfAbsent(db.collection(C.COLLECTIONS.USERS), doc)
    user = (await C.loadUser(db, openid)) || doc
  } else {
    if (user.status === 'disabled') throw new C.AppError(C.ERR.E_ACCOUNT_DISABLED)
    const patch = {
      lastLoginAt: new Date(now),
      lastLoginAtMs: now,
      updatedAt: new Date(now),
      updatedAtMs: now
    }
    if (user.role !== role) {
      patch.role = role
      await C.writeAudit(db, {
        operatorId: openid,
        operatorName: user.name || '',
        action: 'role_grant',
        targetType: 'user',
        targetId: openid,
        detail: { from: user.role, to: role },
        traceId
      })
    }
    // P2-19：首次登录勾选同意后落库，后续登录保持
    if (privacyAgreed && !user.privacyAgreedAtMs) patch.privacyAgreedAtMs = now
    await db.collection(C.COLLECTIONS.USERS).doc(openid).update({ data: patch })
    user = Object.assign({}, user, patch)
  }

  if (user.status === 'disabled') throw new C.AppError(C.ERR.E_ACCOUNT_DISABLED)

  const unreadCount = await C.unreadCount(db, openid)
  let pendingCount = 0
  try {
    const res = await db
      .collection(C.COLLECTIONS.SUBMISSIONS)
      .where({ userId: openid, status: 'pending' })
      .count()
    pendingCount = (res && res.total) || 0
  } catch (err) {
    pendingCount = 0
  }

  const whitelist = (appConfig && appConfig.adminWhitelist) || []
  return C.success(
    {
      userId: openid,
      openid,
      role,
      profileComplete: !!user.profileComplete,
      privacyAgreed: !!user.privacyAgreedAtMs,
      user: sanitize(user),
      unreadCount,
      pendingCount,
      maintenanceHint: whitelist.length === 0 ? '管理员白名单为空，管理端不可用，请在 config/app 中配置 openid' : '',
      serverTime: now
    },
    traceId
  )
}

async function backfillSnapshots(openid, user) {
  // 学号/姓名变更后回填未归档任务的名单快照（架构 saveProfile）
  let updated = 0
  try {
    const snapshot = {
      name: user.name || '',
      dept: user.dept || '',
      studentNo: user.studentNo || '',
      phone: user.phone || ''
    }
    const searchKey = C.buildSearchKey([snapshot.name, snapshot.dept, snapshot.studentNo])
    const scan = await C.pagedScan({
      pageSize: 100,
      maxScan: 500,
      fetchPage: async (cursor, limit) => {
        const where = C.cursorWhere(db.command, { userId: openid }, cursor, 'updatedAtMs', 'desc')
        const res = await db
          .collection(C.COLLECTIONS.SUBMISSIONS)
          .where(where)
          .orderBy('updatedAtMs', 'desc')
          .orderBy('_id', 'desc')
          .limit(limit)
          .get()
        const rows = res.data || []
        const last = rows[rows.length - 1]
        return { items: rows, nextCursor: rows.length === limit && last ? C.compositeCursor(last, 'updatedAtMs') : null }
      }
    })
    const ids = []
    for (const row of scan.items) {
      const task = await C.getDoc(db.collection(C.COLLECTIONS.TASKS), row.taskId)
      if (task && task.status !== 'archived') ids.push(row._id)
    }
    if (ids.length) {
      updated = await C.batchUpdateIds(
        db.collection(C.COLLECTIONS.SUBMISSIONS),
        ids,
        {
          userSnapshot: snapshot,
          searchKey,
          updatedAt: new Date(),
          updatedAtMs: Date.now()
        },
        20
      )
    }
  } catch (err) {
    console.warn('[auth] 快照回填失败', err && err.message)
  }
  return updated
}

async function handleSaveProfile(openid, payload, appConfig, traceId) {
  const user = await C.loadUser(db, openid)
  if (!user) throw new C.AppError(C.ERR.E_AUTH_REQUIRED)
  C.assertActive(user)
  // P0 AC-M-04：未同意隐私前严格拒绝采集姓名/部门/学号/手机号（服务端兜底，不能只靠前端勾选）
  C.assertPrivacy(user)

  const profile = {
    name: String((payload && payload.name) || '').trim(),
    dept: String((payload && payload.dept) || '').trim(),
    studentNo: String((payload && payload.studentNo) || '').trim(),
    phone: String((payload && payload.phone) || '').trim()
  }
  const check = C.validateProfile(profile)
  if (!check.ok) {
    throw new C.AppError(C.ERR.E_RULE_VIOLATION, check.errors[0].message, { errors: check.errors })
  }
  await C.assertTextSafe({
    cloud,
    openid,
    content: `${profile.name} ${profile.dept}`,
    enabled: appConfig.contentCheckEnabled !== false
  })

  const now = Date.now()
  const patch = {
    name: profile.name,
    dept: profile.dept,
    studentNo: profile.studentNo,
    phone: profile.phone,
    profileComplete: true,
    searchKey: C.buildSearchKey([profile.name, profile.dept, profile.studentNo]),
    updatedAt: new Date(now),
    updatedAtMs: now
  }
  await db.collection(C.COLLECTIONS.USERS).doc(openid).update({ data: patch })
  const merged = Object.assign({}, user, patch)
  const backfilled = await backfillSnapshots(openid, merged)
  return C.success({ user: sanitize(merged), backfilled, serverTime: now }, traceId)
}

exports.main = async function main(event) {
  const traceId = C.newTraceId()
  const action = (event && event.action) || ''
  try {
    const { OPENID, UNIONID } = cloud.getWXContext()
    if (!OPENID) throw new C.AppError(C.ERR.E_AUTH_REQUIRED)
    const appConfig = await C.loadAppConfig(db)
    const role = C.resolveRole(OPENID, appConfig)
    C.assertActionAllowed('auth', action, role)

    if (action === 'login') return await handleLogin(OPENID, UNIONID, appConfig, event.payload || {}, traceId)
    if (action === 'saveProfile') return await handleSaveProfile(OPENID, event.payload || {}, appConfig, traceId)
    if (action === 'getMe') {
      const user = await C.loadUser(db, OPENID)
      if (user && user.status === 'disabled') throw new C.AppError(C.ERR.E_ACCOUNT_DISABLED)
      const unreadCount = await C.unreadCount(db, OPENID)
      return C.success(
        { user: sanitize(user), role, privacyAgreed: C.isPrivacyAgreed(user), unreadCount, serverTime: Date.now() },
        traceId
      )
    }
    throw new C.AppError(C.ERR.E_UNKNOWN_ACTION)
  } catch (err) {
    return C.failure(err, traceId)
  }
}
