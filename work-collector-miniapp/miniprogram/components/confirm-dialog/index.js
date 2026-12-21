'use strict'

Component({
  properties: {
    show: { type: Boolean, value: false },
    title: { type: String, value: '提示' },
    dialogContent: { type: String, value: '' },
    confirmText: { type: String, value: '确定' },
    cancelText: { type: String, value: '取消' },
    danger: { type: Boolean, value: false },
    loading: { type: Boolean, value: false }
  },
  methods: {
    onConfirm() {
      if (this.data.loading) return
      this.triggerEvent('confirm')
    },
    onCancel() {
      if (this.data.loading) return
      this.triggerEvent('cancel')
    },
    noop() {}
  }
})
