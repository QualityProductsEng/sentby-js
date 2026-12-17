import { afterEach, describe, expect, it, vi } from 'vitest';
import { clickCookieFor, clickIdFrom, createSentby, stripeOrderFrom } from '../index.ts';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('clickCookieFor', () => {
  it('saves the click id of a page visit', () => {
    const clickCookie = clickCookieFor({ url: '/item?sentby_click=clk_1', headers: {} });
    expect(clickCookie).toBe('sentby_click=clk_1; Path=/; Max-Age=2592000; HttpOnly; SameSite=Lax');
  });

  it('adds Secure behind an https proxy', () => {
    const clickCookie = clickCookieFor({
      url: '/?sentby_click=clk_1',
      headers: { 'x-forwarded-proto': 'https' },
    });
    expect(clickCookie).toMatch(/; Secure$/);
  });

  it('ignores a request that is not a page visit', () => {
    const clickCookie = clickCookieFor({
      url: '/pixel.png?sentby_click=clk_1',
      headers: { 'sec-fetch-dest': 'image' },
    });
    expect(clickCookie).toBeNull();
  });

  it('ignores a visit with no click id', () => {
    expect(clickCookieFor({ url: '/item', headers: {} })).toBeNull();
  });
});

describe('clickIdFrom', () => {
  it('reads a node request', () => {
    expect(clickIdFrom({ headers: { cookie: 'theme=dark; sentby_click=clk%5F2' } })).toBe('clk_2');
  });

  it('reads a fetch request', () => {
    const request = new Request('https://shop.example/', {
      headers: { cookie: 'sentby_click=clk_3' },
    });
    expect(clickIdFrom(request)).toBe('clk_3');
  });

  it('answers an empty string with no cookie', () => {
    expect(clickIdFrom({ headers: {} })).toBe('');
  });
});

describe('stripeOrderFrom', () => {
  it('reads a paid checkout session', () => {
    const stripeOrder = stripeOrderFrom({
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_1',
          payment_intent: 'pi_1',
          payment_status: 'paid',
          amount_total: 3000,
          metadata: { sentby_click: 'clk_1' },
          subscription: null,
        },
      },
    });
    expect(stripeOrder).toEqual({
      kind: 'order',
      orderId: 'pi_1',
      amountCents: 3000,
      clickId: 'clk_1',
      subscriptionId: '',
    });
  });

  it('takes the click id of a payment link from client_reference_id', () => {
    const stripeOrder = stripeOrderFrom({
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_2',
          payment_intent: 'pi_2',
          amount_total: 1800,
          client_reference_id: 'clk_9',
        },
      },
    });
    expect(stripeOrder).toMatchObject({ kind: 'order', clickId: 'clk_9' });
  });

  it('skips a payment intent with no click id, so a checkout payment counts once', () => {
    const stripeOrder = stripeOrderFrom({
      type: 'payment_intent.succeeded',
      data: { object: { id: 'pi_1', amount_received: 3000, metadata: {} } },
    });
    expect(stripeOrder).toEqual({ kind: 'ignored' });
  });

  it('reads a subscription renewal', () => {
    const stripeOrder = stripeOrderFrom({
      type: 'invoice.paid',
      data: {
        object: {
          id: 'in_2',
          amount_paid: 1500,
          billing_reason: 'subscription_cycle',
          parent: { subscription_details: { subscription: 'sub_1' } },
        },
      },
    });
    expect(stripeOrder).toEqual({
      kind: 'order',
      orderId: 'in_2',
      amountCents: 1500,
      clickId: '',
      subscriptionId: 'sub_1',
    });
  });

  it('reads a full refund', () => {
    const stripeOrder = stripeOrderFrom({
      type: 'charge.refunded',
      data: { object: { id: 'ch_1', payment_intent: 'pi_1', refunded: true } },
    });
    expect(stripeOrder).toEqual({ kind: 'refund', orderId: 'pi_1' });
  });

  it('ignores other events', () => {
    expect(stripeOrderFrom({ type: 'customer.created', data: { object: {} } })).toEqual({
      kind: 'ignored',
    });
  });
});

describe('reportOrder', () => {
  it('sends the order with the saved click id', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(Response.json({ status: 'success' })));
    vi.stubGlobal('fetch', fetchMock);
    const sentby = createSentby({ apiUrl: 'https://sentby.example/', brandKey: 'sentby_brand_1' });
    const reportResult = await sentby.reportOrder({
      request: { headers: { cookie: 'sentby_click=clk_1' } },
      orderId: 'A-1',
      amountCents: 3000,
    });
    expect(reportResult).toEqual({ status: 'success' });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://sentby.example/api/v1/conversions',
      expect.objectContaining({
        body: JSON.stringify({
          clickId: 'clk_1',
          orderId: 'A-1',
          amountCents: 3000,
          subscriptionId: '',
        }),
      }),
    );
  });

  it('answers a failure and does not throw when sentby is down', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('connection refused'))),
    );
    const sentby = createSentby({ apiUrl: 'https://sentby.example', brandKey: 'sentby_brand_1' });
    const reportResult = await sentby.reportOrder({ orderId: 'A-1', amountCents: 3000 });
    expect(reportResult).toEqual({ status: 'failure', reason: 'connection refused' });
  });

  it('names the missing key', async () => {
    const sentby = createSentby({ apiUrl: 'https://sentby.example', brandKey: '' });
    const reportResult = await sentby.reportOrder({ orderId: 'A-1', amountCents: 3000 });
    expect(reportResult).toEqual({
      status: 'failure',
      reason: 'set the SENTBY_BRAND_KEY environment variable, or pass brandKey',
    });
  });

  it('reports to sentby.us when no address is set', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(Response.json({ status: 'success' })));
    vi.stubGlobal('fetch', fetchMock);
    vi.stubEnv('SENTBY_URL', '');

    await createSentby({ brandKey: 'sentby_brand_1' }).reportRefund({ orderId: 'A-1' });

    expect(fetchMock).toHaveBeenCalledWith(
      'https://sentby.us/api/v1/conversions/refund',
      expect.objectContaining({ redirect: 'error' }),
    );
  });

  it('never sends the brand key to an address that is not https', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(Response.json({ status: 'success' })));
    vi.stubGlobal('fetch', fetchMock);
    const sentby = createSentby({ apiUrl: 'http://sentby.example', brandKey: 'sentby_brand_1' });

    const reportResult = await sentby.reportOrder({ orderId: 'A-1', amountCents: 3000 });

    expect(reportResult.status).toBe('failure');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('takes a plain http address on the developer machine', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(Response.json({ status: 'success' })));
    vi.stubGlobal('fetch', fetchMock);
    const sentby = createSentby({ apiUrl: 'http://localhost:4400', brandKey: 'sentby_brand_1' });

    expect(await sentby.reportOrder({ orderId: 'A-1', amountCents: 3000 })).toEqual({
      status: 'success',
    });
  });

  it('works where there is no process, like a worker', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(Response.json({ status: 'success' })));
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('process', undefined);

    const sentby = createSentby({ brandKey: 'sentby_brand_1' });

    expect(await sentby.reportRefund({ orderId: 'A-1' })).toEqual({ status: 'success' });
  });
});

describe('a store with its checkout on another subdomain', () => {
  it('saves the click id for every subdomain', () => {
    const sentby = createSentby({ brandKey: 'sentby_brand_1', cookieDomain: '.shop.example' });

    expect(sentby.clickCookieFor({ url: '/?sentby_click=clk_1', headers: {} })).toBe(
      'sentby_click=clk_1; Path=/; Domain=.shop.example; Max-Age=2592000; HttpOnly; SameSite=Lax',
    );
  });

  it('leaves out a domain that could break out of the cookie', () => {
    const sentby = createSentby({
      brandKey: 'sentby_brand_1',
      cookieDomain: 'shop.example; Secure\r\nSet-Cookie: other=1',
    });

    expect(sentby.clickCookieFor({ url: '/?sentby_click=clk_1', headers: {} })).toBe(
      'sentby_click=clk_1; Path=/; Max-Age=2592000; HttpOnly; SameSite=Lax',
    );
  });
});

describe('checkConnection', () => {
  it('answers the name of the brand that the key belongs to', async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(Response.json({ status: 'success', brandName: 'Acme Snacks' })),
    );
    vi.stubGlobal('fetch', fetchMock);
    const sentby = createSentby({ apiUrl: 'https://sentby.example', brandKey: 'sentby_brand_1' });

    expect(await sentby.checkConnection()).toEqual({ status: 'success', brandName: 'Acme Snacks' });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://sentby.example/api/v1/conversions/check',
      expect.objectContaining({ method: 'GET' }),
    );
  });

  it('answers the reason for a key that sentby does not know', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          Response.json({ status: 'failure', reason: 'unknown brand key' }, { status: 401 }),
        ),
      ),
    );
    const sentby = createSentby({ apiUrl: 'https://sentby.example', brandKey: 'sentby_brand_1' });

    expect(await sentby.checkConnection()).toEqual({
      status: 'failure',
      reason: 'unknown brand key',
    });
  });
});

describe('a click id that is not from a share link', () => {
  it('is not saved', () => {
    expect(clickCookieFor({ url: '/?sentby_click=a%20b%3Bc', headers: {} })).toBeNull();
    expect(clickCookieFor({ url: `/?sentby_click=${'a'.repeat(201)}`, headers: {} })).toBeNull();
  });

  it('is not read back from a cookie', () => {
    expect(clickIdFrom({ headers: { cookie: 'sentby_click=%3Cscript%3E' } })).toBe('');
  });

  it('does not break a request with an address that cannot be read', () => {
    expect(clickCookieFor({ url: 'http://[bad', headers: {} })).toBeNull();
  });
});
