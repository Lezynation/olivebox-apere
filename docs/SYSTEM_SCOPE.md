# Olive Box × Apere — System Scope

## 1. Product definition

**Olive Box** is the customer-facing grocery and household food-basket service. **Apere** is the fulfilment and delivery operation that coordinates sourcing, receiving, packing and dispatch.

The system supports a source-to-order operating model, with an optional stocked-product mode for items held by Olive Box. It does not assume the business owns farms or warehouses. Product supply can be represented by verified farms, greenhouses, bulk vendors or distributors recorded as suppliers.

## 2. Authentication-first experience

### Customer entry

- `/` always serves the customer sign-in/create-account page unless an active signed-in customer can be sent to `/shop`.
- `/shop`, `/account` and `/orders` redirect to `/` when there is no valid customer session.
- Catalogue, basket suggestion, cart, customer profile, address and order APIs require a customer session.
- Staff accounts cannot use customer shopping APIs.

### Staff entry

- `/ops` is the staff sign-in page.
- `/ops/dashboard` is served only to an active non-customer staff account.
- `/backoffice.html` redirects to `/ops` for compatibility; no staff switch or staff navigation is exposed in the customer storefront.
- APIs enforce staff roles on the server. Hiding a tab in the browser is only a usability measure, not access control.

### Roles

| Role | Main responsibility | Access summary |
|---|---|---|
| Customer | Shop and manage own account | Own profile, addresses, cart, orders and subscription schedule |
| Administrator | Overall configuration and access | All operations, team, roles, store settings and audit logs |
| Operations manager | Order and fulfilment management | Orders, subscriptions, customers, delivery operations, payment reconciliation and refunds |
| Catalogue manager | Product and supply catalogue | Products, prices, product images, suppliers, supplier offers, availability and basket rules |
| Finance | Money | Record transfers, make refunds, view orders, export |
| Sourcing operator | Supply | Suppliers, offers and stock; view orders |
| Customer support | Customer help | View orders and customers, answer and resolve help requests |

## 3. Functional modules

### A. Customer accounts

- Account registration and sign-in.
- Password hashing with bcrypt; session regeneration on sign-in.
- Login throttling and temporary lockout after repeated failures.
- Sign-out and session invalidation.
- Optional email verification.
- Password reset using one-time, hashed, expiring tokens when SMTP is configured.
- Profile editing and customer-owned delivery address management.

### B. Product catalogue

Each product can hold:

- SKU, name, slug, description and category.
- Unit label (for example kg, bunch, crate, pack or litre).
- Quantity increment, minimum and maximum order quantity.
- Customer selling price and optional internal cost.
- Accurate product photograph / HTTPS image URL.
- Sourcing mode: `source_to_order` or `stocked`.
- Active/archived, available/limited/unavailable status.
- Available quantity, reserved quantity and low-stock threshold.
- Smart-basket inclusion, priority and maximum suggested quantity.

Archived products are not deleted from historical orders. Order lines preserve product name, SKU, image, unit and price snapshots so older orders remain readable after catalogue changes.

### C. Image management

- Catalogue staff upload a real image for the exact product.
- Supported uploads: JPEG, PNG and WEBP, maximum 5 MB.
- Server verifies file signature before sending the image to Cloudinary.
- Cloudinary is required for durable uploaded photos. Local filesystem storage is not used for product photos because Render instances have an ephemeral filesystem.
- No automatic category-to-image mapping is used. Missing photos show a neutral placeholder.

### D. Supplier and availability management

Supplier record includes type, contact, location, verification state, lead time, payment terms and notes. Supplier offers record product, supplier cost, current quantity, minimum supplier order quantity, lead time and last-confirmed timestamp.

Only active, verified suppliers with fresh active offers participate in source-to-order availability. Default freshness is 24 hours; it can be configured with `SUPPLIER_AVAILABILITY_TTL_HOURS` (1–168 hours).

For each source-to-order product, the catalogue availability shown to customers is based on the best eligible single supplier offer, ordered by cost, lead time and supplier name. A single order line is currently allocated to one supplier; quantity from different suppliers is not added together. This prevents the system from promising a quantity that no single supplier can fulfil.

The supplier offer's minimum order quantity is carried into customer order validation. An order cannot be submitted for a quantity below the product's own minimum or the selected source's minimum. If no one verified supplier can meet the requested quantity and minimum, the order line fails validation for staff review rather than being silently split.

### E. Inventory

- `stocked` products use Olive Box's recorded available and reserved quantity.
- Stock receipts and adjustments create inventory-movement records.
- Stock is reserved when the customer accepts the quote.
- Eligible pre-sourcing cancellations and payment expiry release reservations.
- Delivered stocked orders create sold movements.
- Physical counts remain an operational responsibility: staff must reconcile the recorded quantity to actual stock.

### F. Smart basket builder

The default balanced profile allocates the food budget as follows:

| Category | Default target |
|---|---:|
| Staples | 25% |
| Vegetables | 20% |
| Fruits | 10% |
| Protein | 25% |
| Essentials | 15% |
| Other | 5% |

These are configurable shopping-budget allocations, not nutrition recommendations. The initial profile requires at least four categories, allows up to three products per category, and permits 12% category overage where needed.

The engine:

1. Accepts a food budget (delivery is separate), household size, excluded categories and preferred products.
2. Filters out inactive, unavailable, non-basket-eligible or out-of-stock products.
3. Normalises category allocations to 100% across categories that currently have eligible products.
4. Scales suggested quantity ceilings gently by household size, while respecting product maximums and real availability.
5. Prioritises category coverage and product variety before topping up quantities.
6. Respects minimum quantities and selling increments.
7. Never exceeds the food budget or available quantity.
8. May leave budget unspent rather than force unnecessary purchases.
9. Returns category targets and actual allocation so the customer can understand the result.

Staff can edit allocation weights, required category count, number of products per category and overage allowance in the back office. All weights must total 100%.

### G. Cart, checkout and order submission

- Cart is stored server-side per customer account.
- Order submission rechecks product status, price, quantity step, quantity limits, stock/supplier availability, customer address, delivery area, delivery day/window, store-open status and minimum order value.
- Prices are recalculated on the server; browser-supplied totals are not trusted.
- An immutable address snapshot is stored on each order.
- Customer notes and delivery instructions are retained.
- Subscriptions are created in pending state on initial order submission and become active after payment is verified.

### H. Order operations and lifecycle

Primary statuses:

`submitted → reviewing → amended_pending_customer → awaiting_payment → confirmed → sourcing → picking → packed → out_for_delivery → delivered`

Alternative states include:

- `amended_pending_customer`: a quote is waiting for the customer. Every quote needs an explicit acceptance before payment.
- `cancellation_requested`: a paid order needs refund review or a payment mismatch/late payment needs reconciliation.
- `cancelled`: the order is closed and cannot proceed to fulfilment.

The server validates status transitions. Paid orders cannot enter confirmed/sourcing without payment verification. Customer support has read-only order detail; administrator and operations manager roles perform review, status, payment and refund actions.

### I. Payment and refund controls

- Paystack hosted checkout is supported when configured.
- The server verifies transaction references directly with Paystack and checks exact amount and currency.
- Webhook signatures are checked using HMAC SHA-512.
- A payment with a wrong amount/currency is never silently marked paid; it is moved to a refund/reconciliation queue.
- Late successful payment after the order's payment window expires is flagged for refund review and never automatically returned to fulfilment.
- Refund initiation is available to administrator/operations manager for Paystack payments where a cancellation/refund is pending.
- Bank/manual refund recording requires a bank reference and explicit staff confirmation that money has already been returned.
- When Paystack reports a failed refund, the order remains in the correct reconciliation state; an amount-mismatch refund remains `refund_pending`.
- If Paystack credentials are absent, online payment is disabled.

### J. Payment window and reservation expiry

Default payment window is 120 minutes, configurable via `ORDER_PAYMENT_WINDOW_MINUTES` (15–1440). Expired unpaid orders are swept lazily when API traffic arrives; the system cancels eligible expired orders, marks initialised payment attempts abandoned, releases eligible pre-sourcing reservations and logs the event. This is not a separate background scheduler. A persistent cron/worker should be introduced before larger-scale operations.

### K. Repeat subscriptions

- Frequencies: weekly, fortnightly and monthly.
- Each repeat cycle is generated by an authorised operations user.
- Current catalogue price, product status, quantities, supply availability, delivery zone and budget are revalidated.
- A stale/past due date is moved to the next permitted delivery date.
- Duplicate cycle generation is blocked by a unique database index.
- Each cycle becomes a normal order for staff review and customer payment.
- No automatic recurring card charge is made. Customers pay each cycle manually.
- If the saved basket no longer fits the budget or an item becomes unavailable, generation stops with a clear error instead of silently changing the customer's basket.

### L. Delivery management

Delivery zones contain state, exact covered area labels, fee, minimum order, delivery days and available delivery windows. Checkout validates the saved customer address against an active zone and the selected date/window. Staff move orders through sourcing, picking, packed, out-for-delivery and delivered statuses.

This release does not provide live driver GPS, courier dispatch optimization, route planning or proof-of-delivery capture. Delivery progress is staff-updated.

### M. Staff and audit

- Bootstrap administrator is created from Render environment variables on first startup.
- Administrator can create staff accounts and suspend/reactivate accounts.
- API routes enforce roles.
- Sensitive configuration and mutations are written to audit logs.
- Customer-support role can review customer/order information but cannot modify orders or process refunds.

## 4. Security controls

- Passwords hashed with bcrypt (12 rounds).
- HttpOnly, Secure-in-production, SameSite=Lax session cookie.
- PostgreSQL-backed sessions.
- Session identifier regenerated on login.
- CSRF token and same-origin validation on mutation API requests.
- Login and registration rate limits.
- Temporary login lockout after repeated failed credentials.
- Helmet security headers and restrictive content-security policy.
- JSON and form body size limits.
- Product image type, size and file-signature validation.
- Server-side ownership checks on customer records and role checks on staff endpoints.
- Payment secrets remain server-side.

## 5. Deliberate exclusions / not yet complete

These must not be represented as working until separately implemented and tested:

- Live driver tracking, rider app, dispatch algorithms or route optimization.
- Multiple suppliers fulfilling one single order line (current rule is one supplier per line).
- Automatic subscription charging or saved-card billing.
- Promotion/coupon redemption UI and workflow (tables are reserved in schema but no customer/ops redemption flow is exposed).
- Cash-on-delivery checkout option.
- Product recommendations based on nutrition, medical or allergy advice.
- Customer self-service account deletion and formal privacy-request workflow.
- Staff self-service password change and forced temporary-password rotation.
- Full customer support ticketing/chat.
- SMS/WhatsApp messaging.
- Live payment provider, email provider and image-provider credentials.
- End-to-end live database/provider integration testing in the current build environment.

These should be prioritised based on actual pilot operations rather than added before the basic fulfilment model is proven.
