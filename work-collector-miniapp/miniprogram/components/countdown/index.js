'use strict'

const time = require('../../utils/time')

Component({
  properties: {
    deadlineMs: { type: Number, value: 0 },
    prefix: { type: String, value: '截止' },
    serverOffset: { type: Number, value: 0 },
    showDate: { type: Boolean, value: true }
  },
  data: {
    text: '',
    dateText: '',
    state: 'normal'
  },
  lifetimes: {
    attached() {
      this.start()
    },
    detached() {
      this.stop()
    }
  },
  pageLifetimes: {
    show() {
      this.start()
    },
    hide() {
      this.stop()
    }
  },
  methods: {
    start() {
      this.stop()
      this.refresh()
      if (this.data.state === 'closed') return
      const interval = this.data.state === 'urgent' ? 1000 : 60000
      this.timer = setInterval(() => this.refresh(), interval)
    },
    stop() {
      if (this.timer) {
        clearInterval(this.timer)
        this.timer = null
      }
    },
    refresh() {
      const now = Date.now() + (Number(this.data.serverOffset) || 0)
      const remain = Number(this.data.deadlineMs) - now
      const state = time.countdownState(remain)
      this.setData({
        text: time.remainingText(remain),
        dateText: time.formatShortDateTime(this.data.deadlineMs),
        state
      })
      if (state === 'closed') this.stop()
    }
  }
})
