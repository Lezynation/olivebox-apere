# Olive Box × Apere — Test Matrix

## Automated tests included

Run:

```bash
npm run check
npm test
TEST_DATABASE_URL=postgresql://user:pass@localhost/olivebox_test npm run test:e2e
```

The last command wipes the named database. It only accepts a local database with `test` in its name. It covers every role boundary, the full order, payment, refund, delivery, repeat-order and help journeys, request forgery, malformed input, and a chaos run that checks stock and money totals afterwards.

`npm test` contains 15 unit tests:

### Smart basket engine

- Default allocation weights normalise to 100%.
- Custom category allocations normalise correctly.
- Suggested basket stays within budget and includes the configured category variety.
- Inactive, unavailable and excluded products are excluded.
- Preferred products rank ahead of other products in the same category.
- Fractional selling increments are respected.
- Very small budgets fail clearly when required category coverage is impossible.
- Invalid inputs are rejected.
- Suggested quantities never exceed product maximum or available quantity.

### Order workflow

- Every declared order status has an explicit transition list.
- Happy path progresses from submitted to delivered.
- Unpaid orders cannot be confirmed or sourced.
- Delivered and cancelled are terminal.
- Cancellation requests can be resolved.
- Invalid transitions return a conflict.

## Manual staging tests required

| Area | Test | Expected result |
|---|---|---|
| Customer authentication | Open `/` in a private/incognito window | Sign-in/create-account screen only |
| Customer auth | Open `/shop` without signing in | Redirect to `/` |
| Customer auth | Register with valid details | Customer account is created and authenticated |
| Customer auth | Register with duplicate email | Clear conflict message; no duplicate account |
| Customer auth | Use incorrect password repeatedly | Rate limiting / temporary lockout is enforced |
| Customer auth | Sign out and revisit `/orders` | Redirect to sign-in |
| Staff auth | Open `/ops` | Separate staff sign-in screen |
| Staff auth | Open `/ops/dashboard` without staff session | Redirect to `/ops` |
| Staff auth | Sign in with customer account at `/ops` | Rejected |
| Role control | Sign in as customer support | Order/customer views read-only; no review/refund mutations |
| Catalogue | Create product without image | Neutral placeholder; exact product name shown |
| Catalogue | Upload valid JPG/PNG/WEBP under 5 MB | Image stored in Cloudinary and URL saved |
| Catalogue | Upload unsupported/oversized/fake image | Rejected with clear message |
| Supplier | Add unverified supplier offer | It does not create public availability |
| Supplier | Add verified active fresh offer | Availability reflects the best single supplier offer |
| Supplier | Supplier offer becomes stale | Source-to-order availability is not promised until reconfirmed |
| Supplier | Request below supplier minimum | Basket/order validation rejects it with the minimum quantity |
| Inventory | Receive stocked inventory | Available stock increases and movement is recorded |
| Cart | Change product price after cart save | Checkout uses server's current catalogue price |
| Delivery | Enter area not included in active zone | Checkout rejects the address/zone combination |
| Delivery | Choose an unavailable delivery day/window | Checkout rejects or proposes a valid available option |
| Order | Submit basket with inactive/unavailable product | Server rejects order |
| Order review | Staff changes item quantity/price/fee | Customer approval is required before payment |
| Order review | Customer declines/requests cancellation of amendment | Order does not proceed to payment |
| Reservation | Review unchanged order | Stock or one supplier's offer is reserved transactionally |
| Reservation | Cancel eligible unpaid order | Reservation is released exactly once |
| Payment | Start Paystack test payment | Hosted Paystack URL returned; order remains unpaid until verification |
| Payment | Paystack reports failed charge | Order is not marked paid |
| Payment | Provider amount/currency mismatch | Order enters refund/reconciliation queue and cannot be fulfilled |
| Payment | Valid payment arrives after expiry/cancellation | Order enters refund review; it is not reactivated for fulfilment |
| Payment | Duplicate successful webhook/callback | No duplicate fulfilment/payment transition |
| Payment expiry | Leave reviewed order unpaid beyond payment window | Next API activity expires order and releases eligible reservations |
| Refund | Paystack refund processed | Payment and order marked refunded/cancelled and reservations released when eligible |
| Refund | Paystack refund failed | Correct original/refund-pending reconciliation state is retained |
| Refund | Manual refund record | Requires reference and explicit confirmation; order then closes |
| Subscription | Create weekly/fortnightly/monthly schedule | Initial order follows normal review/payment; subscription remains pending until paid |
| Subscription | Generate next cycle | New order created once, using current products/prices/stock and manual payment |
| Subscription | Saved basket exceeds budget or item unavailable | Cycle generation is blocked with clear reason |
| Subscription | Generate duplicate cycle for same delivery date | Database uniqueness prevents duplicate order |
| Mobile | Test customer sign-in/shop/account/orders at 360, 390 and 430 px | No clipped primary action; usable forms and navigation |
| Mobile | Test staff login/dashboard/tables/modal at 360, 390 and 430 px | Navigation usable; tables scroll horizontally; controls remain reachable |

## End-to-end provider test prerequisites

- A Render PostgreSQL instance with backup/retention suitable for the test stage.
- Render environment variables and initial admin setup.
- Cloudinary test account for image upload tests.
- Transactional email account and working provider config for verification/password-reset tests.
- Paystack test keys and configured webhook for payment/refund tests.
- A test customer, test product catalogue, test suppliers and delivery zones.

The automated unit tests do not replace these manual integration tests.
