# Deployment

How the live site is deployed, configured and kept running. For what each part does, see [README.md](README.md); to run it locally, see [DEVELOPMENT.md](DEVELOPMENT.md).

## What A Deployment Does

[firebase-hosting.yml](.github/workflows/firebase-hosting.yml) runs on pushes to `main` (except page-content-only pushes), on the 1st of each month at 18:00 UTC, and by hand. In order it:

1. Deploys the API to Cloud Run (`fcc-website-api`, `europe-west2`).
2. Checks that all three frontends can call the API (CORS preflight).
3. Builds the website against the new API URL.
4. Deploys Hosting, **Firestore rules** and Storage rules.
5. Rebuilds the JustGo jobs and updates the Cloud Scheduler jobs ([scheduled-jobs.sh](scripts/scheduled-jobs.sh)).
6. Updates outage, browser-error, scheduled-job and project budget alerts ([setup-site-monitoring.mjs](scripts/setup-site-monitoring.mjs)).

Deploy [firestore.rules](firestore.rules) whenever the API is deployed; the workflow does both in one run. If you deploy the API by hand, also run `npx firebase-tools deploy --project fccwebsite-23cfc --only firestore:rules`. The rules prevent deletion of `boat-hire`, `blue-sub`, `gold-sub` and products in `settings/tripDiscounts`, but allow admins to stop selling them. At API startup missing core products are recreated at server default prices; inactive products remain inactive. Admins can check and restore missing products in the catalogue. Review prices and details after a restore.

## Secrets And Settings

Never commit secrets. Locally, copy [.env.example](.env.example) to the ignored `.env` and use a test project.

**Secret Manager** (read by Cloud Run; grant its service account access):

| Secret | API variable | Notes |
| --- | --- | --- |
| `github-content-token` | `GITHUB_CONTENT_TOKEN` | Fine-grained token with read/write contents on this repository, for admin page edits |
| `firebase-service-account-json` | `FIREBASE_SERVICE_ACCOUNT_JSON` | Needs domain-wide delegation for Gmail send, Drive and Sheets (see [.env.example](.env.example)) |
| `stripe-test-secret-key` / `stripe-live-secret-key` | `STRIPE_SECRET_KEY` | Website API key (`rk_` restricted preferred) |
| `stripe-test-webhook-secret` / `stripe-live-webhook-secret` | `STRIPE_WEBHOOK_SECRET` | Signing secret of that mode's Dashboard webhook endpoint (below) |
| `stripe-subscription-admin-key` / `stripe-live-subscription-admin-key` | `STRIPE_SUBSCRIPTION_ADMIN_KEY` | Restricted key, same mode: subscription, item, schedule and customer read/write (including deletion), plus invoice, payment-intent and charge read. Refunds also need refund write and refund read. |
| `audit-lookup-secret` | `AUDIT_LOOKUP_SECRET` | `openssl rand -hex 32`. Never rotate it: GDPR erasure uses it to find already-deleted records. |
| `renewal-job-token` | `RENEWAL_JOB_TOKEN` | Created by `scheduled-jobs.sh setup` |
| `justgo-api-secret` | `JUSTGO_API_SECRET` (API and JustGo jobs) | Created as a placeholder by `scheduled-jobs.sh setup`; API service account also needs Secret Manager access |

The deploy maps the `stripe-live-*` secrets when `WEBSITE_ISLIVE` is true and the test ones otherwise. The API accepts only keys of that mode (`sk_`/`rk_test_` or `sk_`/`rk_live_`); a key of the other mode is treated as not set, and the start-up log lists it under "Not ready for live". Webhook events from the other mode are acknowledged and ignored. Local emulators always use test mode.

`STRIPE_REPORT_SECRET_KEY` (optional, server only) gives reports their own key; without it they use `STRIPE_SECRET_KEY`. It is not mapped in the workflow.

**GitHub Actions secrets:** `FIREBASE_SERVICE_ACCOUNT` (the deploy account), the `VITE_FIREBASE_*` web config, `VITE_APPCHECK_SITE_KEY`, and optionally `WEBSITE_ISLIVE`.

**Issue summaries:** [summary.yml](.github/workflows/summary.yml) uses Copilot CLI, not the retired GitHub Models API.
Add the repository Actions secret `COPILOT_PAT`: a fine-grained personal access token from an account with Copilot access,
with the **Copilot Requests** account permission. The normal workflow `GITHUB_TOKEN` posts the comment; the Copilot token
does not need repository write permissions. Missing or expired Copilot authentication fails the workflow rather than
posting an empty summary. To summarize an existing issue, choose **Actions → Summarize new issues → Run workflow** and
enter its number. Each successful run posts a new comment. Old failed runs use the old workflow, so use this manual
trigger instead of rerunning them. New issues are summarized automatically. Copilot usage is charged against the token
owner's allowance; repository code is not checked out or needed for summarization.

**GitHub Actions variables** (Settings → Secrets and variables → Actions → Variables, applied on the next deploy): `PUBLIC_SITE_URL` (canonical address used in emails and Stripe returns; default `https://new.forthcanoeclub.co.uk`), `APP_CHECK_MODE`, `VITE_FIREBASE_AUTH_DOMAIN` and the `JUSTGO_*` settings ([JustGo](#justgo)). Keep these as variables: a secret of the same name for `PUBLIC_SITE_URL`, `APP_CHECK_MODE` or `VITE_FIREBASE_AUTH_DOMAIN` is used only when the variable is unset, and GitHub hides secret values in logs. Monitoring/budget recipients are `API_ALERT_EMAILS` in the workflow file; `STAFF_ALERT_EMAIL` sets Needs attention emails. Both currently use `jack.watt@forthcanoeclub.co.uk`.

## Email-code expiry cleanup

The API rejects expired codes and sessions immediately; Firestore TTL only removes expired storage later (normally within about 24 hours). Numeric `expiresAt` values remain unchanged for compatibility. TTL uses a separate timestamp field, `ttlAt`, in `emailCodes` and `emailSessions`. Code cleanup waits until the hourly sending-limit window ends so background cleanup cannot reset that limit early.

The project owner enabled both policies on 16 November 2026, and the API sets `ttlAt` on every new record. To check them, or to enable them in a new project:

```bash
gcloud firestore fields ttls update ttlAt --collection-group=emailCodes --enable-ttl --project=fccwebsite-23cfc
gcloud firestore fields ttls update ttlAt --collection-group=emailSessions --enable-ttl --project=fccwebsite-23cfc
gcloud firestore fields ttls list --project=fccwebsite-23cfc
```

The list should show `ttlAt` for both `emailCodes` and `emailSessions` with `state: ACTIVE`.

## Backups and restore

Set up on 20 November 2026 for the Firestore `(default)` database (about 1 MB; the cost is negligible):

- **Delete protection** stops the database itself being deleted.
- **Point-in-time recovery** keeps every version for 7 days, to the minute.
- **Daily backups** are kept for 14 days. Firestore chooses the time of day.
- **One-off exports** go to `gs://fccwebsite-23cfc-firestore-exports` (private, London). A lifecycle rule deletes them after 14 days, and soft delete is off so nothing lingers. Take one before any bulk change or migration:
  `gcloud firestore export gs://fccwebsite-23cfc-firestore-exports/before-CHANGE-$(date -u +%Y%m%d) --database='(default)' --project=fccwebsite-23cfc`
- **Storage** (`fccwebsite-23cfc.firebasestorage.app`, page and product images) has no separate backup. Uploads get unique names, so nothing is overwritten, and Google's 7-day soft delete covers deletions: `gcloud storage restore`.

These periods are in the draft Data Retention and Privacy notices. The committee approves them in the approval checklist.

**To restore**, never write over the live database directly:

1. **Copy the restore point into a new database.** For any minute in the last 7 days, clone it:
   `gcloud firestore databases clone --source-database='projects/fccwebsite-23cfc/databases/(default)' --snapshot-time=2026-11-20T16:45:00Z --destination-database=restore-YYYYMMDD --project=fccwebsite-23cfc`
   For anything older, up to 14 days, use `gcloud firestore backups list` and `gcloud firestore databases restore --source-backup=BACKUP --destination-database=restore-YYYYMMDD`. For an export, create the database and run `gcloud firestore import`. Wait until it serves reads; a clone takes about 10 minutes.
2. **Copy back only the collections the problem affected.** Run [restore-documents.mjs](scripts/restore-documents.mjs) as a dry run first, then add `--apply`:
   ```bash
   AUDIT_LOOKUP_SECRET="$(gcloud secrets versions access latest --secret=audit-lookup-secret --project=fccwebsite-23cfc)" \
   GCLOUD_PROJECT=fccwebsite-23cfc node scripts/restore-documents.mjs --gcloud --from restore-YYYYMMDD \
     --snapshot-time 2026-11-20T16:45:00Z --collection orders
   ```
   - Anyone erased since the restore point stays erased. Their member and household records, and anything that names them, are kept out, using the erasure audit entries, which hold only keyed hashes. A record an erasure redacted is never overwritten.
   - Records changed since the restore point are left as they are and listed. Add `--overwrite-changed` only when those changes are the problem being undone.
3. **Reconcile Stripe and JustGo for the time since the restore point.**
   - Compare Stripe payments, refunds and subscription changes made since then with the restored orders and subscriptions.
   - Resend missing webhook events from the Stripe Dashboard, then check **Needs attention**.
   - Check the JustGo links of any restored members.
4. **Delete the restored database**, which holds personal data:
   `gcloud firestore databases update --database=restore-YYYYMMDD --no-delete-protection` (a clone copies delete protection), then `gcloud firestore databases delete --database=restore-YYYYMMDD`.

The first test restore cloned 16:45 UTC on 20 November into a temporary database. A dry run found exactly the 110 records the beta clean-up had just removed, and none were copied back. The clone was then deleted.

## Stripe Dashboard

Do this in each mode (test now, live later); each endpoint has its own signing secret.

- **Webhook endpoint:** `https://fcc-website-api-397447736103.europe-west2.run.app/api/stripe/webhook` with these eight events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `payment_intent.payment_failed`, `customer.subscription.deleted`, `invoice.payment_failed`, `invoice.paid`. Put its signing secret in `stripe-test-webhook-secret`.
- **Retries:** under **Billing → Revenue recovery → Retries**, use Smart Retries (or a fixed schedule), set **If all retries for a payment fail** to **Cancel the subscription**, and include Bacs Direct Debit.
- **Customer emails:** turn off Stripe's own failed-payment and successful-payment emails. The site sends its own for both, so members would otherwise get two.

Subscriptions carry on until cancelled: the website never sets an end date when it creates one. The only end it sets is the year-end stop a payer asks for with the Cancel in their renewal email (`cancel_at` and `metadata.cutoff_at` = 1 March); a subscription ending there is expected, and any unpaid February invoice is voided and raised for staff.

Subscription receipts are sent once per Stripe invoice even though Stripe can deliver an event more than once: website subscriptions record it in `subscriptions/{id}.receiptedInvoices`, and subscriptions set up outside the site (such as the old Bookwhen ones) in `invoiceReceipts/{invoiceId}`. Do not delete these records, or receipts may be sent again.

## One-Off Setup

**Scheduled jobs.** As a project owner, before the first deployment that includes them:

```bash
scripts/scheduled-jobs.sh setup <deploy-account-email>
```

This enables the APIs, creates the `fcc-scheduled-jobs` service account (Firestore access, starts the jobs), creates `renewal-job-token` if missing and grants the API and deploy accounts access. The deploy account also gets Cloud Scheduler admin and permission to act as the jobs account. Then add the real JustGo secret with `gcloud secrets versions add justgo-api-secret --data-file=-` before enabling JustGo.

Cloud Scheduler job `fcc-renewals` posts to `/api/jobs/renewals` at 09:00 London on 1, 15 and 27 February with the `renewal-job-token`. Each renewal email also asks about the subscriptions that address pays for, and payers with nothing to renew get an email about just their subscriptions (the reminder only to anyone who has not answered). The 15 and 27 February runs also move subscriptions to the new club year's prices before the 1 March payments; a subscription that cannot be moved is flagged in **Needs attention**. After deploying this change, run `scripts/scheduled-jobs.sh deploy` once so the schedule gains the 27 February run.
Cloud Scheduler job `fcc-welcome-emails` posts to `/api/jobs/welcome-emails` at 06:00 London daily (after the JustGo sync) with the same token, sending the welcome email to members who joined or renewed through JustGo.

**Outage alerts.** Every deployment sets up the **FCC API health** uptime check and **FCC API outage** email policy. The deploy account first needs:

```bash
gcloud services enable monitoring.googleapis.com --project fccwebsite-23cfc
gcloud projects add-iam-policy-binding fccwebsite-23cfc --member serviceAccount:<deploy-account-email> --role roles/monitoring.editor
```

**App Check.** Register the web app with Firebase App Check's reCAPTCHA Enterprise provider and put the public site key in the `VITE_APPCHECK_SITE_KEY` Actions secret (deployment fails without it). Do not add standalone reCAPTCHA scripts. `APP_CHECK_MODE` defaults to `monitor`, which logs missing or invalid tokens but lets requests through. When Cloud Run's `App Check` logs and Firebase's verified-request metrics look right, enable Firebase enforcement for Auth, Firestore and Storage, then set `APP_CHECK_MODE=enforce` and redeploy to protect the API too. Firebase enforcement alone does not protect Cloud Run. Stripe webhooks and the renewal job have their own authentication and are exempt.

### Monitoring and who acts

All monitoring emails currently go to **jack.watt@forthcanoeclub.co.uk**, the interim website maintainer and budget contact.
The Google login and alert recipient need not match. Transfer budget responsibility to the treasurer by changing the
recipient configuration and rerunning setup; do not delete an email channel still used by another budget.

| Alert | Meaning and action |
| --- | --- |
| FCC API outage | Checks from at least two of Google's six regions got no healthy `/health` response within 30 seconds; `/health` also reads Firestore. The website maintainer checks Cloud Run logs, credentials and the latest revision, and rolls back a bad release if needed. Logs Explorer → `resource.type="uptime_url" "UptimeCheckResult"` shows why each check failed. If only distant regions timed out and Cloud Run logged successful requests, it was a network delay: no action is needed and the alert clears itself, as on 21 November 2026. |
| FCC browser errors | The browser reported a fixed error category/page, including caught API/sign-in network failures. Alerts group by `kind` across pages so a multi-page burst does not open a separate incident for each page. The maintainer filters Cloud Run logs by `jsonPayload.event="fcc-client-error"` and the alert's `kind`, then uses each entry's `page` field to reproduce the problem. Not reported: Google Analytics or reCAPTCHA scripts blocked by privacy tools, other sites' or extensions' errors, bare promise rejections such as reCAPTCHA's `Timeout`, failures while the page is being left or reloaded (reports wait three seconds), network failures while offline or in a background tab, and old-deploy errors fixed by the automatic reload. Notifications are limited to once an hour per open incident. |
| FCC scheduled job failures | Scheduler dispatch, JustGo execution or partial renewal/upload work failed. Check Scheduler and execution/API logs; reconcile uncertain JustGo writes before retrying. |
| FCC scheduled job missed or unhealthy | `/health/jobs` found a missed/failed run or could not inspect jobs. Check **Reports & records → Needs attention**, then Scheduler/Run and monitoring permissions. Paused JustGo schedules are intentionally ignored. |
| FCC website monthly budget | Project-only **GBP 5/month**, including credits: actual spend 50% (GBP 2.50), 90% (GBP 4.50), 100% (GBP 5), plus forecast 100%. The budget contact/treasurer checks Billing cost reports for unexpected usage. **This is an alert, not a spending cap**; forecasts and emails can be delayed. |

The job health endpoint checks the four schedules in [scheduled-jobs.sh](scripts/scheduled-jobs.sh), using London time
and a two-hour completion grace. It inspects Cloud Run's latest execution for the JustGo jobs. Google API calls are retried twice (after 2 and 5 seconds), and a failed Needs attention write is logged rather than failing the check. Checks are cached for
five minutes per API instance, including failed checks. A newly created/reconfigured schedule is checked after its
next due run; an older missed run is not inferred from before that configuration. Renewals are due on 1, 15 and 27 February,
not every day. Update [jobMonitoring.js](src/utils/jobMonitoring.js) if those schedules change.
The missed-run policy stays disabled until the setup script recognises the deployed `/health/jobs` endpoint.

Browser reports contain only an allowlisted category and route ID, never error messages, stack traces, full URLs,
query strings, form contents, names, email addresses, cookies or persistent visitor identifiers. Each page session
sends at most ten reports, with a one-minute duplicate cooldown; the API additionally limits each IP to ten/minute
per instance. The endpoint is deliberately independent of App Check (which can itself fail), accepts no arbitrary
text and uses the existing baseline limiter. Reports go to existing Google Cloud Logging/Monitoring, not a new
analytics provider, and do not depend on Google Analytics consent. Standard Cloud Run request/security logs still
contain technical data such as IP addresses; operational logs follow the configured Cloud Logging retention.
The privacy starting draft explains this; already-published notices are not overwritten by editing that draft.
Include the wording in the committee's notice review. No CSP origin additions are needed: the existing API origin
already accepts website requests.

One-off permissions, as a project owner:

```bash
gcloud services enable monitoring.googleapis.com logging.googleapis.com cloudbilling.googleapis.com billingbudgets.googleapis.com --project fccwebsite-23cfc
# The API runtime account needs read-only Scheduler/Run access.
gcloud projects add-iam-policy-binding fccwebsite-23cfc --member serviceAccount:<api-runtime-account> --role roles/cloudscheduler.viewer --condition=None
gcloud projects add-iam-policy-binding fccwebsite-23cfc --member serviceAccount:<api-runtime-account> --role roles/run.viewer --condition=None
# Give the deploy account only project-scoped budget read/write, not billing-account administration.
gcloud iam roles create fccWebsiteBudget --project fccwebsite-23cfc --title="FCC project budget setup" --permissions=billing.resourcebudgets.read,billing.resourcebudgets.write,resourcemanager.projects.get
gcloud projects add-iam-policy-binding fccwebsite-23cfc --member serviceAccount:<deploy-account-email> --role projects/fccwebsite-23cfc/roles/fccWebsiteBudget --condition=None
```

The deploy account also needs the Monitoring Editor role described above. Setup can be rerun locally using the
authenticated gcloud account (tokens are never printed or saved):

```bash
API_URL=https://fcc-website-api-votmp6k2oq-nw.a.run.app \
GOOGLE_CLOUD_PROJECT=fccwebsite-23cfc API_ALERT_EMAILS=jack.watt@forthcanoeclub.co.uk \
MONTHLY_BUDGET_GBP=5 node scripts/setup-site-monitoring.mjs --gcloud
```

Setup updates only club-named policies/checks and the matching project budget; unrelated budgets, including an existing
account-wide GBP 1 budget, are left alone. Do not trigger a real failure just to test emails: use the Monitoring
notification channel's test feature and synthetic local error/job tests.

**Google sign-in on the club domain.** Authorise `new.forthcanoeclub.co.uk` in Firebase Authentication and `https://new.forthcanoeclub.co.uk/__/auth/handler` in the OAuth client, keeping the existing `firebaseapp.com` redirect. Then set the `VITE_FIREBASE_AUTH_DOMAIN` variable and redeploy. Removing the variable returns to the secret's domain.

**Admins.** A verified Google account on exactly `forthcanoeclub.co.uk` signs in at `/admin` and is approved under **Website admins** by an existing admin. For the first admin, run `node scripts/grant-admin.js name@forthcanoeclub.co.uk` with the service account; revoke with `--revoke --reason "..."`.

## Configuration Notes

- **Origins.** `PUBLIC_SITE_URL` is the canonical site; `PUBLIC_SITE_URLS` adds origins allowed for Stripe returns and receipts; `CORS_ORIGINS` adds other browser origins. The workflow allows every club address (`SITE_ORIGINS`: the bare, `www.` and `new.` domains and both Firebase domains) and checks each with a CORS preflight. In the workflow's Cloud Run `env_vars`, escape commas as `\,`.
- **Hosting cache.** Page HTML (every path without a file extension, plus `404.html`) is served `no-cache` because it names hashed `/assets/` files that the next release deletes; the assets themselves are immutable. In [firebase.json](firebase.json), keep the `no-store` rules for `/order/**` and the payment pages after that rule: when rules set the same header, the later one wins.
- **Proxy and rate limits.** Cloud Run is one trusted proxy hop (`TRUST_PROXY_HOPS`). Every route is rate limited ([rateLimit.js](src/server/rateLimit.js)); the baseline is 300 requests a minute (`BASELINE_RATE_LIMIT`).
- **Request bodies.** The body parsers (JSON and the raw webhook body) use `inflate: false` and reject compressed bodies. This, and not serialising untrusted query strings with commas, is what keeps the open body-parser and qs advisories from applying. Keep both until patched versions exist.
- **Email.** Sent through Google Workspace as `GOOGLE_WORKSPACE_SENDER`, which must be a mailbox or "send as" alias of `GOOGLE_WORKSPACE_DELEGATED_USER`. Payment problems are emailed to `STAFF_ALERT_EMAIL` (default: the club reply-to address). Set the volunteer coordinator in Reports. Failed notifications can be retried from the admin panels.
- **Admin page edits.** Saves go to `live/web-admin-edit`; merging its review PR into `main` publishes at the next deployment. If the editor warns that the branch needs a rebase:

  ```bash
  git fetch && git checkout live/web-admin-edit && git rebase origin/main && git push --force-with-lease
  ```

- **Service trip discounts.** Admins set the amount, qualifying products, checkout name and trip-card wording in **Reports & records → Credits & discounts → Service trip discounts**, saved to `settings/tripDiscounts`. Until first saved, £10 off applies for annual boat hire and a coaching subscription.
- **Credits.** **Reports & records → Credit items** records items paid outside the website (bank transfer, cash, cheque, other) or given free. It calls `POST /api/admin/credits`, which runs the same checks and fulfilment as checkout. Credited orders cannot be refunded through Stripe.

## Live Mode

`WEBSITE_ISLIVE` (Actions secret, default false) turns on versioning of consent and policy wording and keeps all records (only audited deletes and GDPR erasure remove data). Before turning it on:

- publish the `privacy-notice` and `data-retention` notices;
- settle retention and analytics consent and any open security issues;
- create the live Stripe keys, webhook endpoint and signing secret as above.

### Go-live runbook

In this order. Steps 1–4 can be done in advance; nothing changes for visitors until step 5.

1. **Sandbox records.** `node scripts/check-sandbox-records.js` lists sandbox subscriptions and paid orders still current in Firestore (IDs only). Live keys cannot cancel or refund them, so clear them first. On 17 December 2026 there were none.
2. **Live Stripe** (Dashboard, live mode): restricted keys **FCC Website API (live)** and **FCC Subscription Admin (live)** with the permissions in the table above; the webhook endpoint with the eight events in [Stripe Dashboard](#stripe-dashboard); Bacs Direct Debit on; retries, customer emails, statement descriptor and branding as for test; trial-ending reminders off. Store them (each command reads the value without echoing it):

   ```bash
   for name in stripe-live-secret-key stripe-live-subscription-admin-key stripe-live-webhook-secret; do
     read -rsp "$name: " value; echo; printf %s "$value" | NETRC=/dev/null gcloud secrets create "$name" --data-file=- --project fccwebsite-23cfc
     gcloud secrets add-iam-policy-binding "$name" --project fccwebsite-23cfc \
       --member "serviceAccount:$(gcloud run services describe fcc-website-api --region europe-west2 --project fccwebsite-23cfc --format 'value(spec.template.spec.serviceAccountName)')" \
       --role roles/secretmanager.secretAccessor
   done; unset value
   ```

   If a secret already exists, use `gcloud secrets versions add` instead of `create`.
3. **Domain.** Firebase console → Hosting → Add custom domain `forthcanoeclub.co.uk` and update the DNS records it gives (this takes the bare domain from the old site). Add `www.forthcanoeclub.co.uk` and change `new.forthcanoeclub.co.uk` to **Redirect to** `forthcanoeclub.co.uk`. Wait for the certificate to show **Connected**.
4. **Sign-in on the new domain.** Firebase console → Authentication → Settings → Authorised domains: add `forthcanoeclub.co.uk`. Google Cloud → APIs & Services → Credentials → the web OAuth client: add `https://forthcanoeclub.co.uk/__/auth/handler` to the redirect URIs. If App Check uses reCAPTCHA Enterprise, add the domain to its key.
5. **Switch.** Publish the approved notices (`privacy-notice`, `data-retention`, `first-aid-and-safety`, `terms-of-sale`, `participation-disclaimer`). Then in GitHub → Settings → Secrets and variables → Actions set the secret `WEBSITE_ISLIVE` to `true` and the variables `PUBLIC_SITE_URL` to `https://forthcanoeclub.co.uk` and `VITE_FIREBASE_AUTH_DOMAIN` to `forthcanoeclub.co.uk`. Run **Actions → Deploy Firebase Hosting → Run workflow** and wait for it to pass.
6. **Check.**
   - Cloud Run logs for the new revision: no `Not ready for live` lines; `Recorded initial live versions` on the first start.
   - `curl -sI https://new.forthcanoeclub.co.uk/membership` and the `www.` address redirect (301) to `https://forthcanoeclub.co.uk/membership`; `https://forthcanoeclub.co.uk/robots.txt` allows crawling and points at the sitemap.
   - Admin sign-in with Google works on `forthcanoeclub.co.uk`.
   - Stripe live webhook endpoint shows recent deliveries succeeding.
7. **Live test payment** (agreed in #157): buy a membership, an event ticket and a monthly item; check the receipt email, member register, Needs attention and JustGo queue; refund and cancel.
8. **Afterwards.** Regenerate the check-in poster for the new address (`node scripts/export-checkin-poster.js https://forthcanoeclub.co.uk /tmp/check-in-poster.pdf`), point Google Search Console and Ad Grants at `forthcanoeclub.co.uk`, update links to the old site, Bookwhen, Eventbrite and Humanitix pages, and announce to members.

**Rolling back:** set `WEBSITE_ISLIVE` back to `false` and redeploy. The site returns to the sandbox keys; live payments already taken stay in Stripe and Firestore and must be handled there. Policy versions recorded while live are kept.

GDPR erasure cannot be undone; admin deletion keeps a recovery snapshot. Stripe history and mandates, Google Sheets and JustGo need checking by hand after an erasure.

## JustGo

GDPR erasure automatically removes only the FCC club link, never the JustGo account or other clubs. The API uses the documented v2.2 member lookup and `Organisations/DeleteMember`, taking primary/additional status from the current record and confirming removal with another lookup. It requires `JUSTGO_API_ENABLED=true`, `JUSTGO_API_WRITES_ENABLED=true`, the confirmed `JUSTGO_ORGANISATION_ID` and the `justgo-api-secret` binding. Both flags remain default-off; the workflow binds the secret only when both are true. `scripts/scheduled-jobs.sh setup` also grants the Cloud Run API account access to this secret. For the existing production account, that specific secret-access grant was approved and verified on 16 November 2026; no flags were enabled or live accounts unlinked.

Linked records without a confirmed `justgoMemberId`, ambiguous club status, shared duplicate JustGo links, disabled integration or failed/unconfirmed removal block erasure with local member records retained. Reconcile the link and retry; a retry checks current JustGo state and skips already-removed FCC links. Stripe billing may already have stopped if unlinking fails after its initial validation. Wider JustGo/governing-body data erasure remains the person's separate privacy request. The [customer erasure-summary email (#140)](https://github.com/Riotshielder21/ForthCCWebsite/issues/140) is a separate follow-up, not sent by this implementation.

Both jobs stay paused until their flags are set. Run the read-only discovery locally with the secret from Secret Manager:

```bash
export JUSTGO_API_SECRET="$(gcloud secrets versions access latest --secret=justgo-api-secret)" JUSTGO_API_ENABLED=true JUSTGO_ORGANISATION_ID=...
venv/bin/python jobs/justgo/justgo-admin.py discover
venv/bin/python jobs/justgo/justgo-admin.py snapshot
```

From its output set the variables `JUSTGO_ORGANISATION_ID`, `JUSTGO_MEMBERSHIP_DEFINITIONS`, `JUSTGO_CREDENTIAL_DEFINITIONS`, `JUSTGO_ACTIVE_MEMBERSHIP_STATUSES`, `JUSTGO_ACTIVE_MEMBER_STATUSES`, `JUSTGO_CLUB_MEMBER_ROLE` and optionally `JUSTGO_UNSUSPENDED_LEVELS`. Check the snapshot, then set `JUSTGO_API_ENABLED=true` (starts the daily sync) and later `JUSTGO_API_WRITES_ENABLED=true` (starts the hourly upload). Run a job once with `gcloud run jobs execute fcc-justgo-sync --region europe-west2 --wait`; output is in the Cloud Run job logs. Output may contain personal IDs and free text: do not publish it.

Writes from `justgo-admin.py` need both the write flag and `--confirm-write`.

## When The API Is Down

`/health` checks Firestore as well as the process. On an outage email, look at the Cloud Run logs; if a deployment broke it, send traffic to the previous revision. Otherwise check secrets, billing and Google Cloud status. CORS failures do not trip the uptime check.

## Dependency Checks

Use the lockfile and review dependency changes; do not force audit fixes.

```bash
npm ci
npm audit
docker build -t fcc-api . && docker run --rm -v /var/run/docker.sock:/var/run/docker.sock aquasec/trivy image --severity HIGH,CRITICAL fcc-api
```

The runtime image is distroless Node 22 with no shell or npm. Keep the dependency overrides in [package.json](package.json) until the parent packages ship safe versions.
