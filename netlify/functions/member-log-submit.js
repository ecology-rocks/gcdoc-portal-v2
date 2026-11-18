import { initializeApp, cert, getApps } from 'firebase-admin/app'
import { getFirestore, Timestamp } from 'firebase-admin/firestore'

// Reused across warm invocations so we don't re-init Firebase on every request.
function getDb() {
  if (!getApps().length) {
    const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON)
    initializeApp({ credential: cert(serviceAccount) })
  }
  return getFirestore()
}

const normalizeEmail = (value) => String(value || '').trim().toLowerCase()
const isValidEmail = (value) => /.+@.+\..+/.test(value)

// Mirrors logsStore.js's logType() getter so credited hours match what the portal computes.
const TYPES = {
  MAINT: 'Cleaning / Maintenance (2x + Blue Ribbon)',
  STANDARD: 'Standard / Regular (1x)',
  SETUP: 'Trial Setup / Teardown (2x)'
}

// Doc ID is the lowercased email, so look that up first - it matches no matter how the Email field
// is capitalised. Fall back to the field for any older doc whose ID isn't the email.
async function findMember(db, email) {
  const byId = await db.collection('members').doc(email).get()
  if (byId.exists) return byId.data()
  const byField = await db.collection('members').where('Email', '==', email).limit(1).get()
  return byField.empty ? null : byField.docs[0].data()
}

function resolveType(rawType) {
  const val = String(rawType || '').toUpperCase()
  if (val === 'MAINT' || val === TYPES.MAINT.toUpperCase()) return TYPES.MAINT
  if (val === 'SETUP' || val === TYPES.SETUP.toUpperCase()) return TYPES.SETUP
  return TYPES.STANDARD
}

function isDoubleCredit(type) {
  return type === TYPES.MAINT || type === TYPES.SETUP
}

export async function handler(event) {
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, body: 'Method Not Allowed' }
  }

  let payload
  try {
    payload = JSON.parse(event.body || '{}')
  } catch {
    return { statusCode: 400, body: 'Invalid JSON body' }
  }

  const providedSecret = event.headers['x-report-secret'] || payload.secret
  if (!process.env.REPORT_API_SECRET || providedSecret !== process.env.REPORT_API_SECRET) {
    return { statusCode: 401, body: 'Unauthorized' }
  }

  const email = normalizeEmail(payload.email)
  if (!email || !isValidEmail(email)) {
    return { statusCode: 400, body: 'A valid email is required' }
  }

  const activity = String(payload.activity || '').trim()
  if (!activity) {
    return { statusCode: 400, body: 'Activity is required' }
  }

  const clockHours = Number(payload.clockHours)
  if (!Number.isFinite(clockHours) || clockHours <= 0) {
    return { statusCode: 400, body: 'clockHours must be a positive number' }
  }

  // A plain 'YYYY-MM-DD' is stored at noon UTC: still that calendar day in Ohio (the portal) and on
  // this UTC server. new Date('YYYY-MM-DD') would be UTC midnight - the previous evening in Ohio.
  const dayMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(payload.date || ''))
  const dateInput = dayMatch
    ? new Date(Date.UTC(Number(dayMatch[1]), Number(dayMatch[2]) - 1, Number(dayMatch[3]), 12))
    : payload.date ? new Date(payload.date) : new Date()
  if (Number.isNaN(dateInput.getTime())) {
    return { statusCode: 400, body: 'Invalid date' }
  }

  const type = resolveType(payload.type)

  try {
    const db = getDb()
    const member = await findMember(db, email)
    if (!member) {
      // The WP plugin turns a 404 into an "email doesn't match" message for the member
      return { statusCode: 404, body: 'No member found for that email' }
    }
    const memberName = `${member.LastName || ''}, ${member.FirstName || ''}`.trim()

    const roundedClockHours = Math.max(0.25, Math.round(clockHours * 4) / 4)
    const hours = isDoubleCredit(type) ? roundedClockHours * 2 : roundedClockHours

    await db.collection('logs').add({
      MemberEmail: email,
      MemberName: memberName,
      Activity: activity,
      type,
      Sport: '',
      Date: Timestamp.fromDate(dateInput),
      clockHours: roundedClockHours,
      Hours: hours,
      Status: 'pending',
      SourceSheet: 'wp-plugin',
      FiscalYearRollover: 'No'
    })

    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ success: true, clockHours: roundedClockHours, hours, type })
    }
  } catch (err) {
    return { statusCode: 500, body: `Server error: ${err.message}` }
  }
}
