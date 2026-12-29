# Security review (G3 security pass)

**First pass: 27 Dec 2026, on main at PR 14.** A short re-check is due in the 1 to 12 Feb 2027
window for code that changes after this date.

## What was checked

| Area                                           | Result                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sign-in: OTP, PIN, password, lockout, sessions | OK. OTPs are 6 random digits, stored as HMACs, with 5 tries, 5 minutes, a 30-second resend gap, and limits of 5 per number and 30 per IP each hour. PINs and passwords use Argon2id; easy PINs are refused; 5 failures lock the login for 15 minutes. Session tokens are 32 random bytes, stored as SHA-256. Web sessions use httpOnly, Secure, SameSite=Strict cookies, which also block cross-site request forgery. Unknown numbers get the same answer and no SMS. |
| Keeping schools apart                          | OK. Every school query runs under row-level security as `attloc_app`, and the coverage test fails if a table with `school_id` has no policy. Cross-school access (`platformDb`) is used only for sign-in, Super Admin, the payment webhook, Attloc billing, school deletion and the invite stop link, and each of those filters by the caller's school or a signed token.                                                                                             |
| Roles inside a school                          | OK. Every route has a role guard. Teachers, parents and staff-leave owners are checked again in the handler (spot-checked: leave decide and cancel, concerns, notices, attachments).                                                                                                                                                                                                                                                                                  |
| Uploads and files                              | OK. Uploads are checked by their first bytes (JPEG, PNG or PDF), limited to 5 MB and encrypted at rest. Only the uploader can attach a file. Files are served only as JPEG, PNG or PDF with nosniff, and the 5-minute links are encrypted and authenticated.                                                                                                                                                                                                          |
| Payments                                       | OK. Order amounts are set on the server. The checkout callback and webhook signatures are checked with constant-time comparison, and each order settles once under a row lock. The test gateway can't run in production.                                                                                                                                                                                                                                              |
| SQL injection                                  | OK. All queries are parameterised through Drizzle. The one `sql.raw` uses fixed column aliases.                                                                                                                                                                                                                                                                                                                                                                       |
| Cross-site scripting                           | OK. React escapes output. The one `dangerouslySetInnerHTML` renders a QR code SVG made on the server.                                                                                                                                                                                                                                                                                                                                                                 |
| Secrets in the repo                            | None found. `.env.example` holds local values only.                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Dependencies (`pnpm audit --prod`)             | 2 moderate findings in `minimatch`, used only by Expo's build tooling and never at runtime. Recheck in February.                                                                                                                                                                                                                                                                                                                                                      |
| Logs                                           | Mobile numbers, PINs, codes, passwords, Aadhaar numbers, cookies and auth headers are redacted.                                                                                                                                                                                                                                                                                                                                                                       |

## Fixed in this pass

1. **The caller's IP could be faked (medium).** The API trusted `X-Forwarded-For` from anyone,
   so a caller could get around the per-IP OTP limit. Now only a proxy on the same machine
   (nginx) is believed (`TRUST_PROXY`, default `loopback`), and nginx replaces the header
   instead of adding to it. A test covers this.
2. **SMS cost from fake sign-ups (medium).** "Register a school" texts numbers that aren't yet
   users. Combined with item 1, this allowed unlimited paid SMS. Now at most 100 sign-up codes
   go out per hour across all numbers. A test covers this.
3. **Spreadsheet formulas in CSV exports (low).** A name typed as `=HYPERLINK(...)` would run
   as a formula when the office opened a fee or staff export in Excel. Such cells are now saved
   as text. The .xlsx data export was already safe, because it writes text cells.
4. **Missing browser security headers (low).** API answers now carry nosniff,
   `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` and, by default,
   `Cache-Control: no-store`. The nginx config adds HSTS and a Content-Security-Policy that
   allows only Razorpay's checkout from outside. The web app was checked through it with no
   policy errors.
5. **Android checkout page (low, hardening).** Values put into the payment page's script are
   escaped, so they can't close the script tag early.

## Added after the pass (27 Dec): WhatsApp codes and the SMS backup

- Sign-in codes now go on WhatsApp (authentication template). The SMS backup uses Firebase
  phone sign-in. The server checks Firebase's ID token itself: Google's signature, our
  project, a phone sign-in, done within the last 10 minutes, and the same number as the open
  challenge. The token stands in for the code, and the challenge's 5-try limit still applies.
- Paid SMS is limited per challenge (2), per number (3 a day), per IP (10 a day) and for the
  whole platform (`SMS_BACKUP_DAILY_LIMIT`, 30). The platform limit is checked under a lock.
  Unknown numbers get the same answers as known ones, so nothing reveals who is registered.
- The Content-Security-Policy now also allows Google's reCAPTCHA and the Firebase sign-in
  hosts, which the web SMS backup needs.

## Added 28 Dec: privacy gaps before the pilot

- Aadhaar and APAAR numbers are switched off (`IDENTITY_NUMBERS=off`, the default). The API
  refuses any request that carries one, wherever it sits in the body, so forms, the Excel
  import and future routes are covered by one check. Aadhaar card papers are hidden from the
  document checklist and their scans are refused. The web hides the fields. The columns stay,
  so the lawyer's answer can switch them back on without a release.
- App invitations on WhatsApp go only to parents with a recorded, not withdrawn WhatsApp
  opt-in, checked when the invitation is made and again when it is sent. Today an opt-in is
  recorded only when the parent signs in, so no invitations go out until there is another way
  to record one (for example the office ticking it from the signed admission form).

## Left as decisions or for later

- **Payment method versus convenience fee.** The fee is worked out from the method the parent
  picks before checkout. A parent could pick UPI (no fee) and then pay by card inside Razorpay,
  so the school or Attloc pays the card charge. This is a small amount; the fix is to limit the
  checkout to the chosen method or to charge the difference afterwards. Worth doing after the
  live Razorpay test.
- **2FA for Super Admin** (FR-ACC-09, a Could). Price changes already need an OTP.
- **Audit log keeps names after an erasure.** This was known and waits for the lawyer's review.
- **Production items in the runbook:** firewall, SSH keys only, TLS to the database, separate
  database logins (the queue can't touch school data), least-privilege IAM users, and backups
  with a restore drill before G4.

## February re-check list

- Run `pnpm audit --prod` again and update what's flagged.
- Review the routes added or changed since 27 Dec (`git diff 842760f..main -- apps/api/src`).
- Check the headers and TLS on the real server (runbook section 7).
- Run the restore drill.
