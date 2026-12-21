'use strict'

/**
 * 云函数 submitSvc：提交 / 重提。事务 + baseVersion 乐观锁保证连点只成功一次（AC-F-04）。
 */
const cloud = require('wx-server-sdk')
const C = require('@collector/common')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()

async function loadContext(openid, taskId) {
  if (!taskId) throw new C.AppError(C.ERR.E_RULE_VIOLATION, '缺少 taskId')
  const task = await C.getDoc(db.collection(C.COLLECTIONS.TASKS), taskId)
  if (!task || task.status === 'archived') throw new C.AppError(C.ERR.E_NOT_FOUND, '任务已删除或已作废')
  const submissionId = `${taskId}__${openid}`
  const submission = await C.getDoc(db.collection(C.COLLECTIONS.SUBMISSIONS), submissionId)
  if (!submission) throw new C.AppError(C.ERR.E_FORBIDDEN, '你不在该任务的收集范围内')
  return { task, submission, submissionId }
}

async function countActiveFiles(submissionId) {
  const res = await db
    .collection(C.COLLECTIONS.SUBMISSION_FILES)
    .where({ submissionId, status: 'active' })
    .limit(100)
    .get()
  const files = res.data || []
  const counts = {}
  files.forEach((file) => {
    counts[file.ruleKey] = (counts[file.ruleKey] || 0) + 1
  })
  return { files, counts }
}

function assertSubmittable(task, submission, now) {
  const effective = C.deriveSubmissionStatus(submission, task, now)
  if (effective === 'revision_expired') {
    throw new C.AppError(
      C.ERR.E_DEADLINE_PASSED,
      `修改时间已于 ${C.formatDateTime(submission.revisionDeadlineMs || task.deadlineMs)} 截止，如需补交请联系管理员`
    )
  }
  if (effective === 'overdue' || effective === 'submitted_locked' || task.status === 'closed') {
    throw new C.AppError(
      C.ERR.E_DEADLINE_PASSED,
      `该任务已于 ${C.formatDateTime(task.deadlineMs)} 截止，无法再提交，如需补交请联系管理员`
    )
  }
  if (effective === 'need_revision' && submission.revisionDeadlineMs && now >= submission.revisionDeadlineMs) {
    throw new C.AppError(C.ERR.E_DEADLINE_PASSED, '修改时间已截止，如需补交请联系管理员')
  }
  return effective
}

async function submit(openid, user, payload, traceId) {
  const taskId = payload.taskId
  const { task, submission, submissionId } = await loadContext(openid, taskId)
  const now = Date.now()
  assertSubmittable(task, submission, now)

  const { files, counts } = await countActiveFiles(submissionId)
  if (files.length > C.LIMITS.maxFilesPerTask) {
    throw new C.AppError(C.ERR.E_RULE_VIOLATION, `单个任务最多 ${C.LIMITS.maxFilesPerTask} 个文件`)
  }
  const missing = C.findMissingRequired(task.rules || [], counts)
  if (missing.length) {
    throw new C.AppError(C.ERR.E_SUBMIT_INCOMPLETE, C.buildMissingMessage(missing), { missing })
  }
  if (!Number.isInteger(payload.baseVersion)) {
    throw new C.AppError(C.ERR.E_RULE_VIOLATION, '缺少版本号，请刷新后重试')
  }

  const result = await db.runTransaction(async (transaction) => {
    const fresh = await transaction.collection(C.COLLECTIONS.SUBMISSIONS).doc(submissionId).get()
    const current = fresh.data
    if (!current) throw new C.AppError(C.ERR.E_NOT_FOUND)
    if (current.version !== payload.baseVersion) {
      throw new C.AppError(C.ERR.E_CONFLICT, '已是最新版本')
    }
    const patch = {
      status: 'submitted',
      satisfied: true,
      version: (current.version || 0) + 1,
      submittedAt: new Date(now),
      submittedAtMs: now,
      firstSubmittedAt: current.firstSubmittedAt || new Date(now),
      firstSubmittedAtMs: current.firstSubmittedAtMs || now,
      ruleCounts: counts,
      fileCount: files.length,
      revisionDeadline: null,
      revisionDeadlineMs: null,
      updatedAt: new Date(now),
      updatedAtMs: now
    }
    await transaction.collection(C.COLLECTIONS.SUBMISSIONS).doc(submissionId).update({ data: patch })
    return Object.assign({}, current, patch)
  })

  await C.writeAudit(db, {
    operatorId: openid,
    operatorName: user.name || '',
    action: 'submit',
    targetType: 'submission',
    targetId: submissionId,
    detail: { taskId, version: result.version, fileCount: result.fileCount },
    traceId
  })

  return C.success(
    {
      submission: {
        status: result.status,
        effectiveStatus: C.deriveSubmissionStatus(result, task, now),
        version: result.version,
        satisfied: result.satisfied,
        fileCount: result.fileCount,
        ruleCounts: result.ruleCounts,
        submittedAt: C.formatDateTime(result.submittedAtMs),
        firstSubmittedAt: C.formatDateTime(result.firstSubmittedAtMs)
      },
      serverTime: now
    },
    traceId
  )
}

async function precheckSubmit(openid, payload) {
  const taskId = payload.taskId
  const { task, submissionId } = await loadContext(openid, taskId)
  const { files, counts } = await countActiveFiles(submissionId)
  const missing = C.findMissingRequired(task.rules || [], counts)
  return C.success({
    missing,
    missingMessage: C.buildMissingMessage(missing),
    fileCount: files.length,
    ruleCounts: counts,
    totalMessage: files.length > C.LIMITS.maxFilesPerTask ? `单个任务最多 ${C.LIMITS.maxFilesPerTask} 个文件` : ''
  })
}

exports.main = async function main(event) {
  const traceId = C.newTraceId()
  try {
    const { OPENID } = cloud.getWXContext()
    if (!OPENID) throw new C.AppError(C.ERR.E_AUTH_REQUIRED)
    const user = await C.loadUser(db, OPENID)
    C.assertActive(user)
    C.assertProfile(user)
    const role = C.roleOf(user)
    const action = (event && event.action) || ''
    C.assertActionAllowed('submitSvc', action, role)
    const payload = (event && event.payload) || {}

    if (action === 'submit') return await submit(OPENID, user, payload, traceId)
    if (action === 'precheckSubmit') return await precheckSubmit(OPENID, payload)
    throw new C.AppError(C.ERR.E_UNKNOWN_ACTION)
  } catch (err) {
    return C.failure(err, traceId)
  }
}
