'use strict'

/** 小程序端配置占位：上线前按下表替换（README「上线前替换清单」） */
module.exports = {
  /** 云开发环境 ID，例如 cloud1-9gxxxxxxxxxxxx */
  CLOUD_ENV: 'YOUR_CLOUD_ENV_ID',
  /** 订阅消息模板 ID（公众平台申请），留空时提醒自动跳过并记录 skipped_no_template */
  SUBSCRIBE_TEMPLATE_IDS: {
    deadline: '',
    revision: ''
  },
  /** 订阅消息字段 key（按真实模板改写） */
  SUBSCRIBE_FIELD_KEYS: {
    title: 'thing1',
    deadline: 'time2',
    remark: 'thing3'
  },
  APP_VERSION: '1.0.0',
  PRIVACY_UPDATED_AT: '2026-12-21'
}
