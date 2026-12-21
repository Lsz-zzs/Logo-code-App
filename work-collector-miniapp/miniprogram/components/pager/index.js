'use strict'

Component({
  properties: {
    loading: { type: Boolean, value: false },
    nomore: { type: Boolean, value: false },
    error: { type: Boolean, value: false },
    total: { type: Number, value: 0 },
    unit: { type: String, value: '人' }
  },
  methods: {
    onRetry() {
      this.triggerEvent('retry')
    }
  }
})
