const CLICK_NAME = 'sentby_click';
const CLICK_COOKIE_SECONDS = 30 * 24 * 60 * 60;
const REPORT_TIMEOUT_MILLISECONDS = 8000;
const DEFAULT_API_URL = 'https://sentby.us';
// a click id is a short token of letters, digits, dashes and underscores. anything else is not from a share link
const CLICK_ID_PATTERN = /^[\w-]{1,200}$/;
const LOCAL_HOSTNAMES = ['localhost', '127.0.0.1', '[::1]'];

/** The answer of a report. A report never throws: a problem comes back as a failure with its reason. */
export type ReportResult = { status: 'success' } | { status: 'failure'; reason: string };

/** The answer of `checkConnection`. On success it names the brand that the key belongs to. */
export type CheckResult =
  { status: 'success'; brandName: string } | { status: 'failure'; reason: string };

type HeaderValue = string | string[] | undefined;

/** A Node request (Express, Fastify, plain http) or a fetch `Request` (Next.js, Hono, a worker). */
export type IncomingRequest =
  | { url?: string | undefined; headers: Record<string, HeaderValue> }
  | { url: string; headers: { get(name: string): string | null } };

/** A Node response, as Express and Connect pass it to a middleware. */
export type OutgoingResponse = {
  getHeader(name: string): number | string | string[] | undefined;
  setHeader(name: string, value: string | string[]): unknown;
};

export type SentbyOptions = {
  /** The sentby address. Default: the `SENTBY_URL` environment variable, then `https://sentby.us`. */
  apiUrl?: string | undefined;
  /** Your brand key. Default: the `SENTBY_BRAND_KEY` environment variable. Keep it on the server. */
  brandKey?: string | undefined;
  /**
   * Set this when your checkout runs on another subdomain than your store pages, for example
   * `.example.com` for `www.example.com` and `checkout.example.com`. Then both see the click id.
   */
  cookieDomain?: string | undefined;
};

export type OrderReport = {
  /** Your own id of the order. The same id reports a refund later, and a repeat of it is counted once. */
  orderId: string;
  /** What the buyer paid for the products after discounts, in cents, with no shipping and no tax. */
  amountCents: number;
  /** The click id, when you saved it yourself. Leave it out when you pass `request`. */
  clickId?: string | undefined;
  /** The buyer's request. The click id is read from its cookie. */
  request?: IncomingRequest | undefined;
  /** For a subscription: the same id on the first order and on each renewal. */
  subscriptionId?: string | undefined;
};

type FetchHeaders = { get(name: string): string | null };

function isFetchHeaders(headers: IncomingRequest['headers']): headers is FetchHeaders {
  return typeof headers.get === 'function';
}

function headerOf({ request, name }: { request: IncomingRequest; name: string }): string {
  if (isFetchHeaders(request.headers)) return request.headers.get(name) ?? '';
  const headerValue = request.headers[name];
  return Array.isArray(headerValue) ? headerValue.join('; ') : (headerValue ?? '');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function failure(reason: string): ReportResult {
  return { status: 'failure', reason };
}

function cleanClickId(value: string): string {
  return CLICK_ID_PATTERN.test(value) ? value : '';
}

function parseUrl({ url, base }: { url: string; base?: string }): URL | null {
  try {
    return new URL(url, base);
  } catch {
    return null;
  }
}

// workers and deno have no process. there the store passes the key to createSentby
function environmentValue(name: string): string | undefined {
  return typeof process === 'undefined' ? undefined : process.env[name];
}

// the brand key travels in each report, so the address must be https. a developer machine is the one exception
function apiUrlProblem(apiUrl: string): string | null {
  const parsedUrl = parseUrl({ url: apiUrl });
  if (!parsedUrl) return 'SENTBY_URL is not a full address, like https://sentby.us';
  const isLocal = LOCAL_HOSTNAMES.includes(parsedUrl.hostname);
  if (parsedUrl.protocol !== 'https:' && !(isLocal && parsedUrl.protocol === 'http:')) {
    return 'SENTBY_URL must start with https, so your brand key is never sent in the clear';
  }
  return null;
}

/** The click id that the store saved for this buyer, or an empty string. */
export function clickIdFrom(request: IncomingRequest): string {
  const clickCookie = headerOf({ request, name: 'cookie' })
    .split(';')
    .map((cookiePair) => cookiePair.trim())
    .find((cookiePair) => cookiePair.startsWith(`${CLICK_NAME}=`));
  if (!clickCookie) return '';
  try {
    return cleanClickId(decodeURIComponent(clickCookie.slice(CLICK_NAME.length + 1)));
  } catch {
    return '';
  }
}

// a hidden image or frame on another site must not be able to plant a click id
function isTopLevelPageVisit(request: IncomingRequest): boolean {
  const fetchDestination = headerOf({ request, name: 'sec-fetch-dest' });
  return fetchDestination === '' || fetchDestination === 'document';
}

function isSecureRequest(request: IncomingRequest): boolean {
  return (
    headerOf({ request, name: 'x-forwarded-proto' }).split(',')[0]?.trim() === 'https' ||
    (request.url ?? '').startsWith('https:')
  );
}

// a domain is letters, digits, dots and dashes. anything else must not reach a response header
const COOKIE_DOMAIN_PATTERN = /^\.?[a-z0-9-]+(\.[a-z0-9-]+)+$/i;

function buildClickCookie({
  request,
  cookieDomain,
}: {
  request: IncomingRequest;
  cookieDomain: string | undefined;
}): string | null {
  if (!isTopLevelPageVisit(request)) return null;
  const requestUrl = parseUrl({ url: request.url ?? '', base: 'http://localhost' });
  const clickId = cleanClickId(requestUrl?.searchParams.get(CLICK_NAME) ?? '');
  if (!clickId) return null;
  const domainPart =
    cookieDomain && COOKIE_DOMAIN_PATTERN.test(cookieDomain) ? `; Domain=${cookieDomain}` : '';
  const secureFlag = isSecureRequest(request) ? '; Secure' : '';
  return `${CLICK_NAME}=${encodeURIComponent(clickId)}; Path=/${domainPart}; Max-Age=${CLICK_COOKIE_SECONDS}; HttpOnly; SameSite=Lax${secureFlag}`;
}

/**
 * The `Set-Cookie` value for a page visit that arrives from a share link, or `null` for every other request.
 * The cookie keeps the click id for 30 days on every page of the store, so the buyer can look around and
 * come back before they buy.
 */
export function clickCookieFor(request: IncomingRequest): string | null {
  return buildClickCookie({ request, cookieDomain: undefined });
}

/**
 * The metadata for a Stripe Checkout Session, PaymentIntent or Subscription. It carries the click id, so the
 * webhook that hears about the payment can find it again.
 */
export function stripeMetadataFor(request: IncomingRequest): Record<string, string> {
  const clickId = clickIdFrom(request);
  return clickId ? { [CLICK_NAME]: clickId } : {};
}

type StripeOrder =
  | { kind: 'order'; orderId: string; amountCents: number; clickId: string; subscriptionId: string }
  | { kind: 'refund'; orderId: string }
  | { kind: 'ignored' };

// newer stripe api versions moved the subscription of an invoice under "parent"
function invoiceSubscriptionId(invoice: Record<string, unknown>): string {
  if (typeof invoice.subscription === 'string') return invoice.subscription;
  const parent = invoice.parent;
  const subscriptionDetails = isRecord(parent) ? parent.subscription_details : null;
  return isRecord(subscriptionDetails) ? textOf(subscriptionDetails.subscription) : '';
}

/**
 * Reads a Stripe event into the order or the refund that it stands for. `reportStripeEvent` uses it, and you
 * need it only to look at an event yourself. One payment can send several events. Each event type maps to
 * one order id, so no payment counts twice: a Checkout Session and its PaymentIntent share one id.
 */
export function stripeOrderFrom(stripeEvent: unknown): StripeOrder {
  const eventData = isRecord(stripeEvent) ? stripeEvent.data : null;
  const eventObject = isRecord(eventData) ? eventData.object : null;
  if (!isRecord(stripeEvent) || !isRecord(eventObject)) return { kind: 'ignored' };
  const metadata = isRecord(eventObject.metadata) ? eventObject.metadata : {};
  const clickId = textOf(metadata[CLICK_NAME]);
  const objectId = textOf(eventObject.id);

  switch (stripeEvent.type) {
    case 'checkout.session.completed': {
      const amountCents = eventObject.amount_total;
      if (eventObject.payment_status === 'unpaid' || typeof amountCents !== 'number') {
        return { kind: 'ignored' };
      }
      return {
        kind: 'order',
        orderId: textOf(eventObject.payment_intent) || textOf(eventObject.invoice) || objectId,
        amountCents,
        clickId: clickId || textOf(eventObject.client_reference_id),
        subscriptionId: textOf(eventObject.subscription),
      };
    }
    case 'payment_intent.succeeded': {
      const amountCents = eventObject.amount_received;
      // a payment intent with no click id belongs to a checkout session or an invoice, which report it
      if (!clickId || typeof amountCents !== 'number') return { kind: 'ignored' };
      return { kind: 'order', orderId: objectId, amountCents, clickId, subscriptionId: '' };
    }
    case 'invoice.paid': {
      const amountCents = eventObject.amount_paid;
      const subscriptionId = invoiceSubscriptionId(eventObject);
      if (
        eventObject.billing_reason !== 'subscription_cycle' ||
        !subscriptionId ||
        typeof amountCents !== 'number' ||
        amountCents <= 0
      ) {
        return { kind: 'ignored' };
      }
      return { kind: 'order', orderId: objectId, amountCents, clickId: '', subscriptionId };
    }
    case 'charge.refunded': {
      const orderId = textOf(eventObject.payment_intent);
      return eventObject.refunded === true && orderId
        ? { kind: 'refund', orderId }
        : { kind: 'ignored' };
    }
    default:
      return { kind: 'ignored' };
  }
}

/**
 * Makes the sentby client for your store. Call it once when the server starts.
 *
 * @example
 * const sentby = createSentby();
 * app.use(sentby.capture());
 * await sentby.reportOrder({ request, orderId, amountCents });
 */
export function createSentby(options: SentbyOptions = {}) {
  const apiUrl = (options.apiUrl || environmentValue('SENTBY_URL') || DEFAULT_API_URL).replace(
    /\/+$/,
    '',
  );
  const brandKey = options.brandKey ?? environmentValue('SENTBY_BRAND_KEY') ?? '';
  const addressProblem = apiUrlProblem(apiUrl);

  type Answer =
    { status: 'success'; json: Record<string, unknown> } | { status: 'failure'; reason: string };

  // a request never throws, so a problem on our side cannot break the store's checkout
  async function request({ path, body }: { path: string; body?: object }): Promise<Answer> {
    if (addressProblem) return { status: 'failure', reason: addressProblem };
    if (!brandKey) {
      return {
        status: 'failure',
        reason: 'set the SENTBY_BRAND_KEY environment variable, or pass brandKey',
      };
    }
    try {
      const sentbyResponse = await fetch(`${apiUrl}${path}`, {
        method: body ? 'POST' : 'GET',
        headers: {
          Authorization: `Bearer ${brandKey}`,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        // the brand key goes to the sentby address and nowhere else
        redirect: 'error',
        signal: AbortSignal.timeout(REPORT_TIMEOUT_MILLISECONDS),
      });
      const answer: unknown = await sentbyResponse.json().catch(() => null);
      const json = isRecord(answer) ? answer : {};
      if (sentbyResponse.ok) return { status: 'success', json };
      return {
        status: 'failure',
        reason: textOf(json.reason) || `sentby answered with http ${sentbyResponse.status}`,
      };
    } catch (error) {
      return {
        status: 'failure',
        reason: error instanceof Error ? error.message : 'the request did not reach sentby',
      };
    }
  }

  async function send({ path, body }: { path: string; body: object }): Promise<ReportResult> {
    const answer = await request({ path, body });
    return answer.status === 'success' ? { status: 'success' } : failure(answer.reason);
  }

  /** Proves the brand key and the way to sentby, with no order. Run it once after the setup. */
  async function checkConnection(): Promise<CheckResult> {
    const answer = await request({ path: '/api/v1/conversions/check' });
    if (answer.status === 'failure') return answer;
    return { status: 'success', brandName: textOf(answer.json.brandName) };
  }

  /** Reports a paid order. Call it after the payment succeeds. */
  function reportOrder(order: OrderReport): Promise<ReportResult> {
    return send({
      path: '/api/v1/conversions',
      body: {
        clickId: order.clickId ?? (order.request ? clickIdFrom(order.request) : ''),
        orderId: order.orderId,
        amountCents: order.amountCents,
        subscriptionId: order.subscriptionId ?? '',
      },
    });
  }

  /** Reports that a whole order was refunded or cancelled. The reward of that order is taken back. */
  function reportRefund({ orderId }: { orderId: string }): Promise<ReportResult> {
    return send({ path: '/api/v1/conversions/refund', body: { orderId } });
  }

  /** The same as the `clickCookieFor` of the package, with the `cookieDomain` of this client. */
  function clickCookieForStore(request: IncomingRequest): string | null {
    return buildClickCookie({ request, cookieDomain: options.cookieDomain });
  }

  return {
    clickIdFrom,
    clickCookieFor: clickCookieForStore,
    stripeMetadataFor,
    reportOrder,
    reportRefund,
    checkConnection,

    /** Express and Connect middleware. It saves the click id of a share link as a cookie. */
    capture() {
      return (request: IncomingRequest, response: OutgoingResponse, next: () => void): void => {
        const clickCookie = clickCookieForStore(request);
        if (clickCookie) {
          const existingCookies = response.getHeader('Set-Cookie');
          const keptCookies =
            existingCookies === undefined
              ? []
              : Array.isArray(existingCookies)
                ? existingCookies
                : [String(existingCookies)];
          response.setHeader('Set-Cookie', [...keptCookies, clickCookie]);
        }
        next();
      };
    },

    /**
     * Reports the sale or the refund in a Stripe event, and ignores every other event. Call it from your
     * webhook handler, after the signature check.
     */
    reportStripeEvent(stripeEvent: unknown): Promise<ReportResult> {
      const stripeOrder = stripeOrderFrom(stripeEvent);
      switch (stripeOrder.kind) {
        case 'order':
          return reportOrder(stripeOrder);
        case 'refund':
          return reportRefund({ orderId: stripeOrder.orderId });
        case 'ignored':
          return Promise.resolve({ status: 'success' });
        default: {
          const unhandled: never = stripeOrder;
          throw new Error(`unhandled stripe order: ${JSON.stringify(unhandled)}`);
        }
      }
    },
  };
}

/** The client that `createSentby` makes. */
export type Sentby = ReturnType<typeof createSentby>;
