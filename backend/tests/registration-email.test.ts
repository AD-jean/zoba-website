import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';

vi.mock('../src/services/email.service', () => ({
  sendDonationReceiptEmail: vi.fn().mockResolvedValue(undefined),
  sendTicketEmail: vi.fn().mockResolvedValue(undefined)
}));

import app from '../src/app';
import Activity from '../src/models/Activity.model';
import Registration from '../src/models/Registration.model';
import * as emailService from '../src/services/email.service';

const ACTIVITY_ID = '665f0c0c0c0c0c0c0c0c0c01';
const REGISTRATION_ID = '665f0c0c0c0c0c0c0c0c0c02';

const body = {
  activityId: ACTIVITY_ID,
  name: 'Awa Test',
  email: 'awa.test@example.com',
  phone: '90000000'
};

beforeEach(() => {
  vi.mocked(emailService.sendTicketEmail).mockReset().mockResolvedValue(undefined);
  vi.spyOn(Activity, 'findById').mockResolvedValue({
    _id: ACTIVITY_ID,
    title: 'Culte de louange',
    location: 'Lomé',
    date: new Date('2026-12-20T09:00:00Z'),
    price: 0,
    registrationRequired: true
  } as never);
  vi.spyOn(Registration, 'findOne').mockResolvedValue(null as never);
  vi.spyOn(Registration, 'create').mockImplementation(async (doc: never) =>
    ({ ...(doc as object), _id: { toString: () => REGISTRATION_ID } }) as never
  );
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Inscription gratuite : e-mail de confirmation", () => {
  it("envoie le billet a l'adresse saisie, avec l'activite et le QR code", async () => {
    const res = await request(app).post('/api/registrations').send(body);

    expect(res.status).toBe(201);
    expect(res.body.emailSent).toBe(true);
    expect(emailService.sendTicketEmail).toHaveBeenCalledTimes(1);
    const params = vi.mocked(emailService.sendTicketEmail).mock.calls[0][0];
    expect(params.to).toBe('awa.test@example.com');
    expect(params.name).toBe('Awa Test');
    expect(params.activityTitle).toBe('Culte de louange');
    expect(params.activityLocation).toBe('Lomé');
    expect(params.ticketUrl).toContain(res.body.ticketCode);
    expect(Buffer.isBuffer(params.qrPng)).toBe(true);
  });

  it("garde l'inscription mais signale emailSent=false si l'envoi echoue", async () => {
    vi.mocked(emailService.sendTicketEmail).mockRejectedValue(new Error('domain is not verified'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const res = await request(app).post('/api/registrations').send(body);

    expect(res.status).toBe(201);
    expect(res.body.ticketCode).toBeTruthy();
    expect(res.body.emailSent).toBe(false);
  });
});
