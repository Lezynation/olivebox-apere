# Olive Box × Apere — Production foundation v1.0

This project upgrades the supplied v0.7 frontend into a server-backed application while retaining the existing customer storefront, account page, back-office UI and responsive styles.

## Application entry points

- Customer storefront: `/`
- Customer registration/sign-in: `/account.html`
- Staff back office: `/backoffice.html`
- Health check: `/api/health`

Once two custom domains are attached to the same Render web service, set `SHOP_HOST` and `OPS_HOST` (hostnames only, without `https://`):

- `SHOP_HOST=shop.yourdomain.ng` → `/` serves the customer storefront; `/backoffice.html` is blocked on this host.
- `OPS_HOST=ops.yourdomain.ng` → `/` serves the staff sign-in; the customer storefront and account page are blocked on this host.

Both pages call the same-origin API on the hostname being used. Session cookies are host-only, so the customer and staff sessions are kept separate across the two subdomains.

## What is now server-backed

- Customer registration and sign-in use server-side bcrypt password hashes.
- Customer and staff sessions are stored in PostgreSQL through `connect-pg-simple`.
- Staff access is validated on the server; the browser no longer contains a fixed staff password.
- Customer catalogue data is read from PostgreSQL.
- Customer order creation is authenticated and recalculates item prices and delivery fees on the server. Client-submitted totals are not trusted.
- Customer order history is restricted to the authenticated customer.
- Staff catalogue, supplier, delivery-fee and order-status changes are saved through staff-protected API routes.
- Basic sign-in and registration rate limits, same-origin write checks, secure/HttpOnly cookies in production, and security headers are enabled.

## Important scope limits before accepting live orders

This is a production-oriented foundation, not a declaration that the business is ready to take live payments. The following still need to be completed and tested:

1. Paystack integration, server-side payment initialization/verification and signed webhook handling.
2. Email verification, password reset and customer notification email/SMS.
3. Staff management UI, role matrix beyond `admin`/`staff`, audit trail and staff invitation flow.
4. Delivery zones, delivery-fee rules, substitution/refund policy and actual Apere dispatch integration.
5. Privacy notice, terms, retention policy and operational/customer support processes.
6. Independent security review, dependency audit, backup/restore drill and production acceptance testing.
7. Replace illustrative product prices and catalogue assumptions with supplier-confirmed values.

Recurring order frequency is captured as a customer preference on an order. It does not create automatic recurring billing or scheduled recurring orders yet.

## Local development

Requirements: Node.js 20+ and PostgreSQL 13+.

1. Copy `.env.example` to `.env` and set a local PostgreSQL connection string, a unique `SESSION_SECRET` (32+ characters), and a bootstrap administrator email/password.
2. Create a PostgreSQL database named `olivebox_apere` (or change `DATABASE_URL`).
3. Install dependencies: `npm install`.
4. Start the application: `npm start` (or `npm run dev` during development).
5. Open `http://localhost:10000/` for the customer storefront and `http://localhost:10000/backoffice.html` for staff access.
6. The server creates the database schema on startup. If `BOOTSTRAP_ADMIN_EMAIL` and `BOOTSTRAP_ADMIN_PASSWORD` are set and that email does not already exist, it creates the first administrator. The bootstrap password is never embedded in frontend code.

The production database starts with an empty catalogue and no delivery fee. Sign in as the administrator, add supplier-confirmed products and set the delivery fee before enabling customer orders. Order creation is blocked until a delivery fee has been configured.

## Deploy on Render

The included `render.yaml` Blueprint creates:

- A paid Node.js web service (`olivebox-apere`) in Frankfurt.
- A managed PostgreSQL database (`olivebox-apere-db`) in Frankfurt, configured for internal-only connections.
- A generated `SESSION_SECRET`.
- Prompts for `BOOTSTRAP_ADMIN_EMAIL`, `BOOTSTRAP_ADMIN_PASSWORD`, `SHOP_HOST`, and `OPS_HOST`.

Steps:

1. Push this project to the private GitHub repository.
2. In Render, choose **New → Blueprint** and select the `olivebox-apere` GitHub repository.
3. Review the Blueprint resources and approve creation. Enter a real administrator email and a unique password (at least 10 characters); do not use the old demo password.
4. After deployment, open the web service URL and check `/api/health`. It should report `{ "status": "ok", "database": "connected" }`.
5. Sign in to the back office using the bootstrap administrator credentials, add verified products, suppliers and the delivery fee.
6. Attach the two customer-owned custom domains to the same Render web service. Enter their hostnames in `SHOP_HOST` and `OPS_HOST`, then redeploy.
7. Test customer registration, customer-only order history, order creation, staff-only API access, admin updates and mobile layouts before inviting pilot customers.

If a custom domain is not yet available, use the Render `onrender.com` service URL for initial testing: customer storefront at `/`, staff workspace at `/backoffice.html`. Do not treat an unlinked or unprotected back-office route as private; server-side staff role checks protect the API either way.

## Data migration note

The supplied v0.7 used localStorage for customer accounts, sessions, catalogue and orders. This production foundation does not migrate those browser-local demo records. It starts with a clean server database. This avoids accidentally importing demonstration passwords or sample data into production.

## Environment variables

- `NODE_ENV=production`
- `PORT` (Render provides this automatically)
- `DATABASE_URL` (Render internal PostgreSQL connection string)
- `SESSION_SECRET` (generated secret)
- `BOOTSTRAP_ADMIN_EMAIL`
- `BOOTSTRAP_ADMIN_PASSWORD`
- `BOOTSTRAP_ADMIN_NAME`
- `SHOP_HOST` (optional custom domain hostname)
- `OPS_HOST` (optional custom domain hostname)

Never commit `.env`, database URLs, payment secret keys or passwords to GitHub.
