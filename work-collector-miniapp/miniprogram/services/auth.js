'use strict'

const cloud = require('./cloud')

function login() {
  return cloud.call('auth', 'login', {}, { silent: true })
}

function saveProfile(profile) {
  return cloud.call('auth', 'saveProfile', profile)
}

function getMe() {
  return cloud.call('auth', 'getMe', {}, { silent: true })
}

module.exports = { login, saveProfile, getMe }
