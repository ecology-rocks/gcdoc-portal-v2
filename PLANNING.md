# GCDOC Portal — Planned Changes

_Last updated: 2026-10-01_

Roadmap ordered by dependency (each phase simplifies the next), not by original request order.

## Completed

### Phase 1 — Sunset unused features ✅
Classes/Registration module fully removed (`classStore.js`, `ClassDashboard.vue`, `RegistrarView.vue`, dead nav links). Member-dogs feature (`DogManager.vue`, `DogModal.vue`, `dogStore.js`, Dogs import/export tab) also sunset and removed 2026-10-12; existing `dogs` Firestore docs and rule left in place, unused. Member portal accounts sunset — only admin (`reallyjustsam@gmail.com`) and the `kiosk@gcdoc.com` terminal have accounts now; email-link sign-in and registrar/teacher roles removed from `authStore.js` and `Login.vue`.

### Phase 2 — Hours tracker in the WordPress plugin ✅
`netlify/functions/member-log-submit.js` + `[gcdoc_log_hours]` shortcode let members self-log hours from WordPress, landing in the existing approval queue with `SourceSheet: "wp-plugin"`. **Sheet links (2026-10-30)**: `[gcdoc_hours]` log tables gained a "Sheet" column linking to the scanned sign-in sheet; `member-report.js` maps each log's `SourceSheet` (sheet `shortId`) to the sheet's `imageUrl`, skipping any shortId shared by more than one sheet. **FY sheet codes (2026-10-30)**: new sheets get `<FY>-<4 random digits>` codes (e.g. `27-4821`, FY of the upload date), checked unique in `sheetsStore.js`. Codes are written on the paper, so they're never changed after upload; the ~6 sheets uploaded before this keep their plain 4-digit codes.

### Phase 4 — Dues tracking ✅ (mostly)
Went further than originally scoped — this one's essentially done, not just started:
- `Dues2026Paid` / `Dues2026PaidAt` fields on the member doc, with a toggle badge + "2026 Dues Unpaid Only" filter + Paid/Outstanding/Total summary bar in `MemberManager.vue`
- **Pending dues (2026-10-22)**: third status for members who are nearly done (waiver missing, check in the mail, other + note). `Dues2026Pending*` fields, `setDuesStatus` (paid and pending are exclusive; changelog `dues_pending` / `dues_pending_cleared`), shared `DuesStatusBadge.vue` menu on Members + Dashboard, dues filter dropdown and Pending count on Members. Website shows a pending message (reason category only, never the note) and hides the pay steps so nobody pays twice.
- Paid status now surfaces on the WP shortcodes (`[gcdoc_hours]`, new `[gcdoc_dues_owed]`), with "Pay Your Dues" / "Enter Missing Hours" buttons that disappear once marked paid
- `VotedInDate` field + automatic dues exemption (voted in after July 1 → no dues owed for the cycle starting the following Oct 1), computed in `member-report.js`, only applies when a date is actually on file
- **Still open**: `gcdoc_calculate_dues()` only exists in PHP (`gcdoc-member-hours.php`) — never got ported to a shared JS util, so the portal has no way to independently compute/display a dues amount itself. Low priority since nothing in the portal needs that today, but flagged here so it doesn't get lost.

## Phase 3 — Member changelog + log compression (changelog built; compression not yet built)

Current state is a band-aid, not a real data model. `MembershipType` is a single mutable string field on the member doc (`Active`/`Inactive`/etc. — no history of *when* someone went inactive or why), so the portal can only ever show "current status," never "was this person an active member in FY2023?" The Members view now hides `Inactive` by default via a UI filter (`src/modules/members/MemberManager.vue`), which solves today's clutter problem but doesn't solve historical reporting. Separately, `src/stores/logsStore.js` pulls the *entire* `logs` collection into memory via a live listener for every admin session — fine today, but unbounded growth over years is a real future cost/performance problem.

**Design (settled 2026-10-01)**: `members/{email}` stays the single source of "current state" exactly as today — no parallel per-year snapshot collection. Add one append-only subcollection per member, `members/{email}/changelog/{id}`, of typed event docs:

```
{ date, type: "status_change", from: "Applicant", to: "Regular", note: "" }
{ date, type: "dues_payment", fiscalYear: 2025, amount: 50 }
{ date, type: "dues_exempt", fiscalYear: 2026, reason: "voted-in" }
{ date, type: "fy_summary", fiscalYear: 2023, totalHours: 180, stdVouchers: 7, blueVouchers: 2 }
{ date, type: "note", text: "Moved to Florida" }
```

The changelog is pure history — it never overrides "current." Every existing place that updates the member doc (status dropdown, dues toggle) also appends one changelog entry alongside its existing write.

**Log compression**: a deliberate "Close out FY" admin action (not automatic) that, per member: sums that FY's `logs` into one `fy_summary` changelog entry, exports the detailed logs for that FY to CSV (reusing the existing `CsvImporter.vue` export pattern) as a backup, then deletes those `logs` docs from Firestore — keeping the live collection bounded to recent years while still answering "how many hours in 2023."

**Known gap**: no historical backfill for years before this ships (old MembershipType/dues history isn't reconstructable from current data).

**Archival records reviewed (2026-10-01)**, at `Z:\My Drive\GCDOC\GCDOC Membership\Archival Records` — a messy mix overall (dues-deposit batches keyed by name only, no stable match key, patchy year coverage), but a few genuinely clean, usable snapshots turned up:
- `2025 End of year PDF.pdf` (pulled 10/3/2025) — best source found: full active roster with Member Type, closed-out FY2025 hours total, email, and original "Became Member" join year. ~175-190 members. Strong candidate to seed FY2025 `fy_summary` + `status_change` changelog entries once this phase is built. (`2025 membership database.pdf` is a near-duplicate of this, pulled 2 days earlier — skip it.)
- `Backup of Qry - Active member mailing with phone email.xlk` (actually .xlsx, just renamed; Dec 2017) — 194 active members with name/email/phone/Member Type, no hours.
- `Gem City Agility Club Membership List_2015...xlsx` (2015) — ~230-240 rows, contact info only, membership type would need color-coded legend extraction (extra work).
- Rough club-size trend from these three alone: ~230-240 (2015) → 194 active (2017) → ~175-190 with logged hours (2025). Caveat: the 2025 figure may undercount members with exactly 0 logged hours, since it's an hours-report pivot.
- Everything else in that folder (dues-deposit batches, meeting-count sheet, applicant cleanup sheet, 2014 directory docs) was judged not worth importing for this phase — name-only matching risk or off-topic.
- Not yet imported anywhere — this is just a scouted inventory for when the changelog system is actually built.

**Changelog built (2026-10-12)** — the history half of this phase is done; log compression is not:
- `members/{email}/changelog/{id}` subcollection, append-only. Helpers + event types documented at the top of `src/stores/membersStore.js`. Each entry has `date`, `type`, `by` (admin email) plus type fields.
- Event types shipped: `status_change {from, to, note}`, `dues_payment {duesYear}`, `dues_payment_reversed {duesYear}`, `email_change {from, to}`, `applicant_step {field, label, done}` (applicant checklist boxes, list in `APPLICANT_CHECKLIST`), `note {text}`. Dues entries record paid/unpaid only — no dollar amount, since dues calc still lives only in PHP (see Phase 4 "still open").
- Written in the same batch as the member update in: `addMember`, `updateMember` (only when `MembershipType` actually changes; optional "Reason for type change" field on the edit form), `setDuesPaid`, `importGenericRows` (new members + type changes), `transferMemberEmail` (copies the whole changelog to the new email and logs the change; the old member doc is kept, marked `Inactive` with `MovedToEmail`).
- UI: "History" panel on the Edit Member page (`src/modules/members/components/MemberChangelog.vue`) with manual "Add Note".
- Firestore rule `members/{memberId}/changelog/{entryId}`: read/create/delete for admin, no update. Lives in `firestore.local` (gitignored) — must be published to Firebase.
- `fy_summary` / `dues_exempt` types are designed but not emitted yet — they belong with the close-out action.

- Not yet built: the FY close-out/export/delete admin action (would emit `fy_summary`), and the one-time FY2025 seed from `2025 End of year PDF.pdf`
- Worth doing before Phase 4 (Attendance) and Phase 5 (Vouchers) if possible, since both would naturally emit their own changelog event types (attendance eligibility determinations, voucher issuance/redemption) rather than inventing separate history mechanisms

## Phase 4 — Attendance tracking for board eligibility

Today attendance is only implicit via logged hours — no record of "did they attend meeting X." Needs real schema.

- New Firestore collection `meetings`: `{ id, fiscalYear, date, label }` — 5 per FY, created by admin
- New Firestore collection `attendance` (or subcollection under `meetings`): `{ meetingId, memberEmail, attended: true, recordedAt }`
- Extend `src/modules/admin/AttendanceSheet.vue` / `src/modules/admin/MeetingView.vue` so checking a name off on the sign-in sheet writes an attendance record tied to a specific meeting, instead of just printing a sheet
- New computed eligibility view: e.g. "attended ≥ 2 of 5 meetings this FY" per member, surfaced in `MeetingView.vue` or a new "Board Eligibility" panel — confirm actual threshold rule before building

## Phase 5 — Voucher system + distribution tracking (first version built 2026-10-12)

**Built**: rules centralized in `src/utils/vouchers.js` (service: credited hrs ≥50 → 1 per 25, floor; blue: cleaning clock hrs, 1 per full 8, floor; Regular/Family/Lifetime earn, Applicants pending until voted in, Associate/Inactive none). `vouchers/{code}` ledger (`src/stores/vouchersStore.js`) with status created → printed → handed_out → used; "Create cards for earned vouchers" (add-only sync), manual issue for instructors/trial workers, Vouchers report page, 10-up cardstock print page with QR codes (`VoucherPrint.vue`), and website redemption via `[gcdoc_voucher]` + `netlify/functions/voucher-redeem.js` (WP Administrators or optional shared `GCDOC_VOUCHER_PIN`). Pre-existing handwritten vouchers stay valid and untracked. Hand-issued sets (`TrialVoucherIssuer.vue`, `InstructorVoucherIssuer.vue`): trial workers get Blue Ribbon vouchers per day by role (presets for Agility/Obedience/Conformation and Barn Hunt, editable); instructors, from the registrar's CSV, get 1 Blue Ribbon voucher per class at 5+ of 7 weeks plus 1 Standard (1x) service hour per week attended (hours even under 5 weeks), counted toward a manually chosen FY (e.g. Session 5 2026 → FY27; log date clamped into that FY). Print layout: two 5-card columns per page, members with 5+ cards get their own column(s). Pending board decision: 150+ hrs → 1 year of free classes instead of class vouchers.

**Website voucher tools (2026-10-18)**: the voucher PIN became a general **admin PIN** (`GCDOC_ADMIN_PIN`, falls back to `GCDOC_VOUCHER_PIN`; same cookie, so unlocked devices stay unlocked) checked by `gcdoc_admin_actor()`. `[gcdoc_voucher]` now also lists the logged-in member's published, unused vouchers with per-card checkboxes to reprint at home — reprinting doesn't change status, since the code is the voucher (`netlify/functions/member-vouchers.js`; also `[gcdoc_my_vouchers]`). New `[gcdoc_voucher_issue]` page lets admins/PIN holders (e.g. the registrar, without the portal) issue trial-worker, instructor and one-off sets, mirroring the portal issuers via `netlify/functions/voucher-issue.js`. Instructors take the registrar's CSV upload, with server-side name matching and a review step; a session name used before only warns, like the portal (a session can arrive as several files, e.g. one per sport), and is re-checked at issue time with an "issue anyway?" confirm. Each upload gets its own setId (`instructors-<session>-<timestamp>`) so its print page shows only that file's cards. After issuing, the set's page (`?gcdoc_set=…`, reopenable) can print, **Publish**, or **Delete this set** while nothing in it is published. Instructor hours from the website go in as `Status: 'pending'` (approval queue), unlike the portal issuer's approved hours; deleting a set leaves its hours for the admin to review.

**"Printed" → "Published" (label only, 2026-10-18)**: stored status stays `printed`, shown as Published in the portal (Vouchers page, Print page) and website. Members' website list shows only published (`printed` / `handed_out`) cards, so a mistaken set stays hidden while it can still be deleted. Portal Vouchers page has "✓ Publish" per member and per hand-issued set (publishing without printing), and tags website-issued sets. Sets carry `set.issuedFrom: 'website'` and `createdBy` = WP display name or "PIN (website)".

**Claiming write-in cards + Vouchers page cleanup (2026-10-22)**: write-in cards (no person) print "Scan to add it to your gcdoc.com account"; `[gcdoc_voucher]` lets a logged-in WP user claim one by code or from its scanned page (`voucher-redeem.js` `claim` action sets `memberEmail`/`memberName`/`claimedAt`, and moves an unpublished card to handed out). The claim prompt is hidden from admins/PIN devices so scanning to mark used isn't confusing. Portal Vouchers page reorganized: calculation-rules box removed; issuing moved into one tabbed modal (`BaseModal.vue`); hand-issued sets are one line each, newest first, collapsed to 5, with a details modal; members table gained member-type / card-status filters, checkboxes with bulk Print / Publish / Mark handed out, and a per-member cards modal. Print page gained member type, last-name range and cards-per-member filters for printing the membership in batches, plus `?members=` (selected rows) and `?fy=`.

**Voucher Admin page, PIN removed (2026-11-07)**: the shared admin PIN (`GCDOC_ADMIN_PIN` / `GCDOC_VOUCHER_PIN`, device cookie) is gone. Website voucher admin is now per person: logged-in WP users with the `gcdoc_manage_vouchers` capability (ticked as "Voucher Admin" on profiles by the gcdoc-core plugin) or Administrators, via `gcdoc_voucher_admin_actor()`. `[gcdoc_voucher_issue]` became `[voucher_admin]`: a "Mark a voucher used" code lookup on top, then the same issuing tabs and set pages; the page joins gcdoc-core's Club Jobs card through the `gcdoc_staff_tool_shortcodes` filter. The public `[gcdoc_voucher]` page keeps Mark Used for Voucher Admins (now with an "are you sure" confirm, since it can't be undone) and shows logged-out visitors a "Voucher Admins: log in to mark this used" link that returns them to the same card. Admin AJAX endpoints are logged-in only (no `nopriv`). Vouchers are recorded with the person's WP display name; older ones may say "PIN (website)".

_Original plan notes:_

`src/stores/logsStore.js` already *computes* voucher counts a member has earned (`vouchersByMember`: 1 per 25 hrs once ≥50 hrs/FY; `blueVouchersByMember`: cleaning clock hours / 8) but nothing tracks whether an earned voucher has actually been **issued/handed out or redeemed**. Needs a real ledger, not just a derived count.

- New Firestore collection `vouchers`: `{ id, memberEmail, fiscalYear, type: "service" | "blue", status: "earned" | "issued" | "redeemed", earnedAt, issuedAt, issuedBy, redeemedAt, redeemedFor }`
- Reconciliation job/admin view that diffs "earned" counts (from `logsStore` getters) against existing voucher-ledger records per member/FY, and generates the missing `vouchers` docs in `status: "earned"` so nothing has to be entered by hand from scratch
- **Distribution UI** (new admin view, e.g. `VoucherManager.vue`): list members with outstanding earned-but-not-issued vouchers, mark as issued (who/when), and mark as redeemed (what it was used for — e.g. trial entry, merchandise)
- Decide the redemption model: vouchers redeemed against trial fees/entries elsewhere in the club's process, so this may just need a "redeemed" flag + note field rather than integration with a payment system
- Optional later: show a member's voucher balance (earned vs. available) on the WP plugin dues/hours shortcode, same pattern as the dues estimate

## Website accounts from the portal (done 2026-12-19)

Replaces typing applicants into WP by hand. "🌐 Create website account" on applicant cards and the Edit Member page → `wp-create-user.js` → plugin route `gcdoc/v1/create-member-user` (shared secret). Plain WP user, role Subscriber (override `GCDOC_NEW_MEMBER_ROLE`; roles with edit_posts/edit_users/manage_options are refused), username `firstlast` (+number if taken). GCDOC welcome email (filter on `wp_new_user_notification_email`, only for portal-created/resent users) with a set-your-password link that lasts 7 days (`GCDOC_WELCOME_LINK_DAYS`; extended per user via `password_reset_expiration`, other reset links keep 24 h; "Lost your password?" after that), Reply-To membership@gcdoc.com. Existing account with that email: untouched; "Resend welcome email" sends a fresh link. Member gets `WpUsername` / `WpAccountAt`, a `wp_account` changelog entry, and Applicant "Account Made" ticked. Optional env `WP_SITE_URL` (default https://gcdoc.com).

## Phase 6 — Group email from the portal (in progress, 2026-12-19)

Decided 2026-12-19: send through **Brevo** (free: 300/day) from a Netlify function with `BREVO_API_KEY`; From "GCDOC" <membership@gcdoc.com>, replies to membership@gcdoc.com (ImprovMX forwards it to the owner). Brevo's DKIM/verification DNS records sit alongside ImprovMX's MX records; only one SPF record, merged.

1. **Merge editor — done.** `/email` (`src/modules/email/EmailComposer.vue`, fields in `src/utils/mailMerge.js`). "✉️ Email these N" on the Members page hands over the filtered list (`emailStore`, in memory). Subject/body with `{Field}` placeholders, per-recipient preview, warnings for blank fields, starter templates (contact-info check, applicant progress) + saved templates in localStorage. Output for now: open one email in the mail app (mailto), copy addresses, download a merge CSV.
2. **Send via Brevo — done.** `netlify/functions/email-send.js`: the portal sends the already-merged messages in chunks of 20 with the admin's Firebase ID token (verified; caller must have the `admin` role). Recipient address comes from the member doc, never the request. Each send writes an `email_sent` changelog entry. Plain text, also sent as simple HTML. Stops if a whole chunk fails (daily limit / unverified domain); pressing Send again only sends to people not yet sent this visit.
3. **No-login update link — done.** `{UpdateLink}` merge field → gcdoc.com/update-info/?t=TOKEN (WP `[gcdoc_update_info]`, on gcdoc.com rather than members.gcdoc.com so the portal stays admin-only). `netlify/functions/contact-update.js`: `tokens` (portal, admin ID token; reuses a member's existing token so reminders carry the same link), `get` / `submit` (WP, shared secret). Tokens in `contactTokens` (functions-only). "All correct" sets `ContactConfirmedAt`; corrections go to `contactUpdates` (one pending per member) and are approved/edited/dismissed on the portal's **Contact Updates** page. Members page filter "Contact info: confirmed / not confirmed this year". Also works without a link for a member logged into gcdoc.com (`get`/`submit` take `email` instead of `token`; nonce-protected), so the page can be linked from the Members Area any time.
   - Needs a Firestore rule (published by hand): `match /contactUpdates/{id} { allow read, write: if isAdmin(); }`
   - Owner creates a gcdoc.com page at /update-info/ containing `[gcdoc_update_info]`.
   - Open security note: the `members` rule's `allow get: if true` (left from member self-registration, now retired) lets anyone read a member's address/phone by email. Should become admin/owner-only - check the kiosk first.

Original notes:

Goal: email groups of members straight from the portal, without going through the owner's personal Gmail or the main site's MailPoet.

Rough idea, to flesh out later:
- Pick recipients with the filters the portal already has (membership type, dues paid/unpaid, applicants, FY hours, selected rows on the members table), then write and send one message to that group.
- Send through a Netlify function (like the voucher/report functions) so the API key stays server-side.
- Relay options:
  - **Mailgun:** a proper sending API, built for this. Likely the better fit.
  - **ImprovMX:** mainly an inbound forwarding service; its SMTP sending is a paid add-on and isn't meant for bulk mail. Maybe useful for the reply-to address instead.
- Keep a log of what was sent, to whom and when (e.g. an `emails` collection, or `email_sent` changelog entries per member).

Open questions:
- Which from-address and sending domain? A subdomain such as `mail.gcdoc.com` keeps this separate from MailPoet's sending reputation. Either way it needs SPF/DKIM DNS records.
- Where should replies go?
- Do we need unsubscribe handling for bulk messages, and how does it stay in step with MailPoet's list?
- Volume limits and cost on the provider's plan.
