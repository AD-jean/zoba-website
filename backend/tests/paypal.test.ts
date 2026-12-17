import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';

vi.mock('../src/services/email.service', () => ({
  sendDonationReceiptEmail: vi.fn().mockResolvedValue(undefined),
  sendTicketEmail: vi.fn().mockResolvedValue(undefined)
}));

import app from '../src/app';
import Donation from '../src/models/Donation.model';
import Registration from '../src/models/Registration.model';
import Activity from '../src/models/Activity.model';
import * as emailService from '../src/services/email.service';
import * as paypalService from '../src/services/paypal.service';
import * as donationService from '../src/services/donation.service';

const ID = '665f0c0c0c0c0c0c0c0c0c0c';
const ORDER = 'ORDER123ABC';

/** Faux PayPal : on enregistre chaque appel et on repond selon le chemin. */
interface Call { url: string; method: string; headers: Record<string, string>; body?: string }
let calls: Call[];
let captureReply: { status: number; body: unknown };
let orderReply: { status: number; body: unknown };
let verifyReply: { status: number; body: unknown };

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const capturedOrder = (status = 'COMPLETED', value = '7.62') => ({
  id: ORDER,
  status: 'COMPLETED',
  purchase_units: [{ payments: { captures: [{ id: 'CAPTURE1', status, amount: { currency_code: 'EUR', value } }] } }]
});

beforeEach(() => {
  process.env.PAYPAL_CLIENT_ID = 'client-id-test';
  process.env.PAYPAL_CLIENT_SECRET = 'secret-test';
  process.env.PAYPAL_WEBHOOK_ID = 'WH-TEST';
  delete process.env.PAYPAL_API_BASE;
  delete process.env.PAYPAL_ENV;
  paypalService.resetTokenCache();
  calls = [];
  captureReply = { status: 201, body: capturedOrder() };
  orderReply = { status: 200, body: { id: ORDER, status: 'APPROVED' } };
  verifyReply = { status: 200, body: { verification_status: 'SUCCESS' } };
  vi.mocked(emailService.sendDonationReceiptEmail).mockClear();
  vi.mocked(emailService.sendTicketEmail).mockClear();

  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const url = String(input);
    calls.push({ url, method: init.method ?? 'GET', headers: (init.headers ?? {}) as Record<string, string>, body: init.body as string });
    if (url.endsWith('/v1/oauth2/token')) return json(200, { access_token: 'tok', expires_in: 3600 });
    if (url.endsWith('/v2/checkout/orders')) return json(201, { id: ORDER, status: 'CREATED' });
    if (url.endsWith('/capture')) return json(captureReply.status, captureReply.body);
    if (url.includes('/v2/checkout/orders/')) return json(orderReply.status, orderReply.body);
    if (url.endsWith('/v1/notifications/verify-webhook-signature')) return json(verifyReply.status, verifyReply.body);
    return json(404, {});
  }));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const fakeDonation = (overrides: Record<string, unknown> = {}) => ({
  _id: { toString: () => ID },
  amount: 5000,
  currency: 'XOF',
  donorEmail: 'donateur@example.com',
  status: 'pending',
  provider: 'paypal',
  paypalOrderId: ORDER,
  paypalAmount: '7.62',
  paypalCurrency: 'EUR',
  save: vi.fn().mockResolvedValue(undefined),
  ...overrides
});

describe('Conversion XOF -> EUR (taux fixe 655,957)', () => {
  it('convertit au centime pres', () => {
    expect(paypalService.xofToPaypalValue(5000)).toBe('7.62');
    expect(paypalService.xofToPaypalValue(655957)).toBe('1000.00');
    expect(paypalService.xofToPaypalValue(1000)).toBe('1.52');
  });

  it('refuse un montant inferieur a un centime', () => {
    expect(() => paypalService.xofToPaypalValue(1)).toThrow(/trop faible/);
  });

  it('compare montant et devise de la capture', () => {
    expect(paypalService.sameAmount({ currency_code: 'EUR', value: '7.62' }, '7.62')).toBe(true);
    expect(paypalService.sameAmount({ currency_code: 'USD', value: '7.62' }, '7.62')).toBe(false);
    expect(paypalService.sameAmount({ currency_code: 'EUR', value: '0.01' }, '7.62')).toBe(false);
  });
});

describe('GET /api/payments/paypal/config', () => {
  it('donne le client id public sans jamais le secret', async () => {
    const res = await request(app).get('/api/payments/paypal/config');
    expect(res.body).toEqual({ enabled: true, clientId: 'client-id-test', currency: 'EUR', xofPerUnit: 655.957, sandbox: true });
    expect(JSON.stringify(res.body)).not.toContain('secret-test');
  });

  it('se declare indisponible sans identifiants', async () => {
    delete process.env.PAYPAL_CLIENT_SECRET;
    const res = await request(app).get('/api/payments/paypal/config');
    expect(res.body.enabled).toBe(false);
    expect(res.body.clientId).toBeUndefined();
  });
});

describe('POST /api/donations/paypal/order', () => {
  it('calcule le montant EUR cote serveur et ignore celui du navigateur', async () => {
    const doc = fakeDonation({ paypalOrderId: undefined });
    const create = vi.spyOn(Donation, 'create').mockResolvedValue(doc as never);

    const res = await request(app)
      .post('/api/donations/paypal/order')
      .send({ amount: 5000, paypalAmount: '0.01', currency: 'USD', donorEmail: 'donateur@example.com' });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ orderId: ORDER, id: ID, paypalAmount: '7.62', paypalCurrency: 'EUR' });
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ amount: 5000, currency: 'XOF', provider: 'paypal', paypalAmount: '7.62' }));
    const order = calls.find(c => c.url.endsWith('/v2/checkout/orders'))!;
    const body = JSON.parse(order.body!);
    expect(body.intent).toBe('CAPTURE');
    expect(body.purchase_units[0]).toMatchObject({ custom_id: `donation:${ID}`, amount: { currency_code: 'EUR', value: '7.62' } });
    expect(order.headers['PayPal-Request-Id']).toBe(`order-donation-${ID}`);
    expect(order.url).toContain('api-m.sandbox.paypal.com');
    expect(doc.paypalOrderId).toBe(ORDER);
  });

  it('refuse un montant trop faible', async () => {
    const create = vi.spyOn(Donation, 'create');
    const res = await request(app).post('/api/donations/paypal/order').send({ amount: 50 });
    expect(res.status).toBe(400);
    expect(create).not.toHaveBeenCalled();
  });

  it("repond 503 si PayPal n'est pas configure", async () => {
    delete process.env.PAYPAL_CLIENT_ID;
    const res = await request(app).post('/api/donations/paypal/order').send({ amount: 5000 });
    expect(res.status).toBe(503);
  });

  it('marque le don en echec si PayPal refuse la creation', async () => {
    const doc = fakeDonation({ paypalOrderId: undefined });
    vi.spyOn(Donation, 'create').mockResolvedValue(doc as never);
    vi.mocked(fetch).mockImplementation(async (input) =>
      String(input).endsWith('/v1/oauth2/token') ? json(200, { access_token: 'tok', expires_in: 3600 }) : json(422, {})
    );
    const res = await request(app).post('/api/donations/paypal/order').send({ amount: 5000 });
    expect(res.status).toBe(502);
    expect(doc.status).toBe('failed');
  });
});

describe('POST /api/donations/paypal/capture', () => {
  it('valide le don et envoie le recu quand PayPal a encaisse le bon montant', async () => {
    vi.spyOn(Donation, 'findOne').mockResolvedValue(fakeDonation() as never);
    const update = vi.spyOn(Donation, 'findOneAndUpdate').mockResolvedValue(fakeDonation({ status: 'completed' }) as never);

    const res = await request(app).post('/api/donations/paypal/capture').send({ orderId: ORDER });

    expect(res.body).toEqual({ id: ID, status: 'completed' });
    expect(update).toHaveBeenCalledWith(
      { _id: ID, status: { $ne: 'completed' } },
      expect.objectContaining({ status: 'completed', paypalCaptureId: 'CAPTURE1' }),
      { new: true }
    );
    expect(calls.find(c => c.url.endsWith('/capture'))!.headers['PayPal-Request-Id']).toBe(`capture-donation-${ID}`);
    expect(emailService.sendDonationReceiptEmail).toHaveBeenCalledTimes(1);
  });

  it('ne valide pas un montant encaisse different', async () => {
    vi.spyOn(Donation, 'findOne').mockResolvedValue(fakeDonation() as never);
    captureReply = { status: 201, body: capturedOrder('COMPLETED', '0.01') };
    const update = vi.spyOn(Donation, 'findOneAndUpdate');
    const res = await request(app).post('/api/donations/paypal/capture').send({ orderId: ORDER });
    expect(res.body.status).toBe('pending');
    expect(update).not.toHaveBeenCalled();
    expect(emailService.sendDonationReceiptEmail).not.toHaveBeenCalled();
  });

  it('laisse reessayer si le moyen de paiement est refuse', async () => {
    vi.spyOn(Donation, 'findOne').mockResolvedValue(fakeDonation() as never);
    captureReply = { status: 422, body: { details: [{ issue: 'INSTRUMENT_DECLINED' }] } };
    const update = vi.spyOn(Donation, 'findOneAndUpdate');
    const res = await request(app).post('/api/donations/paypal/capture').send({ orderId: ORDER });
    expect(res.status).toBe(402);
    expect(update).not.toHaveBeenCalled();
  });

  it('ne recapture pas un don deja valide', async () => {
    vi.spyOn(Donation, 'findOne').mockResolvedValue(fakeDonation({ status: 'completed' }) as never);
    const res = await request(app).post('/api/donations/paypal/capture').send({ orderId: ORDER });
    expect(res.body.status).toBe('completed');
    expect(calls.some(c => c.url.endsWith('/capture'))).toBe(false);
  });

  it('refuse un identifiant de commande mal forme ou inconnu', async () => {
    expect((await request(app).post('/api/donations/paypal/capture').send({ orderId: '../x' })).status).toBe(400);
    vi.spyOn(Donation, 'findOne').mockResolvedValue(null as never);
    expect((await request(app).post('/api/donations/paypal/capture').send({ orderId: ORDER })).status).toBe(404);
  });
});

describe('Verification au retour (PayPal)', () => {
  it('capture une commande approuvee mais pas encore capturee', async () => {
    vi.spyOn(Donation, 'findOneAndUpdate').mockResolvedValue(fakeDonation({ status: 'completed' }) as never);
    expect(await donationService.reconcileDonation(fakeDonation() as never)).toBe('completed');
    expect(calls.some(c => c.url.endsWith('/capture'))).toBe(true);
  });

  it("reste en attente tant que l'acheteur n'a pas approuve", async () => {
    orderReply = { status: 200, body: { id: ORDER, status: 'CREATED' } };
    expect(await donationService.reconcileDonation(fakeDonation() as never)).toBe('pending');
    expect(calls.some(c => c.url.endsWith('/capture'))).toBe(false);
  });
});

describe('POST /api/donations/webhook/paypal', () => {
  const headers = {
    'paypal-auth-algo': 'SHA256withRSA',
    'paypal-cert-url': 'https://api.sandbox.paypal.com/v1/notifications/certs/CERT-1',
    'paypal-transmission-id': 'tid-1',
    'paypal-transmission-sig': 'sig',
    'paypal-transmission-time': '2026-12-17T10:00:00Z'
  };
  const event = (type: string, customId = `donation:${ID}`, value = '7.62') =>
    JSON.stringify({
      id: 'WH-1',
      event_type: type,
      resource: {
        id: 'CAPTURE1',
        status: 'COMPLETED',
        custom_id: customId,
        amount: { currency_code: 'EUR', value },
        supplementary_data: { related_ids: { order_id: ORDER } }
      }
    });
  const post = (payload: string, h: Record<string, string> = headers) =>
    request(app).post('/api/donations/webhook/paypal').set(h).set('Content-Type', 'application/json').send(payload);

  it('fait verifier la signature par PayPal avec le corps brut, puis valide le don', async () => {
    vi.spyOn(Donation, 'findById').mockResolvedValue(fakeDonation() as never);
    const update = vi.spyOn(Donation, 'findOneAndUpdate').mockResolvedValue(fakeDonation({ status: 'completed' }) as never);
    const payload = event('PAYMENT.CAPTURE.COMPLETED');

    const res = await post(payload);

    expect(res.status).toBe(200);
    const verify = calls.find(c => c.url.endsWith('/verify-webhook-signature'))!;
    expect(verify.body).toContain(`"webhook_event":${payload}}`);
    expect(JSON.parse(verify.body!)).toMatchObject({ webhook_id: 'WH-TEST', transmission_id: 'tid-1' });
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ _id: ID }), expect.objectContaining({ status: 'completed' }), { new: true });
    expect(emailService.sendDonationReceiptEmail).toHaveBeenCalledTimes(1);
  });

  it('rejette un webhook que PayPal ne reconnait pas, sans toucher la base', async () => {
    verifyReply = { status: 200, body: { verification_status: 'FAILURE' } };
    const find = vi.spyOn(Donation, 'findById');
    const res = await post(event('PAYMENT.CAPTURE.COMPLETED'));
    expect(res.status).toBe(400);
    expect(find).not.toHaveBeenCalled();
  });

  it('rejette un webhook sans en-tetes de signature', async () => {
    const res = await post(event('PAYMENT.CAPTURE.COMPLETED'), {});
    expect(res.status).toBe(400);
    expect(calls.some(c => c.url.endsWith('/verify-webhook-signature'))).toBe(false);
  });

  it('marque le don en echec sur PAYMENT.CAPTURE.DENIED', async () => {
    vi.spyOn(Donation, 'findById').mockResolvedValue(fakeDonation() as never);
    const update = vi.spyOn(Donation, 'findOneAndUpdate').mockResolvedValue(null as never);
    await post(event('PAYMENT.CAPTURE.DENIED'));
    expect(update).toHaveBeenCalledWith({ _id: ID, status: 'pending' }, expect.objectContaining({ status: 'failed' }));
  });

  it('ignore un evenement dont la commande ne correspond pas au don', async () => {
    vi.spyOn(Donation, 'findById').mockResolvedValue(fakeDonation({ paypalOrderId: 'AUTRECOMMANDE' }) as never);
    const update = vi.spyOn(Donation, 'findOneAndUpdate');
    const res = await post(event('PAYMENT.CAPTURE.COMPLETED'));
    expect(res.status).toBe(200);
    expect(update).not.toHaveBeenCalled();
  });

  it('confirme un billet et envoie le mail', async () => {
    const reg = {
      _id: { toString: () => ID },
      paymentStatus: 'pending',
      provider: 'paypal',
      paypalOrderId: ORDER,
      paypalAmount: '7.62'
    };
    vi.spyOn(Registration, 'findById')
      .mockResolvedValueOnce(reg as never)
      .mockReturnValue({
        populate: vi.fn().mockResolvedValue({
          ...reg,
          ticketCode: 'TICKET123',
          email: 'fidele@example.com',
          name: 'Jean',
          activityId: { title: 'Retraite', location: 'Lomé', date: new Date('2026-12-12') }
        })
      } as never);
    const update = vi.spyOn(Registration, 'findOneAndUpdate').mockResolvedValue({ ...reg, paymentStatus: 'paid' } as never);

    const res = await post(event('PAYMENT.CAPTURE.COMPLETED', `registration:${ID}`));

    expect(res.status).toBe(200);
    expect(update).toHaveBeenCalledWith(
      { _id: ID, paymentStatus: { $ne: 'paid' } },
      expect.objectContaining({ paymentStatus: 'paid', paypalCaptureId: 'CAPTURE1' }),
      { new: true }
    );
    expect(emailService.sendTicketEmail).toHaveBeenCalledWith(expect.objectContaining({ to: 'fidele@example.com' }));
  });
});

describe('POST /api/registrations/paypal/order', () => {
  it("prend le prix sur l'activite, pas dans la requete", async () => {
    vi.spyOn(Activity, 'findById').mockResolvedValue({ _id: ID, title: 'Retraite', price: 10000, registrationRequired: true } as never);
    vi.spyOn(Registration, 'findOne').mockResolvedValue(null as never);
    const doc = { _id: { toString: () => ID }, save: vi.fn().mockResolvedValue(undefined) } as Record<string, unknown>;
    const create = vi.spyOn(Registration, 'create').mockResolvedValue(doc as never);

    const res = await request(app).post('/api/registrations/paypal/order').send({
      activityId: ID, name: 'Jean', email: 'fidele@example.com', phone: '+22890000000', amount: 1, price: 1
    });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ orderId: ORDER, amount: 10000, paypalAmount: '15.24' });
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ amount: 10000, provider: 'paypal', paypalAmount: '15.24', paymentStatus: 'pending' }));
    const body = JSON.parse(calls.find(c => c.url.endsWith('/v2/checkout/orders'))!.body!);
    expect(body.purchase_units[0]).toMatchObject({ custom_id: `registration:${ID}`, amount: { value: '15.24' } });
  });

  it('refuse une activite gratuite', async () => {
    vi.spyOn(Activity, 'findById').mockResolvedValue({ _id: ID, title: 'Culte', price: 0, registrationRequired: true } as never);
    const res = await request(app).post('/api/registrations/paypal/order').send({
      activityId: ID, name: 'Jean', email: 'fidele@example.com', phone: '+22890000000'
    });
    expect(res.status).toBe(400);
    expect(calls.some(c => c.url.endsWith('/v2/checkout/orders'))).toBe(false);
  });
});
