# Version 3 release notes

## 3.1: new design

The whole interface was redesigned. The server, database, routes, sign-in and environment variables are the same as in 3.0.

- A budget slider on the shop page fills a box with food, using real physics. Tap or hover to move the food.
- New colour system, typeface (Plus Jakarta Sans), motion and page transitions. Everything stays still for people who turn on "reduce motion".
- Products without a photo show their initials and "Photo coming soon". The rendered food is decoration and never stands in for a product photo.
- The Apere portal uses the same design.
- Everything is served from this project: no outside fonts, scripts or images. Plus Jakarta Sans (OFL) and matter-js (MIT) licences are included beside the files.

## Deploying

1. Take a database backup.
2. Keep your existing environment variables. None were renamed or removed. `ORDER_QUOTE_WINDOW_HOURS` is new and optional.
3. Deploy. `schema.sql` runs at start-up and only adds tables and columns. It also widens the list of staff roles.
4. Sign in at `/ops`, open Settings and work through the readiness list.

People stay signed in, passwords are unchanged, and baskets and orders carry over. `BOOTSTRAP_ADMIN_PASSWORD` is only used when the administrator does not exist yet.

**Rolling back:** redeploy version 2. It starts and reads the upgraded database. If you have given anyone the new Finance or Sourcing role, change it back first, because version 2 does not know those roles.

## Defects fixed

| Severity | What was wrong in version 2 |
|---|---|
| Critical | Sending any order review failed with a server error, so no order could get past "submitted". |
| Critical | Customers cancelling an order got a server error. |
| Critical | Paystack refunds could not run: the code used a value that did not exist at that point. |
| Critical | Creating a stocked product, or receiving stock, failed after partly saving. |
| High | Raising the delivery fee did not count as a change, so the customer was never asked to approve it. |
| High | Staff could move an order straight to "awaiting payment" and skip the customer's approval. |
| High | Customers approved "the current quote", so a quote edited while they were reading could be accepted unseen. |
| High | Private staff notes and supplier names were sent to the customer's browser. |
| High | Resetting a password left old sessions signed in. |
| High | Reset and verification links were marked as used without saving that change properly. |
| High | A second payment for a paid order was recorded without anyone being told. |
| High | A temporary Paystack problem during a webhook was acknowledged, so Paystack would not send it again. |
| High | Leaving the Paystack page trapped the customer: they could neither retry nor cancel. |
| High | The bank transfer button could never appear, so orders had no way to be paid without Paystack. |
| Medium | Double-clicking could place two orders; there was no protection against repeats. |
| Medium | Cancelling one repeat delivery ended the whole repeat plan. |
| Medium | Repeat plans could not be edited, and stopped permanently if prices rose by any amount. |
| Medium | One out-of-stock item in a basket blocked every other basket change. |
| Medium | Stock stayed reserved forever if an order was cancelled after sourcing began. |
| Medium | All sign-ins on a shared network counted toward one limit of 8 in 15 minutes. Many Nigerian mobile users share an address. |
| Medium | An attacker could keep a customer locked out by continuing to guess. |
| Medium | Names were placed in emails without escaping, so a customer could inject HTML. |
| Medium | Two people editing a product could silently overwrite stock. |
| Medium | "Minimum order value" in Settings did nothing. |
| Medium | Replacing a product photo also changed it on past orders. |
| Low | Quantities could show as 0.30000000000000004; delivery dates could shift by a day on some servers; the broken-photo fallback never ran. |

## Added from the product requirements

Versioned quotes with expiry, substitutes, and a delivery day staff can move. Help requests with private staff notes. Quality check, package count, driver and proof of delivery. Failed deliveries. Part refunds. Delivery slot limits and order cut-off times. Skip, edit and re-address repeat orders. Saved baskets and "buy again". Finance and Sourcing roles. Password change. Safe spreadsheet export. Order emails.

## Behaviour to know about

- Every quote now needs the customer's acceptance, as the requirements state (R19).
- Operations managers can still record payments and make refunds. The requirements reserve this for Finance (R22). Turn on "Only Finance and administrators…" in Settings when you have a Finance account.
- If email is connected, customers now receive emails for quotes, payment, dispatch, delivery, failed delivery, refunds and help replies.

## Not included yet

- Photo evidence on help requests.
- Choosing between suppliers by hand for an order. The system picks the cheapest eligible verified offer.
- Item-level shortage records during picking, second approval for high-impact settings, and automatic creation of repeat orders (staff press a button).
- Reports by category, supplier or channel.
- Approved legal text. Paste yours in Settings; until then the pages say the documents are being finalised.
- Refunds made by credit or replacement are recorded on the help request only; no credit balance exists.

## Tests

`npm test` runs 15 unit tests. `npm run test:e2e` runs the full system: 26 scenarios, email verification mode, and a chaos run of 1,760 random simultaneous actions followed by nonsense input to every route. Set `CHAOS_SEED` to vary it.
