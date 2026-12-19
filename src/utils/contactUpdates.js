// "Check your contact info" links - see netlify/functions/contact-update.js.

// The gcdoc.com page holding the [gcdoc_update_info] shortcode
export const UPDATE_INFO_URL = 'https://gcdoc.com/update-info/'

export const updateLinkFor = (token) => (token ? `${UPDATE_INFO_URL}?t=${encodeURIComponent(token)}` : '')

// Fields a member can correct. Keep in sync with EDITABLE in contact-update.js and the WP form.
export const CONTACT_FIELDS = [
  { key: 'FirstName', label: 'First name' },
  { key: 'LastName', label: 'Last name' },
  { key: 'FirstName2', label: 'Second person: first name' },
  { key: 'LastName2', label: 'Second person: last name' },
  { key: 'Address', label: 'Street address' },
  { key: 'City', label: 'City' },
  { key: 'State', label: 'State' },
  { key: 'Zip', label: 'Zip' },
  { key: 'Phone1', label: 'Phone' },
  { key: 'Phone1Type', label: 'Phone type' },
  { key: 'Phone2', label: 'Second phone' },
  { key: 'PhoneType2', label: 'Second phone type' },
  { key: 'Email', label: 'Email' }
]
export const contactFieldLabel = (key) => CONTACT_FIELDS.find(f => f.key === key)?.label || key

// Confirmed (or had corrections approved) since Jan 1 of this calendar year
export const contactConfirmedThisYear = (m) => {
  const d = m.ContactConfirmedAt?.toDate ? m.ContactConfirmedAt.toDate() : null
  return Boolean(d && d.getFullYear() === new Date().getFullYear())
}
