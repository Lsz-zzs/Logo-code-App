'use strict'

const { submissionMeta, taskMeta } = require('../../utils/status')

Component({
  properties: {
    status: { type: String, value: '' },
    label: { type: String, value: '' },
    kind: { type: String, value: 'submission' }
  },
  data: {
    meta: { label: '', tone: 'neutral', icon: 'pending' }
  },
  observers: {
    'status, kind'() {
      this.refresh()
    }
  },
  lifetimes: {
    attached() {
      this.refresh()
    }
  },
  methods: {
    refresh() {
      const meta =
        this.data.kind === 'task' ? taskMeta(this.data.status) : submissionMeta(this.data.status)
      this.setData({ meta })
    }
  }
})
