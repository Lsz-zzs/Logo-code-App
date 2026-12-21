'use strict'

const cloud = require('./cloud')
const { MESSAGE_FILTERS } = require('../utils/constants')

function list(filterKey, cursor) {
  const filter = MESSAGE_FILTERS.find((item) => item.key === filterKey) || MESSAGE_FILTERS[0]
  return cloud.call('msgSvc', 'list', { types: filter.types, cursor: cursor || '' })
}

function unreadCount() {
  return cloud.call('msgSvc', 'unreadCount', {}, { silent: true })
}

function markRead(ids) {
  return cloud.call('msgSvc', 'markRead', { ids: ids || [] }, { silent: true })
}

function markAllRead() {
  return cloud.call('msgSvc', 'markRead', { all: true }, { silent: true })
}

function reportSubQuota(templateId, accepted) {
  return cloud.call('msgSvc', 'reportSubQuota', { templateId, accepted }, { silent: true })
}

module.exports = { list, unreadCount, markRead, markAllRead, reportSubQuota }
