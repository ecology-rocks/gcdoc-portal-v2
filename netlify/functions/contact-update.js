import { initializeApp, cert, getApps } from 'firebase-admin/app'
import { getFirestore, Timestamp } from 'firebase-admin/firestore'
import { getAuth } from 'firebase-admin/auth'
import { randomBytes } from 'node:crypto'

// "Check your contact info" links. A member gets a personal link (gcdoc.com/update-info/?t=TOKEN)
// in a mail-merge email; the WP [gcdoc_update_info] page shows what we have on file and lets them
// confirm it or send corrections. Corrections never touch the member doc here - they wait in
// contactUpdates for the admin to approve in the portal (ContactUpdates.vue).
//
// Tokens live in contactTokens/{token} -> { memberId }, NOT on the member doc: the members rule
// allows public `get`, so anything on the member doc is readable by anyone who knows the email.
// contactTokens has no Firestore rule, so only this function (admin SDK) can read it.
//
// From WordPress (X-Report-Secret), identified by EITHER the emailed link's token OR, for a member
// logged into gcdoc.com, their WP account email (WP vouches for it, as with the hours/dues pages):
//   get    { token | email }                         -> { ok, member: { ...EDITABLE }, confirmedAt, pendingAt }
//   submit { token | email, kind: 'confirm' | 'changes', fields, note } -> { ok, kind }
// Errors come back as { ok: false, error: 'invalid_link' | 'no_member' | 'bad_email' }
// From the portal (admin's Firebase ID token):
//   tokens { memberIds }                     -> { tokens: { memberId: token } }  (reuses existing ones)

// Keep in sync with CONTACT_FIELDS in src/utils/contactUpdates.js and the WP form
const EDITABLE = [
  'FirstName', 'LastName', 'FirstName2', 'LastName2',
  'Address', 'City', 'State', 'Zip',
  'Phone1', 'Phone1Type', 'Phone2', 'PhoneType2',
  'Email'
]
const MAX_TOKENS_PER_CALL = 500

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

class InputError extends Error {}

const str = (v, max = 120) => String(v ?? '').trim().slice(0, max)
const newToken = () => randomBytes(24).toString('base64url')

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

// Member doc by ID, following MovedToEmail if their email changed since (e.g. after the link was sent)
async function followMoves(db, id, error) {
  for (let hops = 0; hops < 3; hops++) {
    const snap = await db.collection('members').doc(id).get()
    if (!snap.exists) throw new InputError(error)
    const moved = snap.data().MovedToEmail
    if (!moved) return snap
    id = moved
  }
  throw new InputError(error)
}

// The member a WP request is about: by the emailed link's token, or by a logged-in member's email
async function memberForRequest(db, payload) {
  const token = str(payload.token, 80)
  if (token) {
    if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) throw new InputError('invalid_link')
    const t = await db.collection('contactTokens').doc(token).get()
    if (!t.exists) throw new InputError('invalid_link')
    return followMoves(db, t.data().memberId, 'invalid_link')
  }
  const email = str(payload.email).toLowerCase()
  if (!email.includes('@')) throw new InputError('no_member')
  // Doc ID is the lowercased email; older docs may only match on the Email field
  const direct = await db.collection('members').doc(email).get()
  if (direct.exists) return followMoves(db, email, 'no_member')
  const q = await db.collection('members').where('Email', '==', email).limit(1).get()
  if (q.empty) throw new InputError('no_member')
  return followMoves(db, q.docs[0].id, 'no_member')
}

async function pendingFor(db, memberId) {
  const q = await db.collection('contactUpdates')
    .where('memberId', '==', memberId).where('status', '==', 'pending').limit(1).get()
  return q.docs[0] || null
}

const tsIso = (ts) => (ts?.toDate ? ts.toDate().toISOString() : '')

async function getInfo(db, payload) {
  const snap = await memberForRequest(db, payload)
  const m = snap.data()
  const pending = await pendingFor(db, snap.id)
  return {
    ok: true,
    member: Object.fromEntries(EDITABLE.map(k => [k, str(m[k])])),
    confirmedAt: tsIso(m.ContactConfirmedAt),
    pendingAt: pending ? tsIso(pending.data().submittedAt) : ''
  }
}

async function submit(db, payload) {
  const snap = await memberForRequest(db, payload)
  const m = snap.data()
  const note = str(payload.note, 1000)
  const fields = payload.fields && typeof payload.fields === 'object' ? payload.fields : {}

  const changes = {}
  if (payload.kind === 'changes') {
    for (const key of EDITABLE) {
      if (!(key in fields)) continue
      const to = key === 'Email' ? str(fields[key]).toLowerCase() : str(fields[key])
      const from = str(m[key])
      if (to !== (key === 'Email' ? from.toLowerCase() : from)) changes[key] = { from, to }
    }
    if (changes.Email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(changes.Email.to)) throw new InputError('bad_email')
  }

  const now = Timestamp.now()
  const memberRef = db.collection('members').doc(snap.id)

  // Nothing changed and nothing to say = a confirmation
  if (!Object.keys(changes).length && !note) {
    const batch = db.batch()
    batch.update(memberRef, { ContactConfirmedAt: now })
    batch.set(memberRef.collection('changelog').doc(), { date: now, type: 'contact_confirmed', by: 'website', via: payload.token ? 'link' : 'login' })
    await batch.commit()
    return { ok: true, kind: 'confirm' }
  }

  // One pending request per member: a second submission replaces the first
  const existing = await pendingFor(db, snap.id)
  const data = {
    memberId: snap.id,
    memberName: [m.FirstName, m.LastName].filter(Boolean).join(' '),
    changes,
    note,
    status: 'pending',
    submittedAt: now,
    via: payload.token ? 'link' : 'login'
  }
  if (existing) await existing.ref.set(data)
  else await db.collection('contactUpdates').add(data)
  return { ok: true, kind: 'changes' }
}

async function tokensFor(db, memberIds) {
  const ids = [...new Set((Array.isArray(memberIds) ? memberIds : []).map(id => str(id).toLowerCase()).filter(Boolean))]
  if (ids.length > MAX_TOKENS_PER_CALL) throw new InputError(`At most ${MAX_TOKENS_PER_CALL} members per call.`)
  const out = {}
  // Reuse a member's existing token, so a reminder email carries the same link as the first one
  for (let i = 0; i < ids.length; i += 30) {
    const chunk = ids.slice(i, i + 30)
    const q = await db.collection('contactTokens').where('memberId', 'in', chunk).get()
    q.docs.forEach(d => { out[d.data().memberId] = d.id })
  }
  const missing = ids.filter(id => !out[id])
  for (let i = 0; i < missing.length; i += 400) {
    const batch = db.batch()
    missing.slice(i, i + 400).forEach(id => {
      const token = newToken()
      batch.create(db.collection('contactTokens').doc(token), { memberId: id, createdAt: Timestamp.now() })
      out[id] = token
    })
    await batch.commit()
  }
  return { tokens: out }
}

export async function handler(event) {
  if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'Method Not Allowed' }

  let payload
  try {
    payload = JSON.parse(event.body || '{}')
  } catch {
    return json(400, { error: 'Invalid JSON body' })
  }

  try {
    const db = getDb()

    if (payload.action === 'tokens') {
      if (!(await adminEmail(db, event))) return json(401, { error: 'Only the portal admin can create links.' })
      return json(200, await tokensFor(db, payload.memberIds))
    }

    const providedSecret = event.headers['x-report-secret'] || payload.secret
    if (!process.env.REPORT_API_SECRET || providedSecret !== process.env.REPORT_API_SECRET) {
      return { statusCode: 401, body: 'Unauthorized' }
    }
    if (payload.action === 'get') return json(200, await getInfo(db, payload))
    if (payload.action === 'submit') return json(200, await submit(db, payload))
    return json(400, { error: 'Unknown action.' })
  } catch (err) {
    if (err instanceof InputError) return json(200, { ok: false, error: err.message })
    console.error('contact-update failed', err)
    return json(500, { error: 'Server error' })
  }
}
