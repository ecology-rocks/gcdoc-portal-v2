import { initializeApp, cert, getApps } from 'firebase-admin/app'
import { getFirestore, Timestamp } from 'firebase-admin/firestore'
import { getAuth } from 'firebase-admin/auth'

// Sends the portal's mail-merge emails through Brevo's transactional API.
// Called by the portal (EmailComposer.vue) with the admin's Firebase ID token - not the WP shared
// secret - and only an admin (members/{email}.roles includes 'admin') may send.
//
// POST { messages: [{ memberId, subject, body }] }   (already merged on the portal, so what was
//      previewed is exactly what's sent; at most MAX_PER_CALL per call - the portal sends in chunks)
//   -> { results: [{ memberId, ok, messageId?, error? }] }
// The recipient address always comes from the member doc, never from the request.
// Each successful send adds an 'email_sent' changelog entry to that member.

const MAX_PER_CALL = 20 // keeps one call well inside Netlify's function time limit
const FROM = { name: process.env.EMAIL_FROM_NAME || 'GCDOC', email: process.env.EMAIL_FROM || 'membership@gcdoc.com' }
const REPLY_TO = { email: process.env.EMAIL_REPLY_TO || FROM.email, name: FROM.name }

function getDb() {
  if (!getApps().length) {
    const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON)
    initializeApp({ credential: cert(serviceAccount) })
  }
  return getFirestore()
}

const json = (statusCode, data) => ({
  statusCode,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(data)
})

const escapeHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
// Plain-text message as simple HTML too, so mail apps don't render it in a monospace box
const toHtml = (text) =>
  `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#111">${escapeHtml(text).replace(/\r?\n/g, '<br>')}</div>`

async function adminEmail(db, event) {
  const header = event.headers.authorization || event.headers.Authorization || ''
  const token = header.startsWith('Bearer ') ? header.slice(7) : ''
  if (!token) return null
  const decoded = await getAuth().verifyIdToken(token).catch(() => null)
  const email = String(decoded?.email || '').toLowerCase()
  if (!email) return null
  let snap = await db.collection('members').doc(email).get()
  if (!snap.exists) {
    const q = await db.collection('members').where('Email', '==', email).limit(1).get()
    snap = q.docs[0]
  }
  const roles = (snap?.data()?.roles || []).map(r => String(r).toLowerCase())
  return roles.includes('admin') ? email : null
}

async function sendOne(apiKey, to, subject, body) {
  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': apiKey, 'Content-Type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      sender: FROM,
      replyTo: REPLY_TO,
      to: [to],
      subject,
      textContent: body,
      htmlContent: toHtml(body)
    })
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.message || `Brevo error ${res.status}`)
  return data.messageId || ''
}

export async function handler(event) {
  if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'Method Not Allowed' }
  const apiKey = process.env.BREVO_API_KEY
  if (!apiKey) return json(500, { error: 'BREVO_API_KEY is not set in Netlify.' })

  let payload
  try {
    payload = JSON.parse(event.body || '{}')
  } catch {
    return json(400, { error: 'Invalid JSON body' })
  }

  const db = getDb()
  const sender = await adminEmail(db, event)
  if (!sender) return json(401, { error: 'Only the portal admin can send email.' })

  const messages = Array.isArray(payload.messages) ? payload.messages : []
  if (!messages.length) return json(400, { error: 'No messages.' })
  if (messages.length > MAX_PER_CALL) return json(400, { error: `At most ${MAX_PER_CALL} messages per call.` })

  const results = await Promise.all(messages.map(async (msg) => {
    const memberId = String(msg.memberId || '').trim().toLowerCase()
    const subject = String(msg.subject || '').trim().slice(0, 300)
    const body = String(msg.body || '').slice(0, 50000)
    try {
      if (!subject || !body.trim()) throw new Error('Missing subject or message.')
      const snap = await db.collection('members').doc(memberId).get()
      if (!snap.exists) throw new Error('Member not found.')
      const m = snap.data()
      const email = String(m.Email || '').trim()
      if (!email.includes('@')) throw new Error('No email address on file.')
      const name = [m.FirstName, m.LastName].filter(Boolean).join(' ')
      const messageId = await sendOne(apiKey, name ? { email, name } : { email }, subject, body)
      await db.collection('members').doc(memberId).collection('changelog').add({
        date: Timestamp.now(), type: 'email_sent', by: sender, subject, to: email, messageId
      })
      return { memberId, ok: true, messageId }
    } catch (err) {
      return { memberId, ok: false, error: err.message }
    }
  }))

  return json(200, { results })
}
