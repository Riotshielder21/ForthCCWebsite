# Forth Canoe Club Website

How the club website works: what each part does and where its code lives. To run it locally, see [DEVELOPMENT.md](DEVELOPMENT.md); to deploy and configure it, see [DEPLOYMENT.md](DEPLOYMENT.md).

## The Parts

| Part | Runs on | Does |
| --- | --- | --- |
| Website | Firebase Hosting | React/Vite single-page app: public pages, shop, checkout, My details, club-night check-in and admin. A service worker ([service-worker.js](src/service-worker.js)) keeps a copy for offline reading. |
| API | Cloud Run (`europe-west2`) | Express ([server.js](server.js), [src/server/](src/server/)). Answers only `/api/...` and `/health`: payments, webhooks, emails, reports and every private read or write. |
| Database | Firestore | All records. Browsers can read only `products` and `notices`, and only club admins can write `products` ([firestore.rules](firestore.rules)). Everything else goes through the API. |
| Files | Firebase Storage | Uploaded images ([storage.rules](storage.rules)). |
| Scheduled jobs | Cloud Scheduler + Cloud Run jobs | `fcc-renewals` (renewal emails on 1 and 15 February, and subscription prices for the new club year on 15 and 27 February), `fcc-welcome-emails` (daily welcome emails and membership-renewal grace notices), `fcc-justgo-sync` (daily) and `fcc-justgo-upload` (hourly). See [scheduled-jobs.sh](scripts/scheduled-jobs.sh). The API also runs two hourly tasks itself: event attendee lists and policy wording versions. |
| Payments | Stripe | Checkout (card and Bacs Direct Debit), monthly and yearly subscriptions, refunds. Results arrive through the Stripe webhook. Test keys are used until `WEBSITE_ISLIVE` is true, then only live keys. |
| Email, forms | Google Workspace | Sends all emails; admin-created forms save to Google Sheets in a club-year folder on the Shared Drive. |
| Page content | GitHub | Admin page edits become a review pull request into `main`. |
| Membership register | JustGo (Paddle Scotland) | National governing body records. See [JustGo](#justgo). |

Deployment is [.github/workflows/firebase-hosting.yml](.github/workflows/firebase-hosting.yml): pushes to `main`, a monthly run and manual runs deploy the API, website, Firebase rules and scheduled jobs. Pushes that change only page content do not deploy by themselves. Pull requests run unit and emulator tests ([checks.yml](.github/workflows/checks.yml)) and CodeQL.

## What Does What

**Pages and editing.** Default copy is in [src/constants/](src/constants/) and published page content in [public/content/pages/](public/content/pages/). Signed-in admins edit pages in place; saves go to the `live/web-admin-edit` branch, and a review PR merges them into `main` ([contentDrafts.js](src/server/contentDrafts.js)). They go live at the next deployment (run the workflow by hand if nothing else is due). The catalogue, images, notices and volunteering page save straight to Firebase without review.

Edit campaign buttons on Home, About and Access Project in place for their labels and in tile settings for their links. The Home donation button is in **Our Mission**, next to the Charity Register link. Home and Beginners send public Open Night bookings to Humanitix and direct other event bookings to the club's **Membership & Events** page. If you change the Open Night booking destination, update both pages. Use a dates label for the Humanitix listing; use a booking label when linking to a specific event. On Disciplines, use the tile's custom button settings to replace its default timetable or WhatsApp enquiry link.

**Access Project donations.** The Home donation button opens `/access-project-donate`, a public landing page kept out of site menus, with its own canonical URL and sitemap entry for direct ad visits. Donors choose an amount on the page (£2–£100,000). For the club's JustGiving campaign, the page builds a JustGiving Simple Donation Integration link (campaign GUID in `src/utils/donationCheckout.js`) that pre-fills the amount and returns to `/access-project-thank-you?jgDonationId=…`. On desktop the checkout opens in a JustGiving window over the page, the same pattern as JustGiving's own Giving Checkout widget; when the donor finishes, the thank-you page in that window tells the donation page and closes. Phones and blocked popups take the checkout in the same tab. JustGiving's checkout cannot be put inside the page: it sends `X-Frame-Options: SAMEORIGIN`, and proxying it through this site would put card data on club servers. JustGiving collects payment details and Gift Aid declarations, not this website. If the Access Project donation URL is changed to anything else, that URL opens unchanged with no pre-filled amount or return. The thank-you route is noindex and anyone can open it, so a visit is not proof of payment; check donations in JustGiving. Google Ad Grants eligibility and any conversion measurement (for example a page-view goal on the thank-you route) must be set up and checked separately.

**Admins.** A verified Google account on `forthcanoeclub.co.uk`, approved by an existing admin, which sets the Firebase `admin` claim ([adminAccess.js](src/server/adminAccess.js)). Removing an admin signs them out everywhere.

**Shop and checkout.** Products are managed individually in the Firestore catalogue ([catalogue.js](src/utils/catalogue.js)). Categories: membership, services, subscriptions, vouchers, events and merchandise, with stock, event capacity and discount codes. Checkout collects each person, matches returning members by email, name and date of birth, then sends the payer to Stripe. The webhook records the order, households and memberships ([orderPeople.js](src/server/orderPeople.js), [membershipTerms.js](src/server/membershipTerms.js)). **Subscriptions carry on until cancelled** ([pricing.js](src/utils/pricing.js), [clubYear.js](src/utils/clubYear.js)). Paid monthly, checkout takes the rest of this month (in 20% steps) and the 1st of each month follows. Paid yearly, checkout takes the rest of this club year, reduced by 20% each time another fifth of the year has gone (products can turn this off and charge the full year), and the full year is taken every 1 March. Bought for next club year, nothing is taken until 1 March. After payment the items are added to a Stripe subscription that the payer already has with the same details and the same next payment date, or a new one. If the payer comes back from Stripe without paying, the basket and typed details are kept in that browser tab; starting again expires the earlier Stripe session, so nobody is charged twice.

Stripe Checkout asks for the payer's name when their Stripe customer record has none, including when only saving a payment method for later. Stripe saves the name when Checkout completes. An existing name is left alone, and past payments are not backfilled.

**Website membership auto-renewal.** Membership checkout defaults to annual auto-renewal and clearly offers an option to decline. The initial membership term is paid at checkout; the saved payment method is charged on 1 March after the last club year already bought. Buying both available club years therefore starts auto-renewal after the second paid year, not a year early. Membership billing is kept on a separate Stripe subscription from services, and appears in the normal subscription continuation and cancellation emails. A failed March debit keeps access through 31 March. If it is still unpaid on 1 April, the daily welcome-email job cancels the membership subscription, voids its open invoice, and emails that access has ended. A payment collected after the grace period is refunded. This website flow does not configure or collect membership fees through JustGo; the JustGo payment plan must remain disabled separately.

Staff credits for membership paid outside the website or given free are one-off: they do not set up auto-renewal or record a renewal choice on behalf of the member.

Purchase emails include a PDF receipt and, for scheduled bookings, a calendar file containing every booked course session in Europe/London time. Uploaded event images from the club's Firebase product folder are attached inline; external image URLs remain hosted and historical orders with no image stay text-only. Email attachments are bounded and do not fetch arbitrary external URLs. The secure order page also offers a PDF download with the same token and expiry checks as the on-screen receipt; it never adds medical or contact details to shareable receipts. Monthly payment emails also attach their PDF receipt.

**Shop bundles.** Choose **BUNDLES** in the catalogue editor, select two or more active shop items, set the billing interval, and enter a fixed discount in pounds. The discount applies once per bundle, up to the amount due at checkout, not to renewals. Customers add the whole bundle at once, choosing sizes where needed. Checkout lists it together, but each item still gets its normal fulfilment, stock and refund handling. Bundle subscriptions use the configured interval regardless of the basket's setting. Monthly bundles must include a monthly subscription and cannot include annual-only subscriptions or memberships. One-off items keep their normal terms. To credit a purchase made outside the shop, credit the individual items.

Disable **Recurring payments** on a bundle for a single payment: annual access ends with the selected club year, monthly access ends on the next calendar month's first day. This also prevents bundled membership renewal; other basket items retain their own billing.

Enable **Allow buying as a gift** to offer a gift purchase. Gifts charge the full term at current catalogue prices less the bundle discount, without starting subscriptions or granting access to the buyer. After confirmed payment, the receipt supplies a single-use gift code and redemption link valid for 12 calendar months. The recipient enters the code in **Discount or bundle code** in the basket, chooses an available club year and sizes, and completes normal identity, membership, consent and stock checks. Redemption covers the original bundle contents with no further payment for them or recurring payments; other basket items are charged normally. Stock is not reserved until redemption. Dated events and vouchers cannot be gift bundle components.

Gift codes are held without a timed expiry once checkout is recorded, preventing uncertain or delayed payments from spending the same gift twice. Failed or abandoned gift redemption needs staff review: verify the recorded order and Stripe session cannot be paid before clearing that code's `reservedByOrder` in `discountCodes`. Never clear it merely to retry. Refund-and-revoke is blocked for a gift already redeemed or in checkout; refund-only retains the gift.

**Service trip discounts.** Single-day trips are cheaper for each attendee who holds, or is buying, a qualifying service or subscription this club year. Admins set the rules in **Reports & records → Credits & discounts → Service trip discounts**; the basket and checkout both price through the API, so the total shown is what Stripe charges ([tripDiscount.js](src/utils/tripDiscount.js)). Admins can stop selling products and put them back on sale in the catalogue; inactive products remain visible to staff and existing purchases, subscriptions and qualifying discounts continue. Qualifying and core product records cannot be deleted. Missing Boat hire, Blue and Gold records are recreated at API startup using server defaults, or can be restored from the catalogue.

**Discount codes and forms.** Discount codes and voucher spending rules are managed under **Reports & records → Credits & discounts → Discount codes**. The existing form creator is under **Reports & records → Forms**; it creates a response spreadsheet in the current club-year folder on the Shared Drive. These forms currently appear on the Contact page; configurable placement and richer form editing are future work.

**Subscription receipts.** Each paid monthly or yearly subscription payment emails the payer a club receipt listing the items paid under the person each is for, once per Stripe invoice. Subscriptions set up outside this site on the same Stripe account are receipted too.

In the product editor, **Annualise over a 9-month season instead of 12 months** is checked by default. It sets the yearly price without changing the billing dates or monthly payments. The separate 20% annual discount still applies where enabled: £25 per month × 9 × 80% = £180 per year.

**Bookwhen subscription replacement.** The [replacement runbook](DEPLOYMENT.md#website-replacement-subscriptions-sandbox) covers test mode and the controlled, one-at-a-time live pilot. Monthly subscriptions are replaced by monthly ones and yearly by yearly. The link's own subscription needs no club membership, as it carries on an existing subscription. The unused part of the old subscription's last payment is credited at checkout, and the old subscription is stopped only after the replacement is verified. Live replacement remains disabled unless explicitly enabled in deployment settings.

**Failed payments.** Stripe retries. The site emails the member on each failure, and on the last one sends compact first-party links to restart the monthly payments or confirm they are stopping. A failed one-off bank payment gets compact retry and cancel links too; older long links still work. Restarting buys the stopped items again from now, monthly or yearly as before, and does not wait for the renewal window. Each case appears under **Needs attention** for staff ([attention.js](src/server/attention.js)).

**Renewals.** From 1 January staff can send renewal emails; the scheduled job sends them on 1 and 15 February. Each links to a basket prefilled with next year's membership and this year's services ([renewals.js](src/server/renewals.js)). Subscriptions are not in it: they carry on. The email first lists everything for the new club year: the basket, each volunteer who could sign up again with the same hours, and each subscription the address pays for, at its price from 1 March ([subscriptionContinuation.js](src/server/subscriptionContinuation.js)). Then comes **Confirm all**, which confirms the volunteering and subscriptions and opens the basket, then a row of smaller green **Confirm** buttons for each part on its own, and a red **Cancel** at the bottom that stops a subscription at the end of February (the 1 February debit is the last; no 1 March yearly payment). Confirm all never undoes a Cancel; only that subscription's own Confirm does. Payers with nothing to renew get an email about just their subscriptions. Each button opens a page (`/subscription`, or the volunteering page) where one more press saves the answer, so email link scanners change nothing. No answer means a subscription carries on, and the answer can change until 1 March. Staff see confirmed, unconfirmed (carrying on) and cancelled counts under Renewal emails and on each subscription.

Basket, volunteer and Confirm all links expire at the start of 22 March, including links issued before this change. Individual subscription answers still close on 1 March.

**Next club year's prices.** Membership, services and subscriptions can have a price for next club year, set in the product editor ("Price for club year …"; stored as `nextYearPrice` and `nextYearPriceFrom`, see `yearPrices` in [catalogue.js](src/utils/catalogue.js)). It is quoted and charged for anything bought for next year, quoted in renewal emails, and used for subscription payments from 1 March; on 1 March it becomes the price. Until then this year's price still applies to this year, so a January purchase for this year costs this year's price. Leave it blank to keep the same price. Set it before the renewal emails go out, as the emails quote it.

**Subscription prices each club year.** On 1 March every subscription moves to the new club year's price. The volunteer price applies only to holders signed up to volunteer that year, so a volunteer who has not signed up again is shown both prices. A discount code covers only the club year it was used in, so checkout quotes any payment in a later club year at next year's shop price (for example "£15.00 a month from 1 Nov and £32.00 a month from 1 Mar"). The renewal job sets the new prices on 15 and 27 February, after February's monthly payment; a volunteer who signs up again later has the volunteer price applied straight away.

**My details.** Members sign in with an emailed code ([emailCodes.js](src/server/emailCodes.js)), then update their household's contact details, give or withdraw photo consent, view receipts and their subscriptions, and ask to stop subscription payments ([myDetails.js](src/server/myDetails.js)).

**Club night.** Scheduled check-in sessions. Non-members give their details once and are kept as contacts; volunteers sign in with an email code to see that day's check-ins ([clubNight.js](src/server/clubNight.js)).

**Weekly timetable.** Admins list the club's regular sessions (day, time, season, location) under **Reports & records → Sessions & timetable**; the Disciplines page shows them to everyone from `GET /api/timetable` ([timetable.js](src/server/timetable.js)). It is separate from check-in sessions.

Each session offers a one-off next-event download or a live Google/Apple calendar subscription. Subscriptions require a publicly reachable URL (Google cannot fetch `localhost`); refresh timing is controlled by the calendar app. Season and time edits update the same event ID. Deleted sessions are retained privately as cancellation records, and deleted/disabled sessions continue serving a feed with `STATUS:CANCELLED` instead of returning 404. This cancels the events on refresh, not the subscription itself; users remove unused subscriptions in their calendar app. One-off downloads do not receive updates.

**Events.** Each event has a schedule, capacity and leader. When bookings close, the leader is emailed the attendee list once, with emergency contacts, medical details and photo-consent status ([eventRosters.js](src/server/eventRosters.js)). An event leaves the shop when it sells out or is over; without a close date, a course can be booked until its last day ([eventRoster.js](src/utils/eventRoster.js)).

**Volunteering.** The volunteering page, volunteer levels and yearly benefits, with every save versioned and restorable ([volunteers.js](src/server/volunteers.js)). Boathouse access codes are private and only changed through admin routes ([boathouse.js](src/server/boathouse.js)).

**Notices and consents.** The Notices page holds the privacy notice, data retention and other notices; publishing changed wording makes a new numbered version, downloadable as a PDF ([notices.js](src/server/notices.js)). Checkout and club-night check-in ask for the participation disclaimer (required) and photo/video consent (optional), answered by a parent or guardian for under-18s ([consents.js](src/utils/consents.js)). Admins edit both statements (tick-box label and full text) on the Notices page ([consentWording.js](src/server/consentWording.js)); once live, each publish records a new policy version and everyone ticks again. Earlier answers are ticked in advance only if the wording has not changed.

**Reports and records.** Reports, member and order records, refunds and revocations per purchased item ([itemActions.js](src/server/itemActions.js)), credits for items paid outside the website or given free ([credits.js](src/utils/credits.js)), PVG and safeguarding dates ([memberChecks.js](src/server/memberChecks.js)), key access and GDPR erasure ([gdpr.js](src/server/gdpr.js)). Select up to 100 loaded member or purchase records for deletion; a reason and confirmation to stop their recorded recurring payments are required. The server stops only the selected records' items and reports any failures individually. Shared items, missing subscription records and unfinished subscription setups must be reconciled first. No refunds are issued: handle them before deletion or erasure. Record deletion retains an audit snapshot and is not GDPR erasure. Erasure keeps anonymised financial history, blocks normal emails before cancelling Stripe payments, and sends a dedicated erasure confirmation instead. Erased payment records never send normal emails again, and a hashed address block stops any other normal email to erased addresses for 30 days (so late Stripe webhooks cannot email them, but they can rejoin later); a shared address still used by remaining members is not blocked.

What each item action changes (none deletes the order):

| Action | Money back | Access | Subscription billing |
| --- | --- | --- | --- |
| Revoke access | No | Removed now | Stopped now |
| Refund one payment / Refund only | Yes, the chosen amount | Kept | Carries on |
| Refund and cancel / Refund and revoke | Yes | Removed now | Stopped now |
| Cancel item, member's items or subscription (Subscription payments) | No | Those items run to their paid-up date; membership and other items are unaffected | Stopped now |
| Stop billing immediately (Subscriptions tab) | No | Ended once Stripe confirms | Whole subscription cancelled |

A refund is made first, then billing stopped, then access removed. If a step fails, **Resume unfinished action** finishes the same request without refunding twice. Credited orders cannot be refunded through Stripe: refund the customer directly.

**Images.** The admin's browser resizes each upload into WebP copies of several widths, a plain JPEG/PNG copy and a tiny blurred preview; the original is never uploaded ([imageProcessing.js](src/utils/imageProcessing.js)). [ResponsiveImage.jsx](src/components/ResponsiveImage.jsx) shows the preview, then downloads the smallest copy that is sharp for the box on that screen. Costs are in [hosting-cost-plan.md](docs/hosting-cost-plan.md).

Admins can move any published notice tab, including Participation Disclaimer and Photo/Video Consent, using **Move tab earlier/later**. Tab order is saved independently of wording; moving a tab does not create a version or require fresh consent.

**Live mode.** `WEBSITE_ISLIVE=true` turns on versioning of consent and policy wording and record retention. It is off until the policies are published and live Stripe keys are supported.

**Security.** Firebase App Check on the website and API ([appCheck.js](src/server/appCheck.js)), rate limits on every route ([rateLimit.js](src/server/rateLimit.js)), and audit logs for admin actions.

## JustGo

Paddle Scotland is the data controller for the JustGo membership register. The Python jobs in [jobs/justgo/](jobs/justgo/) use the published [v2.2 API](docs/justgo/justgo-api-v2.2.json):

- **Sync** (daily, read only) reads members, memberships, suspensions and credentials into the website's register. If it has not succeeded for 8 days, the register warns staff that membership checks are unreliable.
- **Upload** (hourly) links memberships paid on the website to the club in JustGo. Anything uncertain (more than one possible match, suspended accounts, families, guardians, writes with an unclear result) is left for staff, never retried automatically. Nothing deletes or suspends a JustGo account.
- **Both are off** until `JUSTGO_API_ENABLED` (sync) and `JUSTGO_API_WRITES_ENABLED` (upload) are set. Paddle Scotland's permission for clubs to search the national register and link members is still being confirmed.

**GDPR erasure** uses the same enabled integration to unlink only FCC, confirming the current primary/additional club status and successful removal before deleting local records. Unconfirmed removal blocks completion and keeps records for a safe retry. The JustGo account and other clubs remain; wider erasure needs a separate privacy request. See [deployment requirements](DEPLOYMENT.md#justgo). The [customer confirmation email (#140)](https://github.com/Riotshielder21/ForthCCWebsite/issues/140) is tracked separately and is not sent yet.

## Project Layout

| Location | Contents |
| --- | --- |
| [src/pages/](src/pages/), [src/components/](src/components/) | Pages, admin panels, forms and the in-page editor |
| [src/utils/](src/utils/) | Shared logic (catalogue, pricing, checkout, consents, reports) and its unit tests |
| [src/server/](src/server/), [server.js](server.js) | API routes and server logic, with unit tests |
| [src/constants/](src/constants/), [public/](public/), [src/assets/](src/assets/) | Default copy, product categories, page content and bundled images |
| [scripts/](scripts/) | Local startup, emulator seed data and tests, admin and deploy helpers |
| [jobs/justgo/](jobs/justgo/) | JustGo jobs, operator commands and their tests |
| [docs/](docs/) | JustGo API contract and hosting cost plan |
