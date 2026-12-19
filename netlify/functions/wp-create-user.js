import { initializeApp, cert, getApps } from 'firebase-admin/app'
import { getFirestore, Timestamp } from 'firebase-admin/firestore'
import { getAuth } from 'firebase-admin/auth'

// Creates a member's gcdoc.com (WordPress) account from the portal, via the plugin's
// /wp-json/gcdoc/v1/create-member-user endpoint (same shared secret, other direction).
// Admin-only (Firebase ID token + admin role, like email-send.js).
//
// POST { memberId, resend? } -> { ok, existed, resent?, username, error? }
// On success: sets WpUsername / WpAccountAt on the member, logs 'wp_account' in their changelog and,
// for an Applicant, ticks the "Account Made" checklist step (+ its applicant_step entry).

const WP_SITE_URL = (process.env.WP_SITE_URL || 'https://gcdoc.com').replace(/\/$/, '')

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

// Same check as email-send.js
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

export async function handler(event) {
  if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'Method Not Allowed' }

  let payload
  try {
    payload = JSON.parse(event.body || '{}')
  } catch {
    return json(400, { error: 'Invalid JSON body' })
  }

  const db = getDb()
  const admin = await adminEmail(db, event)
  if (!admin) return json(401, { error: 'Only the portal admin can create website accounts.' })
  if (!process.env.REPORT_API_SECRET) return json(500, { error: 'REPORT_API_SECRET is not set in Netlify.' })

  const memberId = String(payload.memberId || '').trim().toLowerCase()
  const memberRef = db.collection('members').doc(memberId)
  const snap = memberId ? await memberRef.get() : null
  if (!snap?.exists) return json(404, { error: 'Member not found.' })
  const m = snap.data()

  let res
  try {
    res = await fetch(`${WP_SITE_URL}/wp-json/gcdoc/v1/create-member-user`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Report-Secret': process.env.REPORT_API_SECRET },
      body: JSON.stringify({
        email: m.Email || memberId,
        firstName: m.FirstName || '',
        lastName: m.LastName || '',
        resend: Boolean(payload.resend)
      })
    })
  } catch (err) {
    return json(502, { error: `Couldn't reach gcdoc.com: ${err.message}` })
  }
  const data = await res.json().catch(() => ({}))
  if (res.status === 404) return json(502, { error: 'gcdoc.com doesn\'t have the account endpoint yet - upload the latest GCDOC Member Hours plugin.' })
  if (res.status === 401 || res.status === 403) return json(502, { error: 'gcdoc.com refused the request (secret mismatch, or a security plugin blocking the REST API).' })
  if (!res.ok || !data.ok) return json(502, { error: data.error || data.message || `gcdoc.com error ${res.status}` })

  const now = Timestamp.now()
  const batch = db.batch()
  const log = (type, fields) => batch.set(memberRef.collection('changelog').doc(), { date: now, type, by: admin, ...fields })
  log('wp_account', { username: data.username, existed: Boolean(data.existed), resent: Boolean(data.resent) })
  // Remembered on the member so the portal can show "Website account: janesmith" and offer a resend
  const updates = { WpUsername: data.username, WpAccountAt: now }
  const isApplicant = String(m.MembershipType || '').toLowerCase() === 'applicant'
  if (isApplicant && !m.ApplicantAccountMade) {
    updates.ApplicantAccountMade = true
    log('applicant_step', { field: 'ApplicantAccountMade', label: 'Account Made', done: true })
  }
  batch.update(memberRef, { ...updates, updatedAt: now })
  await batch.commit()

  return json(200, { ok: true, existed: Boolean(data.existed), resent: Boolean(data.resent), username: data.username })
}
