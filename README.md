# Olive Box × Apere

Authentication-first customer commerce and internal fulfilment system for the Olive Box grocery subscription business and Apere delivery operation.

## Status

Version 3. Tested end to end against a real PostgreSQL 16 database with Paystack and email replaced by local fakes. **Not** tested: live Paystack, live SMTP and live Cloudinary. Try each once with test credentials before relying on it. See `docs/V3_RELEASE_NOTES.md` for what changed and how to deploy or roll back.

`render.yaml` still describes free plans. Render's free PostgreSQL expires after 30 days and has no backups, so a live shop needs a paid database.

## User entry points

- `/` — customer sign-in/create-account screen. The product catalogue is not public.
- `/shop`, `/build`, `/checkout` — authenticated catalogue, budget basket builder and checkout.
- `/account` — authenticated customer profile and delivery addresses.
- `/orders` — authenticated order history and order details.
- `/ops` — separate staff sign-in.
- `/ops/dashboard` — protected staff workspace.
- `/api/health` — service and database health check.

The customer and staff interfaces are separate pages and routes. There is no customer-facing link or switch to the staff workspace. Server-side role checks protect the APIs; hiding a route is not the security control.

## Local setup

Requirements: Node.js 20 or later, npm, and a PostgreSQL database.

1. Copy `.env.example` to `.env`.
2. Set `DATABASE_URL` to a PostgreSQL database you control.
3. Set `SESSION_SECRET` to a random value of at least 32 characters.
4. Set `BOOTSTRAP_ADMIN_EMAIL` and `BOOTSTRAP_ADMIN_PASSWORD` for the first administrator. The password must be at least 12 characters. Do not reuse a personal password.
5. Install dependencies: `npm install`.
6. Check syntax: `npm run check`.
7. Run tests: `npm test`. For the full suite, create an empty local database whose name contains `test` and run `TEST_DATABASE_URL=postgresql://user:pass@localhost/olivebox_test npm run test:e2e`. It wipes that database and refuses any non-local address.
8. Start development: `npm run dev` (or `npm start`).
9. Open `http://localhost:10000/` for customer authentication and `http://localhost:10000/ops` for staff authentication.

The application applies `schema.sql` at startup using additive, repeatable statements and seeds the initial categories, balanced basket profile and closed-store settings. Keep a database backup before deploying schema changes to an existing production database.

## First-time setup in the back office

The store is deliberately closed by default and the catalogue starts empty. Before opening it:

1. Sign in using the bootstrap administrator credentials configured in the environment.
2. Add delivery zones, covered areas, delivery days/windows, minimum order and delivery fees.
3. Add real products with accurate names, SKUs, category, selling unit, quantity step, minimum/maximum quantity, customer price and status.
4. Add verified suppliers and current product offers, including supplier cost, available quantity, minimum order quantity and lead time. Confirm availability with suppliers; offers expire for sourcing purposes after the configured freshness window (default 24 hours).
5. For any stocked product, receive and reconcile stock through inventory movements. For source-to-order items, keep supplier offers current.
6. Configure the basket profile and category allocations. Make sure enough eligible, available products exist across the required categories.
7. Configure image storage, email and payment integrations as described below.
8. Test a customer account, order review, payment verification, sourcing and delivery status updates.
9. Only then open the store in Settings.

## External services

### Product images — Cloudinary

Product image uploads need `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY` and `CLOUDINARY_API_SECRET`. Uploads are limited to one JPG, PNG or WEBP image up to 5 MB and the server checks the image signature. Storefronts use the exact saved image URL; there is no automatic image guessing or AI-generated product image. A staff member may also save an approved HTTPS image URL directly on a product.

### Email — Resend

Use Resend for transactional email on Render. Add and verify `mail.olivebox.ng` in Resend, then configure these Render environment variables:

- `RESEND_API_KEY` — a Resend API key with sending access, restricted to `mail.olivebox.ng`.
- `MAIL_FROM=Olive Box <no-reply@mail.olivebox.ng>`
- `APP_BASE_URL=https://olivebox.ng`

The application sends email through Resend's HTTPS API, so it does not depend on outbound SMTP ports. The existing Brevo API and SMTP integrations remain as temporary fallbacks when `RESEND_API_KEY` is not configured. Set `EMAIL_VERIFICATION_REQUIRED=true` only after a registration verification email and a password-reset email have both been received and tested.

### Payments — Paystack

Set `PAYSTACK_SECRET_KEY`, `PAYSTACK_PUBLIC_KEY`, `PAYSTACK_CALLBACK_URL` and `APP_BASE_URL`. Keep the secret key in Render environment variables only; never put it in browser JavaScript, Git or this chat. Start with Paystack test keys. Configure the Paystack webhook to `https://<your-host>/api/v2/webhooks/paystack`. Test successful, failed, mismatched-amount, late-payment and refund events before enabling live keys. If credentials are absent, online payment is disabled and the app clearly leaves the reviewed order awaiting payment.

## Core business rules

- Customer authentication is the first page; shopping APIs require a signed-in customer.
- Staff authentication is separate; staff APIs enforce role-based permissions on the server.
- Product image accuracy is controlled by the catalogue team, not category-based image guessing.
- Customers submit orders at the current catalogue price. Operations checks supply and sends a versioned quote. The customer must accept that exact version before payment, even when nothing changed.
- A line sourced from a farm/vendor is allocated to one verified supplier. The system does not split one product line across multiple suppliers in this release.
- Stock and supplier quantities are reserved when the customer accepts the quote. Reservations are released on eligible cancellation or payment-window expiry before sourcing begins.
- Repeat subscriptions are manual per cycle: operations generates each new order, it is reviewed, and the customer pays again. No automatic card charging occurs.
- The smart basket is a budget-allocation shopping suggestion, not a nutrition or medical plan. It never exceeds the food budget and can leave some budget unspent.

See `docs/SYSTEM_SCOPE.md`, `docs/OPERATING_RULES.md`, `docs/TEST_MATRIX.md` and `docs/GO_LIVE_CHECKLIST.md` for the detailed scope and controls.

## Code map

- `server.js` — start-up, security headers, sessions and error handling.
- `src/core.js` configuration, database, validation, email; `src/auth.js` sign-in and permissions; `src/store.js` catalogue and basket; `src/orders.js` orders, quotes, repeat orders; `src/payments.js` Paystack, transfers, refunds; `src/stock.js` reservations; `src/delivery.js` delivery calendar; `src/support.js` help requests; `src/admin-orders.js` and `src/admin-catalogue.js` staff side; `src/pages.js` HTML pages; `src/sweep.js` unpaid-order clean-up.
- `public/css`, `public/js`, `views` — the interface. No build step.
