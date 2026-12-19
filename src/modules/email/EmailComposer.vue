<script setup>
import { ref, computed, watch, onMounted } from 'vue'
import Papa from 'papaparse'
import { useMembersStore } from '@/stores/membersStore'
import { useLogsStore } from '@/stores/logsStore'
import { useEmailStore } from '@/stores/emailStore'
import MemberSelect from '@/components/admin/MemberSelect.vue'
import { MERGE_FIELDS, STARTER_TEMPLATES, mergeText, unknownFields, missingFields, fieldsIn } from '@/utils/mailMerge'
import { todayLocalIso } from '@/utils/dates'
import { auth } from '@/firebase'

const membersStore = useMembersStore()
const logsStore = useLogsStore()
const emailStore = useEmailStore()

onMounted(async () => {
  await Promise.all([membersStore.initMembers(), logsStore.initLogs()])
})

// --- Draft (kept in localStorage so leaving the page doesn't lose it) ---
const DRAFT_KEY = 'gcdoc-email-draft'
const TEMPLATES_KEY = 'gcdoc-email-templates'
const readJson = (key, fallback) => {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback } catch { return fallback }
}
const draft = readJson(DRAFT_KEY, {})
const subject = ref(draft.subject || '')
const body = ref(draft.body || '')
watch([subject, body], () => localStorage.setItem(DRAFT_KEY, JSON.stringify({ subject: subject.value, body: body.value })))

// --- Templates: built-in starters + the owner's saved ones ---
const savedTemplates = ref(readJson(TEMPLATES_KEY, []))
const allTemplates = computed(() => [...STARTER_TEMPLATES, ...savedTemplates.value])
const templateId = ref('')
const isSaved = (id) => savedTemplates.value.some(t => t.id === id)

const loadTemplate = () => {
  const t = allTemplates.value.find(x => x.id === templateId.value)
  if (!t) return
  if ((subject.value || body.value) && !confirm(`Replace the current subject and message with "${t.name}"?`)) {
    templateId.value = ''
    return
  }
  subject.value = t.subject
  body.value = t.body
}

const saveTemplate = () => {
  const current = savedTemplates.value.find(t => t.id === templateId.value)
  const name = prompt('Template name:', current?.name || subject.value)
  if (!name) return
  const existing = savedTemplates.value.find(t => t.name.toLowerCase() === name.trim().toLowerCase())
  if (existing && !confirm(`Overwrite the saved template "${existing.name}"?`)) return
  const tpl = { id: existing?.id || `saved-${Date.now()}`, name: name.trim(), subject: subject.value, body: body.value }
  savedTemplates.value = existing
    ? savedTemplates.value.map(t => (t.id === existing.id ? tpl : t))
    : [...savedTemplates.value, tpl]
  localStorage.setItem(TEMPLATES_KEY, JSON.stringify(savedTemplates.value))
  templateId.value = tpl.id
}

const deleteTemplate = () => {
  const t = savedTemplates.value.find(x => x.id === templateId.value)
  if (!t || !confirm(`Delete the saved template "${t.name}"?`)) return
  savedTemplates.value = savedTemplates.value.filter(x => x.id !== t.id)
  localStorage.setItem(TEMPLATES_KEY, JSON.stringify(savedTemplates.value))
  templateId.value = ''
}

// --- Merge fields: click to insert at the cursor ---
const bodyEl = ref(null)
const subjectEl = ref(null)
const lastFocused = ref('body')
const insertField = (key) => {
  const el = lastFocused.value === 'subject' ? subjectEl.value : bodyEl.value
  const target = lastFocused.value === 'subject' ? subject : body
  const token = `{${key}}`
  const start = el?.selectionStart ?? target.value.length
  const end = el?.selectionEnd ?? start
  target.value = target.value.slice(0, start) + token + target.value.slice(end)
  requestAnimationFrame(() => {
    el?.focus()
    el?.setSelectionRange(start + token.length, start + token.length)
  })
}

// --- Recipients ---
const recipients = computed(() =>
  emailStore.recipients
    .map(id => membersStore.members.find(m => m.id === id))
    .filter(Boolean)
)
const unknownRecipientCount = computed(() => emailStore.recipients.length - recipients.value.length)

const addMember = ref('')
watch(addMember, (email) => {
  if (!email) return
  emailStore.setRecipients([...emailStore.recipients, email])
  addMember.value = ''
})
const removeRecipient = (id) => {
  emailStore.setRecipients(emailStore.recipients.filter(r => r !== id))
}
const clearRecipients = () => {
  if (confirm('Remove all recipients?')) emailStore.setRecipients([])
}

const hasEmail = (m) => String(m.Email || '').includes('@')
const sendable = computed(() => recipients.value.filter(hasEmail))
const noEmail = computed(() => recipients.value.filter(m => !hasEmail(m)))

// --- Personal contact-info links ({UpdateLink}), created by netlify/functions/contact-update.js ---
const updateTokens = ref({}) // memberId -> token
const linkError = ref('')
const loadingLinks = ref(false)
const usesUpdateLink = computed(() => fieldsIn(subject.value, body.value).includes('UpdateLink'))
const missingLinks = computed(() => (usesUpdateLink.value ? sendable.value.filter(m => !updateTokens.value[m.id]) : []))

// Returns true once every recipient has a link. Existing links are reused, so this is safe to repeat.
const ensureLinks = async () => {
  const ids = missingLinks.value.map(m => m.id)
  if (!ids.length) return true
  if (loadingLinks.value) return false
  loadingLinks.value = true
  linkError.value = ''
  try {
    const token = await auth.currentUser?.getIdToken()
    const res = await fetch('/.netlify/functions/contact-update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ action: 'tokens', memberIds: ids })
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok || !data.tokens) throw new Error(data.error || `Couldn't create links (${res.status})`)
    updateTokens.value = { ...updateTokens.value, ...data.tokens }
  } catch (err) {
    console.error('Update links failed', err)
    linkError.value = err.message
  } finally {
    loadingLinks.value = false
  }
  return missingLinks.value.length === 0
}
watch([usesUpdateLink, () => sendable.value.map(m => m.id).join()], () => {
  if (usesUpdateLink.value) ensureLinks()
})

const ctx = computed(() => ({ fyHours: logsStore.fiscalYearHours, updateTokens: updateTokens.value }))
const unknown = computed(() => unknownFields(subject.value, body.value))
const missingFor = (m) => missingFields(m, ctx.value, subject.value, body.value)
const membersMissing = computed(() => sendable.value.filter(m => missingFor(m).length))

const nameOf = (m) => `${m.LastName || ''}, ${m.FirstName || ''}`.replace(/^, |, $/g, '') || m.Email

// --- Preview ---
const previewIndex = ref(0)
watch(() => sendable.value.length, (n) => { if (previewIndex.value >= n) previewIndex.value = Math.max(0, n - 1) })
const previewMember = computed(() => sendable.value[previewIndex.value] || null)
const merged = (m) => ({ subject: mergeText(subject.value, m, ctx.value), body: mergeText(body.value, m, ctx.value) })
const preview = computed(() => (previewMember.value ? merged(previewMember.value) : null))

const mailtoFor = (m) => {
  const { subject: s, body: b } = merged(m)
  return `mailto:${encodeURIComponent(m.Email)}?subject=${encodeURIComponent(s)}&body=${encodeURIComponent(b)}`
}

const flash = ref('')
const showFlash = (msg) => {
  flash.value = msg
  setTimeout(() => { if (flash.value === msg) flash.value = '' }, 2500)
}
const copy = async (text, msg) => {
  try {
    await navigator.clipboard.writeText(text)
    showFlash(msg)
  } catch (err) {
    console.error('Failed to copy', err)
    alert('Could not copy to the clipboard.')
  }
}
const copyPreview = () => copy(`${preview.value.subject}\n\n${preview.value.body}`, '✓ Copied this email')
const copyAddresses = () => copy(
  [...new Set(sendable.value.map(m => m.Email.trim().toLowerCase()))].join(', '),
  `✓ Copied ${sendable.value.length} addresses`
)

// One row per recipient: the merged subject/body plus every field, for a Gmail/Word mail merge
const downloadCsv = async () => {
  if (usesUpdateLink.value && !(await ensureLinks())) return alert(`Couldn't create everyone's personal link. ${linkError.value}`)
  const rows = sendable.value.map(m => {
    const { subject: s, body: b } = merged(m)
    const fields = Object.fromEntries(Object.entries(MERGE_FIELDS).map(([key, f]) => [key, f.value(m, ctx.value)]))
    return { Email: m.Email, Subject: s, Body: b, ...fields }
  })
  // BOM so Excel opens accented names correctly
  const blob = new Blob(['\ufeff' + Papa.unparse(rows)], { type: 'text/csv;charset=utf-8;' })
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = `gcdoc-email-merge-${todayLocalIso()}.csv`
  document.body.appendChild(link)
  link.click()
  link.remove()
}

const ready = computed(() => sendable.value.length > 0 && subject.value.trim() && body.value.trim())

// --- Send through Brevo (netlify/functions/email-send.js) ---
const BREVO_DAILY_LIMIT = 300 // free plan
const CHUNK = 20 // the function's per-call maximum
const sendStatus = ref({}) // memberId -> { ok, error? } for this page visit
const sending = ref(false)
const progress = ref({ done: 0, total: 0 })
const unsent = computed(() => sendable.value.filter(m => !sendStatus.value[m.id]?.ok))
const sentCount = computed(() => sendable.value.length - unsent.value.length)
const failedCount = computed(() => sendable.value.filter(m => sendStatus.value[m.id]?.ok === false).length)

const sendAll = async () => {
  const targets = unsent.value
  if (!targets.length || sending.value) return
  if (usesUpdateLink.value && !(await ensureLinks())) {
    alert(`Couldn't create everyone's personal link${linkError.value ? `: ${linkError.value}` : ''}. Nothing was sent.`)
    return
  }
  if (unknown.value.length && !confirm(`The message has ${unknown.value.map(k => '{' + k + '}').join(', ')}, which isn't a merge field and will be sent as typed. Send anyway?`)) return
  const limitNote = targets.length > BREVO_DAILY_LIMIT
    ? `\n\nThat's more than Brevo's free ${BREVO_DAILY_LIMIT} a day - the rest will fail and can be sent tomorrow with this button.`
    : ''
  const resendNote = sentCount.value ? ` (${sentCount.value} already sent are skipped)` : ''
  if (!confirm(`Send ${targets.length} email${targets.length === 1 ? '' : 's'} from membership@gcdoc.com${resendNote}?\n\nEach person gets their own copy. This can't be undone.${limitNote}`)) return

  sending.value = true
  progress.value = { done: 0, total: targets.length }
  try {
    for (let i = 0; i < targets.length; i += CHUNK) {
      const chunk = targets.slice(i, i + CHUNK)
      const token = await auth.currentUser?.getIdToken()
      const res = await fetch('/.netlify/functions/email-send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ messages: chunk.map(m => ({ memberId: m.id, ...merged(m) })) })
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || `Send failed (${res.status})`)
      const next = { ...sendStatus.value }
      data.results.forEach(r => { next[r.memberId] = { ok: r.ok, error: r.error } })
      sendStatus.value = next
      progress.value.done += chunk.length
      // A whole chunk failing (e.g. the daily limit, or the domain not verified yet) - stop rather than burn through the list
      if (data.results.every(r => !r.ok)) {
        throw new Error(`Brevo refused these: ${data.results[0]?.error || 'unknown error'}. Stopped sending.`)
      }
    }
  } catch (err) {
    console.error('Email send failed', err)
    alert(err.message)
  } finally {
    sending.value = false
  }
  showFlash(`✓ Sent ${sentCount.value} of ${sendable.value.length}${failedCount.value ? ` · ${failedCount.value} failed` : ''}`)
}
</script>

<template>
  <div class="composer">
    <div class="composer-header">
      <div>
        <h1>Email Members</h1>
        <p class="subtitle">Write one message with merge fields; each member gets their own copy filled in with their details.</p>
      </div>
    </div>

    <div class="composer-grid">
      <!-- Recipients -->
      <section class="panel recipients">
        <div class="panel-head">
          <h2>Recipients <span class="count">{{ sendable.length }}</span></h2>
          <button v-if="emailStore.recipients.length" class="btn-link" @click="clearRecipients">Clear</button>
        </div>
        <p v-if="!emailStore.recipients.length" class="hint">
          Filter the <RouterLink to="/members">Members</RouterLink> page and click <strong>✉️ Email these</strong>, or add people below.
        </p>
        <MemberSelect v-model="addMember" />
        <p v-if="noEmail.length" class="warn">
          {{ noEmail.length }} without an email address (skipped): {{ noEmail.map(nameOf).join('; ') }}
        </p>
        <p v-if="unknownRecipientCount" class="warn">{{ unknownRecipientCount }} no longer in the member list (skipped).</p>
        <ul class="recipient-list">
          <li v-for="(m, i) in sendable" :key="m.id" :class="{ active: i === previewIndex }">
            <button class="recipient-name" @click="previewIndex = i" :title="'Preview for ' + m.Email">
              {{ nameOf(m) }}
              <span v-if="missingFor(m).length" class="missing-dot" :title="'Nothing on file for: ' + missingFor(m).join(', ')">⚠️</span>
              <span v-if="sendStatus[m.id]?.ok" class="sent-mark" title="Sent">✓ sent</span>
              <span v-else-if="sendStatus[m.id]" class="fail-mark" :title="sendStatus[m.id].error">✗ failed</span>
            </button>
            <button class="remove" @click="removeRecipient(m.id)" title="Remove">✕</button>
          </li>
        </ul>
      </section>

      <!-- Message -->
      <section class="panel message">
        <div class="template-row">
          <select v-model="templateId" @change="loadTemplate" class="input">
            <option value="">Start from a template...</option>
            <optgroup label="Starters">
              <option v-for="t in STARTER_TEMPLATES" :key="t.id" :value="t.id">{{ t.name }}</option>
            </optgroup>
            <optgroup v-if="savedTemplates.length" label="Saved">
              <option v-for="t in savedTemplates" :key="t.id" :value="t.id">{{ t.name }}</option>
            </optgroup>
          </select>
          <button class="btn-secondary" @click="saveTemplate" :disabled="!subject && !body">💾 Save as template</button>
          <button v-if="isSaved(templateId)" class="btn-link danger" @click="deleteTemplate">Delete template</button>
        </div>

        <label class="field-label">Subject</label>
        <input ref="subjectEl" v-model="subject" class="input" placeholder="Subject" @focus="lastFocused = 'subject'">

        <label class="field-label">Message</label>
        <textarea ref="bodyEl" v-model="body" class="input body-input" rows="14" placeholder="Hi {Greeting}, ..." @focus="lastFocused = 'body'"></textarea>

        <div class="fields">
          <span class="fields-label">Insert a field:</span>
          <button v-for="(f, key) in MERGE_FIELDS" :key="key" class="chip" @mousedown.prevent @click="insertField(key)" :title="f.label">
            {{ '{' + key + '}' }}
          </button>
        </div>
        <p v-if="unknown.length" class="warn">
          Not a merge field (will be sent as typed): {{ unknown.map(k => '{' + k + '}').join(', ') }}
        </p>
        <p v-if="usesUpdateLink && loadingLinks" class="hint">Creating personal links...</p>
        <p v-else-if="linkError" class="warn">Personal links: {{ linkError }} <button class="btn-link" @click="ensureLinks">Try again</button></p>
        <p v-if="membersMissing.length" class="warn">
          ⚠️ {{ membersMissing.length }} recipient{{ membersMissing.length === 1 ? ' has' : 's have' }} a blank field this message uses - they're marked in the list.
        </p>
      </section>

      <!-- Preview -->
      <section class="panel preview">
        <div class="panel-head">
          <h2>Preview</h2>
          <div v-if="sendable.length" class="pager">
            <button class="btn-link" :disabled="previewIndex === 0" @click="previewIndex--">‹</button>
            <span>{{ previewIndex + 1 }} / {{ sendable.length }}</span>
            <button class="btn-link" :disabled="previewIndex >= sendable.length - 1" @click="previewIndex++">›</button>
          </div>
        </div>
        <template v-if="preview">
          <p class="preview-to">To: <strong>{{ nameOf(previewMember) }}</strong> &lt;{{ previewMember.Email }}&gt;</p>
          <p v-if="missingFor(previewMember).length" class="warn">Nothing on file for: {{ missingFor(previewMember).join(', ') }}</p>
          <div class="preview-subject">{{ preview.subject || '(no subject)' }}</div>
          <div class="preview-body">{{ preview.body || '(no message)' }}</div>
          <div class="preview-actions">
            <a class="btn-secondary" :href="mailtoFor(previewMember)">✉️ Open in my email app</a>
            <button class="btn-secondary" @click="copyPreview">📋 Copy this email</button>
          </div>
        </template>
        <p v-else class="hint">Add recipients to see each person's copy.</p>
      </section>
    </div>

    <div class="send-bar">
      <span class="send-note">
        Sends each person their own copy from <strong>membership@gcdoc.com</strong> (replies come back there), and notes it
        in their member history. Brevo's free plan allows {{ BREVO_DAILY_LIMIT }} a day.
        <template v-if="sending"><br><strong>Sending {{ progress.done }} / {{ progress.total }}... keep this page open.</strong></template>
        <template v-else-if="failedCount"><br><span class="fail-mark">{{ failedCount }} failed - hover ✗ in the list for why. Send again to retry just those.</span></template>
      </span>
      <span v-if="flash" class="flash">{{ flash }}</span>
      <button class="btn-secondary" :disabled="!sendable.length" @click="copyAddresses">📋 Copy {{ sendable.length }} addresses</button>
      <button class="btn-secondary" :disabled="!ready" @click="downloadCsv">⬇️ Merge CSV</button>
      <button class="btn-primary" :disabled="!ready || sending || !unsent.length" @click="sendAll">
        {{ sending ? 'Sending...' : !unsent.length && sentCount ? '✓ All sent' : `📤 Send ${unsent.length} email${unsent.length === 1 ? '' : 's'}` }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.composer { font-family: system-ui, -apple-system, sans-serif; color: #1f2937; display: flex; flex-direction: column; gap: 1rem; }
.composer-header h1 { margin: 0; }
.subtitle { margin: 0.25rem 0 0; color: #6b7280; font-size: 0.9rem; }

.composer-grid { display: grid; grid-template-columns: 1fr; gap: 1rem; }
@media (min-width: 1100px) { .composer-grid { grid-template-columns: 260px minmax(0, 1.2fr) minmax(0, 1fr); align-items: start; } }

.panel { background: white; border: 1px solid #e5e7eb; border-radius: 0.5rem; padding: 1rem; display: flex; flex-direction: column; gap: 0.5rem; min-width: 0; }
.panel-head { display: flex; justify-content: space-between; align-items: center; }
.panel h2 { margin: 0; font-size: 1rem; }
.count { background: #eef2ff; color: #3730a3; border-radius: 999px; padding: 0 0.5rem; font-size: 0.8rem; margin-left: 0.25rem; }

.hint { color: #6b7280; font-size: 0.85rem; margin: 0; }
.warn { color: #b45309; background: #fffbeb; border: 1px solid #fde68a; border-radius: 0.375rem; padding: 0.4rem 0.6rem; font-size: 0.8rem; margin: 0; }

.recipient-list { list-style: none; margin: 0; padding: 0; max-height: 60vh; overflow-y: auto; }
.recipient-list li { display: flex; align-items: center; border-radius: 0.25rem; }
.recipient-list li.active { background: #eef2ff; }
.recipient-name { flex: 1; text-align: left; background: none; border: none; padding: 0.3rem 0.4rem; cursor: pointer; font-size: 0.85rem; color: #1f2937; }
.missing-dot { font-size: 0.7rem; }
.sent-mark { color: #15803d; font-size: 0.7rem; font-weight: 700; margin-left: 0.25rem; }
.fail-mark { color: #b91c1c; font-size: 0.75rem; font-weight: 700; margin-left: 0.25rem; }
.remove { background: none; border: none; color: #9ca3af; cursor: pointer; padding: 0 0.4rem; }
.remove:hover { color: #b91c1c; }

.template-row { display: flex; gap: 0.5rem; align-items: center; flex-wrap: wrap; }
.template-row select { flex: 1; min-width: 180px; }
.field-label { font-size: 0.8rem; font-weight: 700; color: #374151; margin-top: 0.25rem; }
.input { width: 100%; border: 1px solid #d1d5db; border-radius: 0.375rem; padding: 0.5rem 0.6rem; font-size: 0.9rem; box-sizing: border-box; font-family: inherit; background: white; }
.body-input { resize: vertical; line-height: 1.4; }

.fields { display: flex; flex-wrap: wrap; gap: 0.3rem; align-items: center; }
.fields-label { font-size: 0.75rem; color: #6b7280; margin-right: 0.25rem; }
.chip { border: 1px solid #c7d2fe; background: #eef2ff; color: #3730a3; border-radius: 999px; padding: 0.1rem 0.5rem; font-size: 0.75rem; cursor: pointer; font-family: ui-monospace, monospace; }
.chip:hover { background: #e0e7ff; }

.pager { display: flex; align-items: center; gap: 0.25rem; font-size: 0.85rem; color: #6b7280; }
.preview-to { margin: 0; font-size: 0.85rem; color: #374151; word-break: break-all; }
.preview-subject { font-weight: 700; border-bottom: 1px solid #e5e7eb; padding-bottom: 0.4rem; }
.preview-body { white-space: pre-wrap; font-size: 0.9rem; line-height: 1.45; background: #f9fafb; border-radius: 0.375rem; padding: 0.75rem; max-height: 55vh; overflow-y: auto; }
.preview-actions { display: flex; gap: 0.5rem; flex-wrap: wrap; }

.send-bar { display: flex; gap: 0.75rem; align-items: center; flex-wrap: wrap; background: white; border: 1px solid #e5e7eb; border-radius: 0.5rem; padding: 0.75rem 1rem; }
.send-note { flex: 1; min-width: 240px; font-size: 0.8rem; color: #6b7280; }
.flash { color: #15803d; font-weight: 600; font-size: 0.85rem; }

.btn-primary { background: #4f46e5; color: white; padding: 0.5rem 1rem; border-radius: 0.375rem; font-weight: 600; border: none; cursor: pointer; }
.btn-primary:disabled { background: #a5b4fc; cursor: not-allowed; }
.btn-secondary { border: 1px solid #cbd5e1; background: white; color: #1f2937; padding: 0.45rem 0.8rem; border-radius: 0.375rem; font-weight: 600; cursor: pointer; font-size: 0.85rem; text-decoration: none; white-space: nowrap; }
.btn-secondary:hover:not(:disabled) { background: #f3f4f6; }
.btn-secondary:disabled { color: #9ca3af; cursor: not-allowed; }
.btn-link { background: none; border: none; color: #4f46e5; font-weight: 700; cursor: pointer; font-size: 0.85rem; }
.btn-link:disabled { color: #d1d5db; cursor: default; }
.btn-link.danger { color: #b91c1c; }
</style>
