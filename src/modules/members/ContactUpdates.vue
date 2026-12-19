<script setup>
import { ref, reactive, computed, onMounted, onUnmounted } from 'vue'
import { collection, onSnapshot, query, where } from 'firebase/firestore'
import { db } from '@/firebase'
import { useMembersStore } from '@/stores/membersStore'
import { contactFieldLabel, contactConfirmedThisYear } from '@/utils/contactUpdates'

// Corrections members sent from gcdoc.com/update-info (netlify/functions/contact-update.js).
// Nothing reaches the member record until it's approved here.
const membersStore = useMembersStore()
const updates = ref([])
const loadError = ref('')
// per update id: { [field]: { apply: bool, value: string } }
const drafts = reactive({})
const busy = ref(null)
let unsubscribe = null

onMounted(async () => {
  await membersStore.initMembers()
  // Only an equality filter, so no composite index is needed; sorted below
  unsubscribe = onSnapshot(
    query(collection(db, 'contactUpdates'), where('status', '==', 'pending')),
    (snap) => {
      updates.value = snap.docs.map(d => ({ id: d.id, ...d.data() }))
        .sort((a, b) => (a.submittedAt?.toMillis?.() || 0) - (b.submittedAt?.toMillis?.() || 0))
      updates.value.forEach(u => {
        if (drafts[u.id]) return
        drafts[u.id] = Object.fromEntries(Object.entries(u.changes || {}).map(([k, c]) => [k, { apply: true, value: c.to }]))
      })
    },
    (err) => {
      console.error('contactUpdates listener failed', err)
      loadError.value = err.code === 'permission-denied'
        ? 'The Firestore rules don\'t allow reading contactUpdates yet - publish the new rule (see PLANNING.md, Phase 6).'
        : err.message
    }
  )
})
onUnmounted(() => unsubscribe?.())

const memberFor = (u) => membersStore.members.find(m => m.id === u.memberId)
const nameOf = (u) => {
  const m = memberFor(u)
  return m ? `${m.FirstName || ''} ${m.LastName || ''}`.trim() : u.memberName || u.memberId
}
const formatDate = (ts) => (ts?.toDate ? ts.toDate().toLocaleString() : '')

const approve = async (u) => {
  const values = Object.fromEntries(Object.entries(drafts[u.id] || {}).filter(([, d]) => d.apply).map(([k, d]) => [k, d.value]))
  if (values.Email !== undefined && !confirm(`This changes ${nameOf(u)}'s email to ${values.Email}, which moves their record, logs and vouchers to the new address (the same as Change Email). Remember to change it on their WordPress account too. Continue?`)) return
  busy.value = u.id
  try {
    await membersStore.applyContactUpdate(u, values, u.note)
  } catch (err) {
    console.error('Approve failed', err)
    alert(err.message)
  } finally {
    busy.value = null
  }
}

const dismiss = async (u) => {
  if (!confirm(`Dismiss ${nameOf(u)}'s update without changing anything?`)) return
  busy.value = u.id
  try {
    await membersStore.dismissContactUpdate(u)
  } catch (err) {
    console.error('Dismiss failed', err)
    alert(err.message)
  } finally {
    busy.value = null
  }
}

// How January's check is going, among members who aren't Inactive/Nonmember
const tracked = computed(() => membersStore.members.filter(m => !['inactive', 'nonmember'].includes(String(m.MembershipType || '').toLowerCase()) && !m.MovedToEmail))
const confirmedCount = computed(() => tracked.value.filter(contactConfirmedThisYear).length)
</script>

<template>
  <div class="contact-updates">
    <div class="header">
      <div>
        <h1>Contact Updates</h1>
        <p class="subtitle">
          Corrections members sent from their personal link on gcdoc.com. Nothing changes on the member record until you approve it.
        </p>
      </div>
      <div class="stat">
        <strong>{{ confirmedCount }}</strong> of {{ tracked.length }} members confirmed or updated their info in {{ new Date().getFullYear() }}
        <RouterLink to="/members?contact=unconfirmed" class="btn-link">See who hasn't →</RouterLink>
      </div>
    </div>

    <p v-if="loadError" class="warn">{{ loadError }}</p>
    <p v-else-if="!updates.length" class="empty">No updates waiting. 🎉</p>

    <div v-for="u in updates" :key="u.id" class="card">
      <div class="card-head">
        <div>
          <strong>{{ nameOf(u) }}</strong>
          <RouterLink :to="`/members/edit/${u.memberId}`" class="btn-link small">Open member</RouterLink>
          <div class="muted">Sent {{ formatDate(u.submittedAt) }}</div>
        </div>
        <span v-if="!memberFor(u)" class="warn small">Member record not found</span>
      </div>

      <p v-if="u.note" class="note">“{{ u.note }}”</p>

      <table v-if="Object.keys(u.changes || {}).length" class="changes">
        <thead><tr><th></th><th>Field</th><th>On file</th><th>They sent → will save</th></tr></thead>
        <tbody>
          <tr v-for="(c, key) in u.changes" :key="key" :class="{ off: !drafts[u.id]?.[key]?.apply }">
            <td><input type="checkbox" v-model="drafts[u.id][key].apply" title="Apply this change"></td>
            <td>{{ contactFieldLabel(key) }}</td>
            <td class="old">{{ memberFor(u)?.[key] ?? c.from }}<span v-if="!(memberFor(u)?.[key] ?? c.from)" class="muted">(blank)</span></td>
            <td><input v-model="drafts[u.id][key].value" class="input" :disabled="!drafts[u.id][key].apply"></td>
          </tr>
        </tbody>
      </table>
      <p v-else class="muted">No field changes - just the note above.</p>

      <div class="actions">
        <button class="btn-secondary" :disabled="busy === u.id" @click="dismiss(u)">Dismiss</button>
        <button class="btn-primary" :disabled="busy === u.id" @click="approve(u)">
          {{ busy === u.id ? 'Saving...' : Object.values(drafts[u.id] || {}).some(d => d.apply) ? '✓ Approve ticked changes' : '✓ Mark reviewed (no changes)' }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.contact-updates { font-family: system-ui, -apple-system, sans-serif; color: #1f2937; display: flex; flex-direction: column; gap: 1rem; max-width: 900px; }
.header { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 1rem; align-items: flex-end; }
.header h1 { margin: 0; }
.subtitle { margin: 0.25rem 0 0; color: #6b7280; font-size: 0.9rem; }
.stat { background: white; border: 1px solid #e5e7eb; border-radius: 0.5rem; padding: 0.6rem 0.9rem; font-size: 0.85rem; display: flex; flex-direction: column; gap: 0.2rem; }
.empty { color: #6b7280; font-style: italic; padding: 2rem; text-align: center; border: 2px dashed #e5e7eb; border-radius: 0.5rem; }
.warn { color: #b45309; background: #fffbeb; border: 1px solid #fde68a; border-radius: 0.375rem; padding: 0.5rem 0.75rem; margin: 0; }
.warn.small { font-size: 0.75rem; padding: 0.2rem 0.5rem; }
.card { background: white; border: 1px solid #e5e7eb; border-radius: 0.5rem; padding: 1rem; display: flex; flex-direction: column; gap: 0.6rem; }
.card-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 0.5rem; }
.muted { color: #6b7280; font-size: 0.8rem; }
.note { margin: 0; background: #f9fafb; border-left: 3px solid #c7d2fe; padding: 0.4rem 0.7rem; font-style: italic; white-space: pre-wrap; }
.changes { width: 100%; border-collapse: collapse; font-size: 0.875rem; }
.changes th, .changes td { text-align: left; padding: 0.4rem; border-bottom: 1px solid #f1f5f9; vertical-align: middle; }
.changes th { color: #475569; font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.03em; }
.changes tr.off td:not(:first-child) { opacity: 0.45; }
.old { color: #6b7280; }
.input { width: 100%; border: 1px solid #d1d5db; border-radius: 0.375rem; padding: 0.35rem 0.5rem; font-size: 0.875rem; box-sizing: border-box; }
.actions { display: flex; justify-content: flex-end; gap: 0.5rem; }
.btn-primary { background: #4f46e5; color: white; padding: 0.5rem 1rem; border-radius: 0.375rem; font-weight: 600; border: none; cursor: pointer; }
.btn-primary:disabled, .btn-secondary:disabled { opacity: 0.6; cursor: not-allowed; }
.btn-secondary { border: 1px solid #cbd5e1; background: white; padding: 0.45rem 0.9rem; border-radius: 0.375rem; font-weight: 600; cursor: pointer; }
.btn-link { color: #4f46e5; font-weight: 700; font-size: 0.85rem; text-decoration: none; margin-left: 0.5rem; }
.btn-link.small { font-size: 0.75rem; }
.stat .btn-link { margin-left: 0; }
</style>
