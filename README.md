# Olive Box × Apere — Customer Accounts + Storefront + Back Office (v0.7)

This prototype contains three separate customer/staff entry points:

- Customer storefront: `http://localhost:8000/`
- Customer sign-in / registration: `http://localhost:8000/account.html`
- Staff back office: `http://localhost:8000/backoffice.html`

The public customer experience contains no staff/back-office link or toggle. The staff back-office remains a separate application and retains its own staff sign-in screen.

## Customer account flow

- Customers can browse the storefront without signing in.
- The storefront has a separate **Sign in / My account** entry point at `account.html`.
- Customers can create an account using their name, email, phone number and password, or sign in with email/password.
- Checkout requires a customer session. A guest's basket is retained locally while they sign in or create an account.
- After sign-in, checkout resumes automatically when the customer was redirected from checkout.
- Order history is associated with the signed-in customer account.
- Customers can sign out from the account page.

### Demo customer account

There is no preloaded shared customer account. Use **Create account** to register a local demo customer, then sign out and sign in again to test login.

Customer passwords are hashed in the browser using PBKDF2 for this prototype. The account records and session are held in local browser storage. This is **not production authentication**: local storage and client-side code can be inspected or modified. Do not use a real or reused password. Before launch, implement server-side authentication, secure password hashing on the server, session cookies, email/phone verification, password recovery, rate limiting and backend authorization.

## Staff back-office demo sign-in

- Email: `staff@olivebox.ng`
- Password: `OliveBoxDemo26!`

The staff demo session is held in `sessionStorage`. The staff login is also a front-end prototype gate only, not production access control.

## Run locally on a Mac

1. Download and extract the ZIP.
2. Open Terminal and change into the extracted `olivebox_customer_auth_v07` folder.
3. Run `python3 -m http.server 8000`.
4. Open `http://localhost:8000/` for the customer storefront.
5. Open `http://localhost:8000/account.html` for customer sign-in / registration.
6. Open `http://localhost:8000/backoffice.html` for staff sign-in and the back office.
7. Keep the pages in the same browser profile to test local prototype data synchronisation.

Stop the server with `Control + C`.

## v0.7 changes

- Added a separate responsive customer sign-in and account-creation page.
- Added account/session UI to the customer storefront.
- Kept product browsing available to guests but require sign-in before checkout and order-history access.
- Preserved the shopping basket across the sign-in redirect in the same browser.
- Associated newly placed prototype orders with the signed-in customer ID and email.
- Added a customer account summary and sign-out state.
- Kept the existing staff authentication and separate back-office route.

## Prototype limitations

- Customer accounts, customer session, cart, catalogue, suppliers and orders are stored in browser local storage. They are not shared across devices or browsers.
- Customer password hashes are generated in the browser for demonstration only; this is not a substitute for a server-side identity system.
- There is no email verification, phone OTP, password reset or social sign-in.
- There is no cloud database, server API, live payment gateway, recurring billing, SMS/email notification or delivery-provider integration.
- Staff authentication remains a client-side demo gate; protect the production back office with server-validated staff authentication, role-based permissions, audit logging and server-side authorization.
- Product prices are illustrative; replace them with supplier-confirmed prices before any live pilot.

## Suggested production architecture

Deploy the customer storefront and staff back office as separate routes or subdomains. Keep `account.html` within the customer experience. Both customer and staff interfaces should communicate with a shared backend API and database, but enforce distinct permissions. Customer APIs must only return the authenticated customer's own profile and orders; staff APIs must require server-validated staff roles.
