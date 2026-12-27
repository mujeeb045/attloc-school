# Production runbook (WBS 1.5.1)

This runbook sets up production on AWS Lightsail in Mumbai, the option chosen on 27 Nov 2026
(architecture doc, section on hosting). It uses one 2 GB Lightsail server running nginx, the
API and the worker, a Lightsail managed PostgreSQL 16 database, and S3 for files and backup
copies. The scripts are in `deploy/`. None of them create or change anything in AWS. The
console steps below are done by hand, by the account owner.

The web app and the API share one address. This runbook uses **app.attloc.com**; to use
another, pass `DOMAIN=...` to `setup-server.sh`. The marketing site stays on attloc.com.

## 1. In the AWS console (Mujeeb, about 1 hour)

Turn on MFA for the root user first. Use region **ap-south-1 (Mumbai)** for everything.

1. **Database.** Lightsail > Databases > Create: PostgreSQL 16, Standard plan, master user
   `attloc_master`. Turn on _public mode off_ (only reachable from Lightsail). Automatic daily
   snapshots are on by default: keep them. Note the endpoint (DB_HOST).
2. **Server.** Lightsail > Instances > Create: Ubuntu 24.04 LTS, 2 GB plan. Attach a static IP.
   Networking: allow only SSH (22), HTTP (80) and HTTPS (443). Restrict SSH to your own IP if
   your connection has a fixed one.
3. **DNS.** Add an A record `app.attloc.com` pointing at the static IP.
4. **S3 buckets.** Create two buckets: one for files and one for backups (for example,
   `attloc-files-prod` and `attloc-backups-prod`). For each one:
   - Block all public access.
   - Turn on default encryption (SSE-S3 or SSE-KMS) and versioning.
   - On the backup bucket only, add a lifecycle rule that deletes objects after 35 days.
5. **IAM users** (programmatic access only, no console password):
   - `attloc-app`: may get, put and delete objects in the files bucket, and send email through
     SES. The policy is below.
   - `attloc-backup`: may only put objects under `db/` in the backup bucket.
6. **Budget alert.** Billing > Budgets: a monthly cost budget of ₹3,500 that emails
   admin@attloc.com at 80%.

`attloc-app` policy (replace the bucket name):

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"],
      "Resource": "arn:aws:s3:::attloc-files-prod/*"
    },
    { "Effect": "Allow", "Action": ["ses:SendEmail"], "Resource": "*" }
  ]
}
```

## 2. On the server (Claude can guide, about 1 hour)

```bash
ssh ubuntu@app.attloc.com
sudo git clone https://github.com/mujeeb045/attloc-school.git /tmp/attloc
sudo bash /tmp/attloc/deploy/setup-server.sh
```

The script installs Node 22, nginx, certbot and the firewall. It turns off SSH passwords and
root login, gets the HTTPS certificate, installs the services and turns on automatic security
updates. It is safe to run again.

### Database logins

Create the database and the logins. The app never uses the master user.

```bash
MASTER="postgres://attloc_master:<master password>@<DB_HOST>:5432"
psql "$MASTER/postgres" -c 'create database attloc'
psql "$MASTER/attloc" -v owner_pw=<new> -f /tmp/attloc/deploy/db-users.sql
```

### Settings files

Copy each file from `deploy/env/*.example` to `/etc/attloc/` without `.example`, and fill it
in. Each file has its owner and permissions at the top. Real values are never committed and
never pasted into chat.

| File          | Holds                                                                                                                                                                                              |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `api.env`     | Database logins, AUTH_SECRET and DATA_KEY (two different values from `openssl rand -base64 48`), S3, WhatsApp (also sends sign-in codes), Razorpay and seller details. MSG91 stays empty until DLT |
| `worker.env`  | Queue and platform logins, S3, messaging, Firebase key path                                                                                                                                        |
| `migrate.env` | Schema owner login (used only while deploying)                                                                                                                                                     |
| `web.env`     | Public Firebase settings for the web app's SMS backup (read while building)                                                                                                                        |
| `backup.env`  | Read-only backup login and backup bucket                                                                                                                                                           |

Put the Firebase service-account key at `/etc/attloc/firebase-service-account.json`, owned by
root, group attloc, mode 0640.

Keep a copy of AUTH_SECRET and DATA_KEY in a password manager. **Losing DATA_KEY makes the
encrypted fields and every uploaded file unreadable.**

### First deploy

```bash
sudo MIGRATE_ONLY=1 bash /tmp/attloc/deploy/deploy.sh main     # creates tables and roles
psql "$MASTER/attloc" -v api_pw=<new> -v platform_pw=<new> -v queue_pw=<new> \
     -v backup_pw=<new> -f /tmp/attloc/deploy/db-users-2.sql
sudo bash /srv/attloc/app/deploy/deploy.sh main
```

Then create the first Super Admin. There is no screen for this, by design.

```sql
insert into platform_admin (user_id, role)
  select id, 'owner' from user_account where mobile = '<your mobile>';
```

Sign in on the website first so that your login exists.

## 3. Later deploys

```bash
sudo bash /srv/attloc/app/deploy/deploy.sh main   # or a tag such as v1.0.0
```

The script builds, migrates, copies the web app and restarts. It fails loudly if the API does
not answer `/ready` within 20 seconds. Logs: `journalctl -u attloc-api -n 200` and
`journalctl -u attloc-worker -n 200`.

To roll back, deploy the previous tag. Migrations only add things, so older code still runs.

## 4. WhatsApp sign-in codes

Sign-in and confirmation codes go out on WhatsApp (decided 27 Dec 2026; DLT and SMS put off).
Before launch, in WhatsApp Manager for the Attloc number:

1. Create the template **attloc_otp**, category _Authentication_, language English, with a
   _Copy code_ button, the security line on, and "expires in 5 minutes". Meta fixes the
   wording, so it is usually approved within minutes.
2. Put the number's ID and a System User token in `api.env` and `worker.env`.
3. Sign in on the website with a new number and check the code arrives.

### SMS backup (Firebase)

If the WhatsApp code doesn't come within 30 seconds, people can ask for an SMS instead. Firebase
sends it (about ₹6 each, and the first 10 a day are free). The API allows at most
`SMS_BACKUP_DAILY_LIMIT` a day (30 to start) across the whole platform. When the limit turns
someone away, it emails `ALERT_EMAIL` once that day. To raise the limit, change the number in
`api.env` and run `systemctl restart attloc-api`; no new release is needed. The Super Admin
overview shows today's count.

These steps are for Mujeeb in the Firebase console (project attloc-e323b), when the live
server is set up:

1. Upgrade to the **Blaze** (pay-as-you-go) plan and add the card. In Google Cloud Billing, set
   a budget alert of ₹500 a month.
2. Authentication > Sign-in method: turn on **Phone**.
3. Authentication > Settings > SMS region policy: allow **India only**.
4. Authentication > Settings > Authorized domains: add **app.attloc.com**.
5. Project settings > Your apps: add a **Web app**. Put its apiKey and appId in
   `/etc/attloc/web.env` (`deploy/env/web.env.example`), then deploy.
6. Android app (com.attloc.app): add the **SHA-256 fingerprint** of the app signing key, from
   Play Console > App integrity, and the EAS upload key. Phone sign-in on Android needs it.
7. Backstop on Google's side: in Google Cloud console > Identity Toolkit API > Quotas, if a
   daily limit on SMS verification is offered, set it a little above the API's limit (for
   example, 40). Then a mistake in our code still can't run up the bill.

Meta limits a new business to 250 different people a day for messages it starts, sign-in
codes included. Ask for the higher limit (2,000 a day) in WhatsApp Manager before schools go
live, and watch the number's quality rating there.

## 5. Payment gateway

In the Razorpay dashboard, add the webhook
`https://app.attloc.com/api/v1/public/gateway/webhook` for the `payment.captured` and
`order.paid` events. Put its secret in `RAZORPAY_WEBHOOK_SECRET` and restart the API.

At launch Razorpay takes only Attloc's own plan invoices. Parents pay school fees by UPI
straight to the school (`FEES_BY_GATEWAY=off`):

1. The school's Admin opens Settings > Plan > Online payments and saves the school's UPI ID
   (for example from the bank's or PhonePe Business app) and the name parents should see.
   UPI needs the Pro plan.
2. Parents see a QR code and an "Open my UPI app" button with the amount filled in. After
   paying they type the 12-digit UPI reference number or add a screenshot.
3. The office opens Fees > UPI payments to check, finds the amount in the school's bank
   statement or UPI app, and presses Confirm. Only then is the receipt made and the dues
   cleared. A screenshot alone is never proof; a reference number already used is refused.

## 6. Backups and the restore drill (before G4)

- The managed database takes automatic daily snapshots, kept for 7 days.
- `attloc-backup.timer` makes an extra copy at 02:00 IST every night with `pg_dump`. The copy
  goes encrypted to the backup bucket and is kept for 35 days.
- **Restore drill.** Create a new Lightsail database from last night's snapshot, or restore
  the latest dump into a scratch database with
  `pg_restore --no-owner -d <scratch url> attloc-<date>.dump`. Point a test API at it and sign
  in. Note how long it took.

## 7. Checks after go-live

- The site serves https only, and http redirects to https:
  `curl -I http://app.attloc.com`.
- The security headers are present: `curl -I https://app.attloc.com`. You should see
  Content-Security-Policy and Strict-Transport-Security.
- The API is not reachable from outside: `curl http://<static ip>:3000` times out.
- `systemctl list-timers attloc-backup.timer` shows the next run.
- Upload a photo, check that the object in S3 is not readable, then open the photo in the app.
