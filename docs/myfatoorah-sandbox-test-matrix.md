# MyFatoorah Sandbox Test Matrix (H05)

Date executed: 2026-12-20
Environment: local repository checkout on Windows, Node.js built-in test runner
No `.env` exists in `dealOnIt-main/`; no live MyFatoorah credentials, public
HTTPS callback/webhook endpoint, MongoDB instance, or browser session is
available in this environment.

## Summary

| Area | Result | Evidence |
| --- | --- | --- |
| Automated sandbox matrix against mocks/fakes | PASS | `node --test` (see table below) |
| Readiness diagnostic without network calls | BLOCKED | `node scripts/checkMyFatoorahReadiness.js` exits 1, lists missing env values |
| Live MyFatoorah sandbox API / hosted checkout | BLOCKED | Missing `MYFATOORAH_API_KEY`, portal/customer test credentials |
| Live webhook delivery (`PAYMENT_STATUS_CHANGED`) | BLOCKED | Missing `MYFATOORAH_WEBHOOK_SECRET` and public HTTPS backend webhook URL |
| Live browser return (`/payment/return`) | BLOCKED | Missing public HTTPS `MYFATOORAH_CALLBACK_URL` / `MYFATOORAH_ERROR_URL` and deployed frontend |
| Live MongoDB persistence | BLOCKED | Missing `MONGO_URI` / MongoDB instance |
| Real iOS/Android browser checkout verification | BLOCKED | No physical device / deployed browser session |

No live sandbox success is claimed. Mocked tests exercise the same backend
service/controller functions with an injected provider fake; they validate
code paths, not the live MyFatoorah account configuration.

## Readiness output (2026-12-20)

Command from `dealOnIt-main/`:

```text
node scripts/checkMyFatoorahReadiness.js
```

Output (secret values are never printed):

```text
MyFatoorah sandbox readiness (no network calls; secret values omitted)
- environment: sandbox
- apiUrl: https://apitest.myfatoorah.com
- apiKey: MISSING
- webhookSecret: MISSING
- callbackUrl: (missing) (invalid or missing)
- errorUrl: (missing) (invalid or missing)
- config: BLOCKED
- webhook secret: BLOCKED
- live sandbox prerequisites: BLOCKED
Blockers:
- MYFATOORAH_API_KEY is required.
- MYFATOORAH_WEBHOOK_SECRET is required for Webhook v2.
- MYFATOORAH_CALLBACK_URL must be a public HTTPS URL (for example /payment/return).
- MYFATOORAH_ERROR_URL must be a public HTTPS URL (for example /payment/return).
```

## Test matrix

Automated rows were executed with `npm test` in `dealOnIt-main/`. Live rows
were **not executed** and are marked BLOCKED with the reason.

| # | Scenario | Expected result | Automated evidence | Automated result | Live sandbox result |
| --- | --- | --- | --- | --- | --- |
| 1 | Success paid webhook | Signature verified; `GetPaymentStatus` re-queried; payment `paid`; closure `closed`; listing `closed` once | `tests/myfatoorahSandboxMatrix.test.js` — "verified paid webhook closes once..." | PASS | **BLOCKED** — no API key / webhook secret / public webhook endpoint |
| 2 | Success browser return | `POST /api/payments/verify` re-queries provider; `paymentId` hint resolves stored payment; closes once; query `status=paid` ignored | `tests/myfatoorahSandboxMatrix.test.js` — "browser return verification..." and `tests/paymentRoutes.test.js` / `tests/paymentService.test.js` | PASS | **BLOCKED** — no API key / public callback URL / deployed frontend |
| 3 | Pending status | Payment stays `pending`; closure `awaiting_payment`; listing stays `approved`, commission unpaid | `tests/myfatoorahSandboxMatrix.test.js` — "pending, failed and canceled..." | PASS | **BLOCKED** — live provider unavailable |
| 4 | Failed payment | Payment `failed`; closure `payment_failed`; listing stays `approved`, commission unpaid; duplicate callback idempotent | `tests/myfatoorahSandboxMatrix.test.js` — "pending, failed and canceled..." | PASS | **BLOCKED** — live provider unavailable |
| 5 | Canceled payment | Payment `canceled`; closure `payment_canceled`; listing stays `approved`, commission unpaid; duplicate callback idempotent | `tests/myfatoorahSandboxMatrix.test.js` — "pending, failed and canceled..." | PASS | **BLOCKED** — live provider unavailable |
| 6 | Duplicate callbacks/webhooks | Paid duplicate returns `already_processed`; one closure, one paid payment, no second closing effect | `tests/myfatoorahSandboxMatrix.test.js`, `tests/paymentService.test.js`, `tests/paymentRoutes.test.js` | PASS | **BLOCKED** — live webhook delivery unavailable |
| 7 | Invalid signature | Rejected `401 INVALID_WEBHOOK_SIGNATURE`; zero provider calls; payment/closure/listing unchanged | `tests/myfatoorahSandboxMatrix.test.js`, `tests/paymentService.test.js`, `tests/paymentRoutes.test.js` | PASS | **BLOCKED** — live endpoint not deployed; local HMAC check covered with generated signatures |
| 8 | Wrong amount | Rejected `PAYMENT_AMOUNT_MISMATCH`; listing stays `approved`, payment stays `pending`, closure `awaiting_payment` | `tests/myfatoorahSandboxMatrix.test.js`, `tests/paymentService.test.js`, `tests/paymentRoutes.test.js` | PASS | **BLOCKED** — live provider unavailable |
| 9 | Wrong currency | Rejected `PAYMENT_CURRENCY_MISMATCH`; no closure/payment state change | `tests/myfatoorahSandboxMatrix.test.js`, `tests/paymentService.test.js`, `tests/paymentRoutes.test.js` | PASS | **BLOCKED** — live provider unavailable |
| 10 | Repeated attempts | After failed/canceled status, retry reuses committed commission snapshot, creates a new pending payment while listing stays active; later verified paid closes once | `tests/myfatoorahSandboxMatrix.test.js` — "pending, failed and canceled..." | PASS | **BLOCKED** — live provider unavailable |

Related readiness tests: `tests/myfatoorahReadiness.test.js` (3 tests) cover
the missing-credential report, configured sandbox report without secret
leakage, and public HTTPS URL/environment validation.

## Exact blockers to run the live sandbox matrix

1. Real MyFatoorah sandbox merchant account and API token
   (`MYFATOORAH_API_KEY`) for `https://apitest.myfatoorah.com`.
2. Webhook v2 secret key from the MyFatoorah portal
   (`MYFATOORAH_WEBHOOK_SECRET`), configured with the public HTTPS webhook URL
   `https://<backend-domain>/api/payments/myfatoorah/webhook`.
3. Public HTTPS frontend URL for `MYFATOORAH_CALLBACK_URL` and
   `MYFATOORAH_ERROR_URL` pointing to `https://<frontend-domain>/payment/return`
   (MyFatoorah rejects `localhost`).
4. Running backend and frontend deployed behind HTTPS, connected to MongoDB
   (`MONGO_URI`), with an active admin-configured SAR commission and an
   approved listing owned by a test user.
5. Valid sandbox test card/payment credentials from the MyFatoorah portal to
   complete the hosted checkout, plus ability to trigger/observe the portal
   webhook delivery.
6. For currency behavior: verify the sandbox account's operating currency.
   Per the official MyFatoorah documentation, the shared test portal operates
   in KWD and converts invoice values; production SAR behavior is enforced on
   the production Saudi portal. Do **not** relax the application's strict SAR
   amount/currency verification to make a KWD test portal pass. Use a Saudi
   SAR sandbox account or record the sandbox currency behavior as an
   environment limitation.

## Live execution procedure once unblocked

1. Set the backend environment variables above (never commit `.env`).
2. Confirm readiness: `node scripts/checkMyFatoorahReadiness.js` reports
   `live sandbox prerequisites: READY (not executed)` and exits 0.
3. Start backend/frontend over HTTPS (use a public tunnel if testing locally)
   and confirm Mongo indexes are created.
4. Log in as a listing owner, configure a positive SAR commission as admin,
   open an approved listing, choose close advertisement -> Yes, and complete
   or cancel/fail the hosted MyFatoorah checkout using sandbox test cards.
5. Record for each matrix row: timestamp, payment `internalReference`,
   provider `InvoiceId`/`PaymentId`, request/response status (without secrets),
   webhook event reference/outcome, and final listing/closure/payment state.
6. Verify duplicate webhook delivery, browser refresh on `/payment/:listingId`,
   direct navigation to `/payment/return?paymentId=...`, and a tampered/unsigned
   webhook request (`myfatoorah-signature` mismatch) all behave as expected.
7. Replace every **BLOCKED** entry in this document with the actual observed
   result. Never mark a live row PASS without executing it against the real
   sandbox.
