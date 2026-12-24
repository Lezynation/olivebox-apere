# Olive Box × Apere — Daily Operating Rules

## 1. Before accepting customer orders

The store remains closed until an administrator deliberately opens it. The team should not open it until:

- At least one Lagos delivery zone and its covered areas are configured.
- Delivery days/windows, fees and order minimums are correct.
- Product names, selling units, quantity steps, min/max quantities and prices are verified.
- Product photos match the actual product.
- Products are active and marked available only when supply is confirmed.
- Every source-to-order item has an active offer from a verified supplier with fresh availability.
- Every stocked item has been physically counted and received into the system.
- Basket profile settings are reviewed against the products actually being offered.
- The team has completed a full test order and fulfilment run.

## 2. Product catalogue standard

For each item, catalogue staff should enter one unambiguous selling unit (for example, `1 kg`, `1 bunch`, `1 crate`, `1 pack`, `1 litre`). Do not mix item and weight pricing under the same SKU. Use separate product variants/SKUs when pack size or quality grade differs materially.

The customer-facing name and photo must describe the exact product. For meat, distinguish beef, chicken, turkey, goat meat, fish etc. Do not use a category icon or an approximate image as the product photograph. If the exact photograph is not available, use the neutral placeholder and do not publish a misleading image.

## 3. Supplier confirmation

When creating/updating an offer, confirm:

- The product/grade is the same as Olive Box's catalogue item.
- Current sellable quantity (not expected harvest or unconfirmed stock).
- Minimum supplier order quantity.
- Supplier cost and delivery/collection lead time.
- Date/time the supplier confirmed availability.

Only verified and active suppliers count toward source-to-order availability. The default freshness window is 24 hours. Reconfirm offers after the configured window. Since each order line is currently assigned to one supplier, never add together quantities from separate offers when telling customers the amount available.

## 4. Order review

When a new order arrives:

1. Check address and delivery zone.
2. Confirm every product and quantity with the source or stock register.
3. Confirm supplier cost and availability.
4. Adjust the quantity to what the supplier can actually fulfil, set anything unavailable to zero, and offer a substitute if you have one.
5. Confirm the selling price, delivery fee and delivery day.
6. Send the quote. The customer always has to accept it, even when nothing changed. A quote stays open for 24 hours by default.
7. When the customer accepts, the system reserves the stock or supplier quantity and opens the payment window. If supply ran out in the meantime, the order returns to "Needs a quote".

Do not use an old supplier offer or assume a supplier can fulfil a quantity just because the product appears in the catalogue.

## 5. Payment control

- Paystack must be verified server-side before an order is treated as paid.
- Never fulfil from a customer screenshot alone.
- For any manual/bank transfer, independently verify the credit in the bank account before staff records payment. (Manual transfer reconciliation is an operations route; customer checkout currently exposes Paystack only.)
- If an amount or currency mismatch, late payment, duplicate charge or provider error occurs, stop fulfilment and put the order into reconciliation/refund review. Do not ask the customer to pay again until the payment is resolved.
- Refunds must only be recorded after the provider confirms processing or the bank return has actually happened.

## 6. Fulfilment

After payment is verified, move the order one step at a time: Sourcing, Picking, Packed, Out for delivery, Delivered.

- Packed needs a confirmed quality check and the number of packages.
- Out for delivery needs the driver or delivery partner's name.
- Delivered needs the name of the person who received it.
- A failed delivery goes back to Packed with a reason, so another attempt can be arranged.
- If something is short after payment, refund that part from the order page and tell the customer through their help request.

The current application records staff-updated status and event history. It does not independently prove a rider's GPS position or recipient signature.

## 7. Subscription operations

Repeat orders are not automatically charged. At the next cycle:

1. Operations generates the next cycle.
2. System rechecks products, prices, stock/supplier availability, saved budget and delivery schedule.
3. Items that are not available are left out and flagged. Operations sends a quote.
4. Customer accepts the quote.
5. Customer makes a fresh payment.

Pause or cancel a subscription when a customer requests it. Cancelling the subscription does not automatically cancel an already-generated order; each existing order must be managed on its own status/payment state.
