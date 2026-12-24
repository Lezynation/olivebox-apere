# Olive Box × Apere — Go-Live Checklist

## Stage 0 — Internal build verification

- [ ] `npm run check` passes.
- [ ] `npm test` and `npm run test:e2e` pass.
- [ ] Render Blueprint parses and resource settings are reviewed.
- [ ] `npm install` completes in the actual Render build environment.
- [ ] Health check `/api/health` reports database connected.
- [ ] Initial administrator can sign in at `/ops`.
- [ ] Customer must authenticate at `/` before `/shop` or customer APIs are available.
- [ ] Staff must authenticate at `/ops` before `/ops/dashboard` or staff APIs are available.
- [ ] Customer and staff access are tested in separate browser profiles.

## Stage 1 — Safe staging environment

- [ ] Use a separate staging Render service/database, not the live business database.
- [ ] Do not use the 30-day Render free database for real customer or production data.
- [ ] Configure `SESSION_SECRET` with a randomly generated value (at least 32 characters).
- [ ] Set `BOOTSTRAP_ADMIN_EMAIL` to a controlled business email.
- [ ] Set `BOOTSTRAP_ADMIN_PASSWORD` to a unique strong password (at least 12 characters); do not commit it.
- [ ] Set `APP_BASE_URL` to the actual HTTPS Render service URL.
- [ ] Configure a transactional email provider; test reset and verification emails.
- [ ] Keep `EMAIL_VERIFICATION_REQUIRED=false` only while email is not fully configured; enable it before a public customer rollout.
- [ ] Configure Cloudinary credentials; test upload, replacement and exact image display on another device.
- [ ] Configure Paystack test keys and callback URL; set webhook endpoint and verify signatures.
- [ ] Test successful payment, failure, wrong amount/currency, late payment, duplicate event and refund.
- [ ] Check logs for stack traces, secrets or personal data leakage.

## Stage 2 — Business operations configuration

- [ ] Confirm the legal business and trading names to display.
- [ ] Add verified delivery zones and exact covered areas in Lagos.
- [ ] Set minimum order value, delivery fee, delivery days and time windows for each zone.
- [ ] Add the real product catalogue and exact product photographs.
- [ ] Agree units and variants; do not list ambiguous products.
- [ ] Set selling price, internal cost, quantity step, min/max and availability mode per product.
- [ ] Add suppliers and mark `verified` only after physical/credential checks.
- [ ] Add current supplier offers and minimum order quantities.
- [ ] Choose a stock freshness SLA; default is 24 hours.
- [ ] Add physical stock receipts for stocked items.
- [ ] Review category allocations and minimum category count for the smart basket.
- [ ] Test a budget basket against the actual catalogue at several budgets and household sizes.
- [ ] Complete one full order from customer login through delivery marking.
- [ ] Train staff on product availability confirmation, amendments, manual payment reconciliation and refunds.
- [ ] Keep the store closed until the above items pass.

## Stage 3 — Production infrastructure

- [ ] Upgrade web service and PostgreSQL to paid plans appropriate for expected traffic.
- [ ] Enable and test automatic backups/retention for the production database.
- [ ] Decide database migration and rollback procedure; take a backup before every schema migration.
- [ ] Attach the customer domain and staff domain (or use the separate paths on one domain) and validate TLS.
- [ ] If using customer/staff subdomains, set cookie domain intentionally and test sessions/CSRF across both hostnames.
- [ ] Configure DNS and verify HTTPS for every public route.
- [ ] Use a separate admin email mailbox and unique admin password; create named staff accounts and remove any temporary access.
- [ ] Review privacy notice, terms, cancellation/refund policy, delivery policy and customer support contact.
- [ ] Review Nigeria tax, privacy and food handling obligations with qualified advisers.
- [ ] Validate Paystack live merchant approval and production webhook.
- [ ] Confirm image, email and payment provider billing/limits.
- [ ] Test monitoring, alerting, database backup restore and service rollback.

## Stage 4 — Controlled public pilot

- [ ] Open the store for a defined delivery area and limited product list.
- [ ] Cap initial order volume to supplier and operations capacity.
- [ ] Reconfirm all supplier offers before each fulfilment wave.
- [ ] Monitor order acceptance, fill rate, substitutions, on-time delivery, spoilage/rejections, contribution per order and repeat purchase.
- [ ] Keep a manual exception log and reconcile payments daily.
- [ ] Review incidents daily during the initial pilot.
- [ ] Do not expand zones or add automatic subscription charging until the initial pilot's economics and fulfilment controls are proven.

## Current Render free-plan warning

The Blueprint currently specifies free web and database plans for testing. Render's free web services spin down after 15 minutes without inbound traffic, and free PostgreSQL is limited to 1 GB and expires 30 days after creation. Render states that free Postgres has no backups. Upgrade the database before real customer data or business operations; an upgrade decision should be made before the free database's expiry date.
