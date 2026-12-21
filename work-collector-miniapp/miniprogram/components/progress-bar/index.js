'use strict'

Component({
  properties: {
    percent: { type: Number, value: 0 },
    state: { type: String, value: 'normal' },
    showText: { type: Boolean, value: false },
    text: { type: String, value: '' }
  },
  data: {
    width: 0
  },
  observers: {
    percent(value) {
      const n = Math.max(0, Math.min(100, Number(value) || 0))
      this.setData({ width: n })
    }
  },
  lifetimes: {
    attached() {
      const n = Math.max(0, Math.min(100, Number(this.data.percent) || 0))
      this.setData({ width: n })
    }
  }
})
