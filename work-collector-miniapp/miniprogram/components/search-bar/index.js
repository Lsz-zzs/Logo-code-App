'use strict'

Component({
  properties: {
    value: { type: String, value: '' },
    placeholder: { type: String, value: '搜索姓名 / 部门 / 学号' },
    disabled: { type: Boolean, value: false }
  },
  methods: {
    onInput(e) {
      this.triggerEvent('input', { value: e.detail.value })
    },
    onConfirm(e) {
      this.triggerEvent('confirm', { value: e.detail.value })
    },
    onClear() {
      this.triggerEvent('input', { value: '' })
    }
  }
})
