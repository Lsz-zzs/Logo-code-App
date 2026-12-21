'use strict'

const { AppError, ERR } = require('./errors')

const ADMIN_ONLY = ['admin']
const USER_AND_ADMIN = ['user', 'admin']
const LOGGED_IN = ['user', 'admin']
const GUEST_AND_UP = ['guest', 'user', 'admin']

/**
 * action × role 路由表：云函数入口第一步用它做白名单与角色校验。
 * 注意：管理员不代交材料（需求 2.4），因此 fileSvc 的上传/删除与 submitSvc 只允许 user。
 */
const ACTION_ROLES = {
  auth: {
    login: GUEST_AND_UP,
    saveProfile: GUEST_AND_UP,
    getMe: GUEST_AND_UP
  },
  taskUser: {
    myTasks: USER_AND_ADMIN,
    taskDetail: USER_AND_ADMIN,
    mySubmission: USER_AND_ADMIN
  },
  taskAdmin: {
    createDraft: ADMIN_ONLY,
    updateDraft: ADMIN_ONLY,
    publish: ADMIN_ONLY,
    extendDeadline: ADMIN_ONLY,
    appendParticipants: ADMIN_ONLY,
    archive: ADMIN_ONLY,
    listTasks: ADMIN_ONLY,
    getTask: ADMIN_ONLY,
    getStats: ADMIN_ONLY,
    listParticipants: ADMIN_ONLY,
    getSubmission: ADMIN_ONLY,
    returnSubmission: ADMIN_ONLY,
    urge: ADMIN_ONLY,
    listReminderLogs: ADMIN_ONLY,
    updateReminders: ADMIN_ONLY,
    searchUsers: ADMIN_ONLY,
    listAudit: ADMIN_ONLY,
    repairRoster: ADMIN_ONLY
  },
  fileSvc: {
    createUploadTicket: ['user'],
    confirmUpload: ['user'],
    deleteFile: ['user'],
    listFiles: USER_AND_ADMIN,
    getFileUrl: USER_AND_ADMIN,
    listMediaPending: ADMIN_ONLY,
    reviewMedia: ADMIN_ONLY
  },
  submitSvc: {
    submit: ['user'],
    precheckSubmit: ['user']
  },
  msgSvc: {
    list: LOGGED_IN,
    unreadCount: LOGGED_IN,
    markRead: LOGGED_IN,
    reportSubQuota: LOGGED_IN
  },
  exportSvc: {
    create: ADMIN_ONLY,
    get: ADMIN_ONLY,
    list: ADMIN_ONLY,
    fileUrl: ADMIN_ONLY
  },
  scheduler: {},
  worker: {}
}

function getActionRoles(fnName, action) {
  const fn = ACTION_ROLES[fnName]
  if (!fn) return null
  return fn[action] || null
}

function isActionAllowed(fnName, action, role) {
  const roles = getActionRoles(fnName, action)
  if (!roles) return false
  return roles.indexOf(role || 'guest') >= 0
}

/** 入口统一鉴权：未知 action 与越权都抛 AppError（不泄漏目标数据） */
function assertActionAllowed(fnName, action, role) {
  const roles = getActionRoles(fnName, action)
  if (!roles) throw new AppError(ERR.E_UNKNOWN_ACTION)
  if (roles.indexOf(role || 'guest') < 0) throw new AppError(ERR.E_FORBIDDEN)
}

function actionsOf(fnName) {
  const fn = ACTION_ROLES[fnName]
  return fn ? Object.keys(fn) : []
}

module.exports = {
  ACTION_ROLES,
  ADMIN_ONLY,
  USER_AND_ADMIN,
  LOGGED_IN,
  getActionRoles,
  isActionAllowed,
  assertActionAllowed,
  actionsOf
}
