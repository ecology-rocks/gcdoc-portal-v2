// Mail merge: {Field} placeholders in a subject/body, filled per member.
import { APPLICANT_CHECKLIST, DUES_YEAR, duesStatus, duesPendingText } from '@/stores/membersStore'
import { updateLinkFor } from '@/utils/contactUpdates'

const str = (v) => String(v ?? '').trim()
const join = (parts, sep) => parts.map(str).filter(Boolean).join(sep)

const isApplicant = (m) => str(m.MembershipType).toLowerCase() === 'applicant'

const cityLine = (m) => join([str(m.City), join([m.State, m.Zip], ' ')], ', ')

const phoneList = (m) => [
  [m.Phone1, m.Phone1Type],
  [m.Phone2, m.PhoneType2],
  [m.Phone3, m.PhoneType3]
].filter(([p]) => str(p)).map(([p, t]) => (str(t) ? `${str(p)} (${str(t)})` : str(p)))

// key -> { label, value(member, ctx), blank? }. `blank` is what shows when the member has nothing on
// file - for contact fields, so a "please check your info" email reads sensibly instead of having a gap.
export const MERGE_FIELDS = {
  FirstName: { label: 'First name', value: (m) => str(m.FirstName) },
  LastName: { label: 'Last name', value: (m) => str(m.LastName) },
  // "Jane" or "Jane & John" for joint members
  Greeting: { label: 'Greeting names', value: (m) => join([m.FirstName, m.FirstName2], ' & ') },
  // "Jane Smith" or "Jane Smith & John Doe"
  FullName: {
    label: 'Full name(s)',
    value: (m) => join([join([m.FirstName, m.LastName], ' '), str(m.FirstName2) ? join([m.FirstName2, m.LastName2 || m.LastName], ' ') : ''], ' & ')
  },
  Email: { label: 'Email', value: (m) => str(m.Email) },
  Address: { label: 'Street address', value: (m) => str(m.Address), blank: '(none on file)' },
  CityLine: { label: 'City, ST Zip', value: cityLine, blank: '(none on file)' },
  AddressBlock: {
    label: 'Full address (2 lines)',
    value: (m) => join([m.Address, cityLine(m)], '\n'),
    blank: '(none on file)'
  },
  Phone: { label: 'Main phone', value: (m) => str(m.Phone1), blank: '(none on file)' },
  Phones: { label: 'All phones', value: (m) => phoneList(m).join(', '), blank: '(none on file)' },
  MembershipType: { label: 'Membership type', value: (m) => str(m.MembershipType) },
  Joined: { label: 'Year joined', value: (m) => str(m.Joined) },
  FYHours: { label: 'Hours this FY', value: (m, ctx) => String(ctx.fyHours?.[str(m.Email).toLowerCase()] ?? 0) },
  DuesStatus: {
    label: `${DUES_YEAR} dues status`,
    value: (m) => {
      const s = duesStatus(m)
      if (s === 'paid') return 'Paid'
      if (s === 'pending') return join(['Pending', duesPendingText(m) && `(${duesPendingText(m)})`], ' ')
      return 'Not paid'
    }
  },
  ApplicantStepsDone: {
    label: 'Applicant steps done',
    value: (m) => (isApplicant(m) ? APPLICANT_CHECKLIST.filter(i => m[i.field]).map(i => i.label).join(', ') : ''),
    blank: '(none yet)'
  },
  ApplicantStepsLeft: {
    label: 'Applicant steps left',
    value: (m) => (isApplicant(m) ? APPLICANT_CHECKLIST.filter(i => !m[i.field]).map(i => i.label).join(', ') : ''),
    blank: '(all done)'
  },
  Year: { label: 'This year', value: () => String(new Date().getFullYear()) },
  // Personal "check your contact info" link; the composer fetches tokens into ctx.updateTokens
  UpdateLink: {
    label: 'Personal link to confirm/correct contact info',
    value: (m, ctx) => updateLinkFor(ctx.updateTokens?.[m.id])
  }
}

const PLACEHOLDER = /\{([A-Za-z0-9]+)\}/g

// Field keys used in the given texts, in order, without repeats (unknown ones included)
export const fieldsIn = (...texts) => [...new Set(texts.flatMap(t => [...String(t || '').matchAll(PLACEHOLDER)].map(x => x[1])))]

export const unknownFields = (...texts) => fieldsIn(...texts).filter(k => !MERGE_FIELDS[k])

// Fields this member has nothing for (and no stand-in text), among those used - for warnings
export const missingFields = (member, ctx, ...texts) =>
  fieldsIn(...texts).filter(k => MERGE_FIELDS[k] && !MERGE_FIELDS[k].blank && !MERGE_FIELDS[k].value(member, ctx))

export const mergeText = (text, member, ctx = {}) =>
  String(text || '').replace(PLACEHOLDER, (whole, key) => {
    const field = MERGE_FIELDS[key]
    if (!field) return whole // leave unknown placeholders visible so they get noticed
    return field.value(member, ctx) || field.blank || ''
  })

// Starting points; saved templates (localStorage) sit alongside these
export const STARTER_TEMPLATES = [
  {
    id: 'starter-contact-check',
    name: 'Contact info check',
    subject: 'Please check your GCDOC contact info',
    body: `Hi {Greeting},

We're updating the club's membership records for {Year}. Here's what we have on file for you:

Name: {FullName}
Address:
{AddressBlock}
Phone: {Phones}
Email: {Email}

Please take a moment to confirm it's right, or fix anything that's wrong or missing - including how your name is spelled - here:
{UpdateLink}

(Or just reply to this email with any corrections.)

Thank you!
GCDOC Membership`
  },
  {
    id: 'starter-applicant',
    name: 'Applicant progress',
    subject: 'Your GCDOC membership application',
    body: `Hi {Greeting},

Thanks for applying to join GCDOC! Here's where your application stands:

Done so far: {ApplicantStepsDone}
Still to do: {ApplicantStepsLeft}

Reply to this email if you have any questions.

Thank you!
GCDOC Membership`
  }
]
