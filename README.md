# pix-digital-store

A small store that sells digital files and gets paid with Pix, Brazil's instant payment. The buyer picks a file, types an e-mail, pays the Pix code with any banking app, and a few seconds later gets an e-mail with a download link. The link expires after 72 hours and works for 5 downloads.

The interesting part is everything around the payment that usually goes wrong in a real shop: the bank notifying the same payment twice, someone paying the wrong amount, the e-mail service being down at the moment of the sale, a payment that arrives after the code expired, and a download link passed around in a group chat.

**It runs with no accounts and no keys.** In mock mode the Pix codes are generated locally, a "bank simulator" panel plays the role of the payment provider (it signs a notification and calls the real webhook), and the e-mails show up in a simulated inbox on the page.

![The store](docs/store-desktop.png)

The products, the store and the buyers are fictional.

## Try it

```bash
npm install
npm start
# open http://localhost:3000
```

Requires Node 24 (it runs the TypeScript directly, no build step). Buy any file, then use the panel on the right: pay the wrong amount first, then pay, then send the same notification again, and watch the log.

```bash
npm test          # 18 tests, under a second, no network
npm run typecheck
```

| Pix code to pay | Paid, e-mail delivered |
|---|---|
| ![Pix code on a phone](docs/pix-mobile.png) | ![Payment confirmed, the simulated inbox and the backstage log](docs/paid-desktop.png) |

## From click to download

```mermaid
flowchart TD
    A[Buyer picks a file<br/>and types an e-mail] --> B[POST /api/orders]
    B --> C[Create the order with a random txid<br/>and a Pix code for the exact price]
    C --> D[Page shows the QR code<br/>and the copy-paste code]
    D --> E[Buyer pays in the banking app]
    E --> F[Provider calls POST /webhooks/pix]
    F --> G{Signature matches<br/>the shared secret?}
    G -- no --> X[401, nothing changes]
    G -- yes --> H{Seen this event id<br/>before?}
    H -- yes --> Y[200 'duplicate', nothing changes]
    H -- no --> I{Amount equals<br/>the charge?}
    I -- no --> Z[200 'amount_mismatch'<br/>kept for a person to review]
    I -- yes --> J[One transaction:<br/>order paid + delivery e-mail queued]
    J --> K[Worker reads the queue<br/>every 2 seconds]
    K --> L{E-mail service<br/>answered?}
    L -- no --> M[Try again later:<br/>30 s, 1 min, 2 min... up to 1 h]
    M --> K
    L -- yes --> N[E-mail with a signed link]
    N --> O[GET /download/:token]
    O --> P{Signature ok, not expired,<br/>under 5 downloads?}
    P -- yes --> Q[File]
    P -- no --> R[410 or 403]
```

## Decisions and trade-offs

**The order is marked paid and the e-mail is queued in the same database transaction.** This is the "transactional outbox" pattern. The alternative, sending the e-mail right inside the webhook, fails in an ugly way: if the e-mail service is slow or down, either the webhook fails and the bank keeps retrying, or the order says "paid" and nobody ever gets the file. With the outbox, the payment is recorded once, and delivery is a separate job that can be retried for as long as it takes. The cost is a few seconds of delay and a worker loop.

**A repeated notification is recognised by one insert.** Payment providers retry webhooks until they get a 200, so the same payment can arrive two or three times. Each notification has an event id; the `payment_events` table uses it as the primary key, and `insert or ignore` either records it or tells us we already have it. There is no "check, then write" window for two requests to slip through.

**Business rejections still answer 200.** A wrong amount or an unknown txid won't be fixed by sending the notification again, so the webhook answers 200 with the reason in the body and the provider stops retrying. Only a bad signature or a broken payload is an error status.

**The wrong amount does not release the file.** It goes to a `mismatches` table for a person to look at. Paying R$ 1,00 for a R$ 47,00 file must not be a trick that works.

**A payment after the code expired is still delivered.** The money arrived; refusing it means a manual refund and an annoyed buyer. Expiry only stops showing the QR code on the page.

**Download links carry their own proof.** The link is `orderId + expiry`, signed with HMAC. There is no table of links to store or clean up, and rotating the secret cancels every link at once. The download counter is a single conditional `update ... where downloads < 5`, so two clicks at the same moment can't both get past the limit.

**The e-mail retry uses the same idempotency key.** If our call to the e-mail service times out after it actually sent the message, the retry carries the same `Idempotency-Key` (`delivery/<orderId>`) and the service sends nothing new. The buyer gets one e-mail, not three.

**SQLite, one process.** For a small shop this is enough and the whole store is one file to back up. The worker runs on a timer in the same process. To grow, the outbox table moves to Postgres as is, and the worker becomes a separate process that claims rows with `for update skip locked`.

## Going live

1. **Pix provider.** Pick one that issues charges with a txid and notifies by webhook (Efí, Mercado Pago, Asaas, or a bank's own Pix API). Change `src/pix/charges.ts` to call its "create charge" endpoint, and `src/pix/webhook.ts` to its payload and signature scheme. The order logic doesn't change.
2. **E-mail.** Set `RESEND_API_KEY` and `MAIL_FROM` (a domain verified in Resend). Mock mode turns off by itself when the key is present.
3. **Secrets.** Set `WEBHOOK_SECRET` and `DOWNLOAD_SECRET` to long random values, and `PUBLIC_URL` to the address buyers will see.
4. **Run it.** `docker build -t pix-store . && docker run -p 3000:3000 -v store-data:/app/data --env-file .env pix-store`, behind HTTPS.

| Variable | Default | What it does |
|---|---|---|
| `PIX_KEY`, `MERCHANT_NAME`, `MERCHANT_CITY` | example values | Go into the Pix code |
| `CHARGE_MINUTES` | 30 | How long a Pix code is shown |
| `DOWNLOAD_HOURS`, `DOWNLOAD_LIMIT` | 72, 5 | Link lifetime and download count |
| `WEBHOOK_SECRET`, `DOWNLOAD_SECRET` | dev values | HMAC secrets, change them |
| `RESEND_API_KEY`, `MAIL_FROM` | unset | Real e-mail; without them, mock mode |

## Project layout

```
src/
  pix/brcode.ts        Pix copy-paste code: EMV fields + CRC16
  pix/charges.ts       txid + code for one order
  pix/webhook.ts       payload schema and HMAC signature check
  store.ts             SQLite: orders, payment events, outbox, mismatches
  delivery/worker.ts   reads the outbox, sends, retries with backoff
  delivery/mailer.ts   in-memory mailer and Resend
  delivery/link.ts     signed, expiring download links
  server.ts            HTTP routes (Hono) and the mock-only simulator routes
public/index.html      the store page, bank simulator and inbox
files/                 the fictional products
test/                  node:test, no network
```

## Tests

18 tests with `node:test`, all in memory: the BR Code fields and checksum (including the standard CRC check value), a bad signature changing nothing, a repeated notification producing one e-mail, a wrong amount not releasing the file, expiry and late payment, the e-mail service failing twice and then succeeding with backoff, giving up after the last attempt, tampered and expired links, and the download limit.

## License

[MIT](LICENSE).
