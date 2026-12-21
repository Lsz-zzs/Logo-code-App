'use strict'

Component({
  properties: {
    show: { type: Boolean, value: false },
    title: { type: String, value: '' },
    closable: { type: Boolean, value: true }
  },
  methods: {
    onClose() {
      if (!this.data.closable) return
      this.triggerEvent('close')
    },
    noop() {}
  }
})
