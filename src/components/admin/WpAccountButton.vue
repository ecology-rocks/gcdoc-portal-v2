<script setup>
import { ref, computed } from 'vue'
import { auth } from '@/firebase'

// "Create website account" for a member: makes their gcdoc.com login, which triggers the site's
// welcome email with their username and password (netlify/functions/wp-create-user.js -> WP plugin).
// For an existing account, "Send password reset email" sends WordPress's standard reset email.
const props = defineProps({ member: { type: Object, required: true } })

const busy = ref(false)
const message = ref('')
const isError = ref(false)
const hasAccount = computed(() => Boolean(props.member.WpUsername))
const hasEmail = computed(() => String(props.member.Email || '').includes('@'))

const run = async (resend) => {
  const who = `${props.member.FirstName || ''} ${props.member.LastName || ''}`.trim() || props.member.Email
  const question = resend
    ? `Send ${who} a password reset email for their gcdoc.com account?`
    : `Create a gcdoc.com account for ${who} (${props.member.Email})? They'll get the website's welcome email with their username and password.`
  if (!confirm(question)) return
  busy.value = true
  message.value = ''
  isError.value = false
  try {
    const token = await auth.currentUser?.getIdToken()
    const res = await fetch('/.netlify/functions/wp-create-user', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ memberId: props.member.id || props.member.Email, resend })
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok || !data.ok) throw new Error(data.error || `Failed (${res.status})`)
    message.value = data.resent
      ? `✓ Password reset email sent (username ${data.username}).`
      : data.existed
        ? `They already had an account (username ${data.username}) - nothing created. Use "Send password reset email" if they can't log in.`
        : `✓ Account created (username ${data.username}) and welcome email sent.`
  } catch (err) {
    console.error('Create website account failed', err)
    isError.value = true
    message.value = err.message
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="wp-account">
    <template v-if="hasAccount">
      <span class="wp-label">🌐 Website: <strong>{{ member.WpUsername }}</strong></span>
      <button type="button" class="btn-link" :disabled="busy" @click="run(true)">{{ busy ? 'Sending...' : 'Send password reset email' }}</button>
    </template>
    <button v-else type="button" class="btn-account" :disabled="busy || !hasEmail" :title="hasEmail ? '' : 'Add an email address first'" @click="run(false)">
      {{ busy ? 'Creating...' : '🌐 Create website account' }}
    </button>
    <div v-if="message" class="wp-msg" :class="{ error: isError }">{{ message }}</div>
  </div>
</template>

<style scoped>
.wp-account { display: flex; flex-wrap: wrap; align-items: center; gap: 0.4rem; margin-top: 0.5rem; font-size: 0.8rem; }
.wp-label { color: #374151; }
.btn-account { border: 1px solid #c7d2fe; background: #eef2ff; color: #3730a3; border-radius: 0.375rem; padding: 0.3rem 0.6rem; font-weight: 600; font-size: 0.8rem; cursor: pointer; }
.btn-account:hover:not(:disabled) { background: #e0e7ff; }
.btn-account:disabled { opacity: 0.6; cursor: not-allowed; }
.btn-link { background: none; border: none; color: #4f46e5; font-weight: 700; cursor: pointer; font-size: 0.8rem; padding: 0; }
.btn-link:disabled { color: #9ca3af; }
.wp-msg { flex-basis: 100%; color: #15803d; }
.wp-msg.error { color: #b91c1c; }
</style>
