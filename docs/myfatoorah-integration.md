# MyFatoorah Saudi Arabia – Architecture and Configuration (H01)

Last verified against the official MyFatoorah docs on 2026-12-20:
- SendPayment: https://docs.myfatoorah.com/docs/send-payment
- GetPaymentStatus: https://docs.myfatoorah.com/docs/get-payment-status
- Webhook v2: https://docs.myfatoorah.com/docs/webhook-v2
- Webhook signature: https://docs.myfatoorah.com/docs/webhook-signature
- Payment status data model: https://docs.myfatoorah.com/docs/webhook-v2-payment-status-data-model
- Webhook information: https://docs.myfatoorah.com/docs/webhook-information

MyFatoorah is the only supported payment provider. No alternative gateway or
client-side confirmation is permitted.

## Environments and base URLs

| Environment | API base URL | Host |
| --- | --- | --- |
| `sandbox` | `https://apitest.myfatoorah.com` | `apitest.myfatoorah.com` |
| `production` | `https://api-sa.myfatoorah.com` | `api-sa.myfatoorah.com` |

The server derives the base URL from `MYFATOORAH_ENVIRONMENT` when
`MYFATOORAH_API_URL` is omitted, and rejects a URL whose host does not match
the declared environment. Only HTTPS URLs are accepted.

## Endpoints used

| Purpose | Method | Path |
| --- | --- | --- |
| Create hosted invoice / payment link | POST | `/v2/SendPayment` |
| Retrieve invoice/payment status | POST | `/v2/GetPaymentStatus` |

Both endpoints require `Authorization: Bearer <MYFATOORAH_API_KEY>` and JSON
bodies.

### SendPayment request fields used

- `InvoiceValue`: amount as a decimal number in major units (SAR).
- `CustomerName`: payer/listing owner display name.
- `NotificationOption`: `LNK` (return the invoice link in the response only;
  no provider email/SMS is sent by us).
- `DisplayCurrencyIso`: `SAR`.
- `CallBackUrl`, `ErrorUrl`: public HTTPS frontend result URLs (for example
  `https://<frontend-domain>/payment/return`); `localhost` is rejected by
  MyFatoorah.
- `CustomerReference`: our unique `internalReference` for reconciliation.
- `Language`: `AR` or `EN` for the hosted checkout page.
- `UserDefinedField`: our internal payment reference.
- `WebhookUrl`: optional override; by default the webhook configured in the
  MyFatoorah portal is used.

Response `Data` contains `InvoiceId` and `InvoiceURL` (hosted checkout link).

### GetPaymentStatus request fields

- `Key`: `InvoiceId` value (or `PaymentId` returned on the callback).
- `KeyType`: `InvoiceId` or `PaymentId`.

Response `Data` includes `InvoiceId`, `InvoiceStatus`
(`Pending` / `Paid` / `Canceled`), `InvoiceValue`, and
`InvoiceTransactions[]` with `PaymentId`, `TransactionStatus`, `ErrorCode`,
and `PaidCurrency` / `PaidCurrencyValue`. We always re-query the provider
server-to-server before treating a payment as paid.

### Webhook v2

Event payload shape: `{ Event: { Code: 1, Name: "PAYMENT_STATUS_CHANGED",
CountryIsoCode, CreationDate, Reference }, Data: { Invoice, Transaction,
Customer, Amount, Suppliers } }`.

Payment events use `Event.Code === 1` /
`Event.Name === "PAYMENT_STATUS_CHANGED"`. Relevant data fields:
`Data.Invoice.Id`, `Data.Invoice.Status` (`PAID` / `PENDING`),
`Data.Transaction.Status` (`SUCCESS` / `FAILED` / `AUTHORIZE` / `CANCELED`),
`Data.Transaction.PaymentId`, `Data.Amount.BaseCurrency`,
`Data.Amount.ValueInBaseCurrency`.

Signature verification (per docs):
1. Build the canonical string for the event type, ordered as documented.
   For payment status changes:
   `Invoice.Id=...,Invoice.Status=...,Transaction.Status=...,Transaction.PaymentId=...,Invoice.ExternalIdentifier=...`
   (replace `null`/missing values with an empty string).
2. HMAC-SHA-256 over the UTF-8 string with `MYFATOORAH_WEBHOOK_SECRET`.
3. Base64-encode the digest and compare (constant-time) with the
   `myfatoorah-signature` header.
4. Reject the event when the secret is missing or the signature mismatches.
   Then re-query GetPaymentStatus and check amount, currency, and references
   before finalizing anything.

Note: Webhook v2 requires an HTTPS endpoint with a valid certificate and a
secret key; `MYFATOORAH_WEBHOOK_SECRET` has no fallback value.

## Backend endpoints (H04)

The backend exposes two distinct verification entry points; neither trusts a
client or webhook status value as payment proof:

| Endpoint | Auth | Purpose |
| --- | --- | --- |
| `POST /api/payments/myfatoorah/webhook` | `myfatoorah-signature` HMAC header | Receive signed MyFatoorah webhook v2 events and re-query payment status server-to-server. |
| `POST /api/payments/verify` | Bearer JWT (payment owner or admin) | Verify a payment after browser return or on result-page refresh. |

`POST /api/payments/verify` accepts only lookup hints in JSON:
`listingId`, `paymentId` (provider payment id returned to the browser), and/or
`invoiceId`. Client-supplied `status`, `amountMinor`, `currency` and other
state fields are ignored. The backend authorizes the resolved payment against
the authenticated user (or admin), re-queries `GetPaymentStatus`, validates
the provider result, and returns the serialized `closure`, `payment` and
listing summary.

Webhook processing order:

1. Resolve server config; a missing API key/configuration or missing
   `MYFATOORAH_WEBHOOK_SECRET` fails closed (`503 WEBHOOK_NOT_CONFIGURED`).
2. Rebuild the documented canonical string from the event data and verify the
   `myfatoorah-signature` HMAC-SHA256 (base64, constant-time). Missing or
   mismatched signatures return `401 INVALID_WEBHOOK_SIGNATURE` before any
   provider call or state change.
3. Handle only `Event.Code === 1` / `Event.Name === "PAYMENT_STATUS_CHANGED"`.
   Other validly signed event types are acknowledged (`200`, `ignored: true`,
   `reason: "unsupported_event"`). Payloads without an `Event` object return
   `400 INVALID_WEBHOOK_EVENT`. Verified events that do not map to a stored
   payment are acknowledged (`ignored: true`, `reason: "unknown_payment"`)
   without querying the provider or mutating state.
4. Ignore the status values inside the webhook payload and call
   `GetPaymentStatus` using the stored payment identifiers. Amount,
   currency (SAR), invoice id, payment id and customer reference must match
   the stored payment or the event is rejected without closing anything.
5. Apply transitions through `closureService.applyProviderStatus`: paid
   closes the closure and listing atomically once; duplicates return
   `already_processed` idempotently; pending, failed, canceled and expired
   statuses keep the listing active and the commission unpaid. Webhook audit
   fields (`webhookEventReference`, `webhookReceivedAt`) are stored on the
   payment.

The global API rate limiter skips the webhook route so provider callbacks are
not throttled by browser API limits.

### Browser return flow

Configure `MYFATOORAH_CALLBACK_URL` and `MYFATOORAH_ERROR_URL` as
`https://<frontend-domain>/payment/return`. MyFatoorah redirects the payer
back with a `paymentId` query parameter. The protected `/payment/return`
frontend page extracts only `paymentId`/`invoiceId` hints, calls
`POST /api/payments/verify`, and then navigates to `/payment/:listingId`.
Query parameters such as `status=paid` are ignored. The payment result page
also calls `POST /api/payments/verify` on load and refresh whenever a payment
record exists, showing the last backend-confirmed state if provider
verification is temporarily unavailable. Only a successful backend
verification can mark a payment paid or close a listing.

## Amounts and currency

- Our stored amount is always `amountMinor` (positive integer halalas) with
  `currency: "SAR"`.
- `InvoiceValue` is sent as `amountMinor / 100` with two decimal places.
- Every payment must match the expected SAR amount and currency returned by
  GetPaymentStatus before a listing is closed.
- Sandbox caveat from the official docs: the shared test portal operates in
  KWD and converts invoice values. Sandbox verification must account for the
  sandbox account currency; production SAR behavior is enforced on the
  production portal.

## Environment variables

| Variable | Required | Description |
| --- | --- | --- |
| `MYFATOORAH_ENVIRONMENT` | no (default `sandbox`) | `sandbox` or `production`; must match the API URL host. |
| `MYFATOORAH_API_URL` | recommended | HTTPS base URL; defaults from the environment. |
| `MYFATOORAH_API_KEY` | yes | Secret API token; missing key fails closed. |
| `MYFATOORAH_WEBHOOK_SECRET` | yes for webhooks | Portal webhook secret key (v2). |
| `MYFATOORAH_CALLBACK_URL` | recommended | Public HTTPS return URL after payment. |
| `MYFATOORAH_ERROR_URL` | recommended | Public HTTPS return URL after failure/cancel. |
| `MYFATOORAH_TIMEOUT_MS` | no (default `20000`) | Provider request timeout, clamped 1s–120s. |

Secrets are read only on the backend (`config/myfatoorah.js`) and are never
prefixed with `VITE_` or returned to the frontend.

## Failure behavior

- Missing/invalid config produces `MyFatoorahConfigurationError` with code
  `MYFATOORAH_NOT_CONFIGURED`, and payment creation fails without recording a
  fake success.
- No payment is ever marked paid from frontend query parameters/redirects.
- Only backend verification (webhook signature + server-to-server status
  query) can finalize a paid closure.
