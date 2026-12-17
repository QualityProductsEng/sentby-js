# sentby

The official package for [sentby](https://sentby.us). It tells sentby which orders on your store came from a promoter's share link, so the promoter gets the reward and you pay only for those sales.

- No dependencies. One small file.
- Works with `import` and with `require`, on Node 18 or later, Bun, and fetch-style servers such as Next.js, Hono, and Cloudflare Workers.
- A report never throws, so it cannot break your checkout.

On Shopify or WooCommerce? You do not need this package. Use the sentby app or plugin from your [setup page](https://sentby.us/connect).

## Install

```
npm install sentby
```

`pnpm add sentby`, `yarn add sentby`, and `bun add sentby` work the same way.

## Set up in three steps

**1. Add your brand key.** Copy it from your sentby brand page and set it on your server. Keep it secret: never put it in browser code or in your repository.

```
SENTBY_BRAND_KEY=sentby_brand_...
```

**2. Save the click id.** A share link sends the buyer to your store with a click id in the address (`?sentby_click=...`). Save it as a cookie on the page visit.

**3. Report each paid order.** After a payment succeeds, tell sentby the order id and the amount.

```js
import { createSentby } from 'sentby';

const sentby = createSentby();
```

With `require`:

```js
const { createSentby } = require('sentby');

const sentby = createSentby();
```

## Express

```js
app.use(sentby.capture());

// after the payment succeeds
await sentby.reportOrder({ request, orderId, amountCents });
```

## Next.js, Hono, and other fetch-style servers

```js
// in the middleware or the page handler
const clickCookie = sentby.clickCookieFor(request);
if (clickCookie) response.headers.append('Set-Cookie', clickCookie);

// after the payment succeeds
await sentby.reportOrder({ request, orderId, amountCents });
```

## Cloudflare Workers

A worker has no `process.env`, so pass the key from the worker's own settings:

```js
const sentby = createSentby({ brandKey: env.SENTBY_BRAND_KEY });
```

The rest is the same as for other fetch-style servers.

## Stripe

The payment succeeds in a webhook, where the buyer's cookie is not available. So put the click id on the payment when you create it, and pass each event to sentby.

```js
// when you create the Checkout Session, PaymentIntent, or Subscription
const session = await stripe.checkout.sessions.create({
  // ...
  metadata: sentby.stripeMetadataFor(request),
});

// in your webhook handler, after stripe.webhooks.constructEvent
await sentby.reportStripeEvent(event);
```

`reportStripeEvent` reads these events and ignores every other one:

| Event                        | What sentby records                                 |
| ---------------------------- | --------------------------------------------------- |
| `checkout.session.completed` | a sale                                              |
| `payment_intent.succeeded`   | a sale, when the PaymentIntent carries the click id |
| `invoice.paid`               | a subscription renewal                              |
| `charge.refunded`            | a full refund                                       |

One payment is never counted twice. A Checkout Session and its PaymentIntent share one order id.

## Refunds and subscriptions

```js
await sentby.reportRefund({ orderId });

// a subscription: send the same subscriptionId with the first order and with each renewal
await sentby.reportOrder({ request, orderId, amountCents, subscriptionId });
```

## Errors

A report never throws, so a problem on the sentby side cannot break your checkout. Each call answers `{ status: 'success' }` or `{ status: 'failure', reason }`. Log the reason.

## Check your setup

```js
console.log(await sentby.checkConnection());
// { status: 'success', brandName: 'Your brand' }
```

It proves your brand key and the way to sentby, and it makes no order.

## Test

Start a tracking test on your brand page and open the test link. Place one test order. The page shows that tracking works when the order arrives with the test click id.

## What this package sends, and what it does not

It makes one kind of request: a report to `https://sentby.us`, sent from your server with your brand key.

- **A paid order:** the click id, your order id, the amount in cents, and a subscription id when you pass one.
- **A refund:** your order id.

It sends no names, no email addresses, no card details, and no addresses of buyers. It reads no files, runs no install scripts, and loads no other packages.

Two rules protect your brand key:

- It is sent only over https. A plain http address is refused, except `localhost` on your own machine.
- It is never sent on to another address. A redirect stops the report.

The one cookie it sets, `sentby_click`, holds the click id of the share link for 30 days, on every page of your store. So a buyer can look around, leave, and come back before they buy, and the sale still counts. It is `HttpOnly` and `SameSite=Lax`, and it is set only on a top-level page visit, so another site cannot plant it.

## Other languages

No Node server? Two plain web requests do the same job. The steps are at [sentby.us/setup-for-agents.txt](https://sentby.us/setup-for-agents.txt), written so a coding agent can follow them as they are.

## Options

`createSentby({ brandKey, cookieDomain, apiUrl })`

- `brandKey`: your brand key. Default: the `SENTBY_BRAND_KEY` environment variable.
- `cookieDomain`: set it when your checkout runs on another subdomain than your store pages, for example `.example.com`. Then both see the click id.
- `apiUrl`: the sentby address. Default: the `SENTBY_URL` environment variable, then `https://sentby.us`. You need it only for a test site.

## Source and problems

The code is at [github.com/QualityProductsEng/sentby-js](https://github.com/QualityProductsEng/sentby-js). It is one file, so you can read all of it before you install it. Report a problem there as an issue.

## License

MIT
