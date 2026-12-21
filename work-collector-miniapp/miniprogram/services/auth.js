'use strict'

const cloud = require('./cloud')

function login(privacyAgreed) {
  // P2-19：隐私同意随登录落库（仅首次勾选时传 true），服务端持久化
  return cloud.call('auth', 'login', { privacyAgreed: !!privacyAgreed }, { silent: true })
}

function saveProfile(profile) {
  return cloud.call('auth', 'saveProfile', profile)
}

function getMe() {
  return cloud.call('auth', 'getMe', {}, { silent: true })
}

module.exports = { login, saveProfile, getMe }
