import { defineStore } from 'pinia'

// Hands the Members page's current selection to the email composer. Kept in memory only:
// a page reload starts the composer empty, and members can be added there instead.
export const useEmailStore = defineStore('email', {
  state: () => ({
    recipients: [] // member doc IDs (lowercased emails)
  }),
  actions: {
    setRecipients(ids) {
      this.recipients = [...new Set(ids.map(id => String(id || '').trim().toLowerCase()).filter(Boolean))]
    }
  }
})
