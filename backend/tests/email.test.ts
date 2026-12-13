import { describe, it, expect, vi, beforeEach } from 'vitest';

const send = vi.fn();
vi.mock('resend', () => ({
  Resend: vi.fn().mockImplementation(() => ({ emails: { send } }))
}));

const { sendMailSmtp, createTransport } = vi.hoisted(() => {
  const sendMailSmtp = vi.fn();
  return { sendMailSmtp, createTransport: vi.fn(() => ({ sendMail: sendMailSmtp })) };
});
vi.mock('nodemailer', () => ({ default: { createTransport } }));

import { sendTicketEmail, sendDonationReceiptEmail, escapeHtml, QR_CONTENT_ID } from '../src/services/email.service';

const ticketParams = {
  to: 'fidele@example.com',
  name: 'Jean <script>alert(1)</script>',
  activityTitle: 'Retraite & Louange',
  activityDate: '12/12/2026',
  activityLocation: 'Lomé',
  ticketUrl: 'https://zoba-cbt.org/billet/abc',
  qrPng: Buffer.from('fake-png')
};

describe('email.service', () => {
  beforeEach(() => {
    send.mockReset();
    send.mockResolvedValue({ data: { id: 'email_1' }, error: null });
    process.env.RESEND_API_KEY = 're_test';
    process.env.EMAIL_FROM = 'billets@zoba-cbt.org';
    delete process.env.GMAIL_USER;
    delete process.env.GMAIL_APP_PASSWORD;
  });

  it('echappe le HTML', () => {
    expect(escapeHtml('<a href="x">&\'')).toBe('&lt;a href=&quot;x&quot;&gt;&amp;&#39;');
  });

  it('envoie le billet avec le QR en piece jointe inline (cid), pas en data: URI', async () => {
    await sendTicketEmail(ticketParams);
    expect(send).toHaveBeenCalledTimes(1);
    const payload = send.mock.calls[0][0];
    expect(payload.to).toBe('fidele@example.com');
    expect(payload.from).toBe('billets@zoba-cbt.org');
    expect(payload.html).toContain(`cid:${QR_CONTENT_ID}`);
    expect(payload.html).not.toContain('data:image');
    expect(payload.attachments).toEqual([
      expect.objectContaining({ contentId: QR_CONTENT_ID, contentType: 'image/png', content: ticketParams.qrPng })
    ]);
  });

  it("n'injecte pas de HTML brut provenant des saisies", async () => {
    await sendTicketEmail(ticketParams);
    const { html } = send.mock.calls[0][0];
    expect(html).not.toContain('<script>');
    expect(html).toContain('Jean &lt;script&gt;');
    expect(html).toContain('Retraite &amp; Louange');
  });

  it("leve une erreur si Resend refuse l'envoi", async () => {
    send.mockResolvedValue({ data: null, error: { message: 'domain not verified' } });
    await expect(sendTicketEmail(ticketParams)).rejects.toMatchObject({ statusCode: 502 });
  });

  it('leve une erreur claire si EMAIL_FROM manque', async () => {
    delete process.env.EMAIL_FROM;
    await expect(sendTicketEmail(ticketParams)).rejects.toMatchObject({ statusCode: 500 });
    expect(send).not.toHaveBeenCalled();
  });

  it('envoie un recu de don avec montant et reference', async () => {
    await sendDonationReceiptEmail({
      to: 'donateur@example.com',
      name: 'Awa',
      amount: 5000,
      currency: 'XOF',
      reference: '665f0c0c0c0c0c0c0c0c0c0c',
      date: new Date('2026-11-24T10:00:00Z')
    });
    const payload = send.mock.calls[0][0];
    expect(payload.to).toBe('donateur@example.com');
    expect(payload.subject).toMatch(/Merci pour votre don/);
    expect(payload.html).toMatch(/5\s000 XOF/);
    expect(payload.html).toContain('665f0c0c0c0c0c0c0c0c0c0c');
  });

  describe('Gmail SMTP', () => {
    beforeEach(() => {
      sendMailSmtp.mockReset();
      sendMailSmtp.mockResolvedValue({ messageId: 'smtp_1' });
      createTransport.mockClear();
      process.env.GMAIL_USER = 'zoba.test@gmail.com';
      process.env.GMAIL_APP_PASSWORD = 'abcd efgh ijkl mnop';
    });

    it('est prioritaire sur Resend et utilise smtp.gmail.com:465 en connexion securisee', async () => {
      await sendTicketEmail(ticketParams);
      expect(send).not.toHaveBeenCalled();
      expect(createTransport).toHaveBeenCalledWith(
        expect.objectContaining({
          host: 'smtp.gmail.com',
          port: 465,
          secure: true,
          auth: { user: 'zoba.test@gmail.com', pass: 'abcdefghijklmnop' }
        })
      );
      const mail = sendMailSmtp.mock.calls[0][0];
      expect(mail.from).toEqual({ name: 'Zone Baptiste Agapé', address: 'zoba.test@gmail.com' });
      expect(mail.to).toBe('fidele@example.com');
      expect(mail.subject).toBe('Votre billet — Retraite & Louange');
      expect(mail.html).toContain(`cid:${QR_CONTENT_ID}`);
      expect(mail.attachments).toEqual([
        expect.objectContaining({ cid: QR_CONTENT_ID, contentType: 'image/png', content: ticketParams.qrPng })
      ]);
    });

    it('envoie aussi le recu de don par Gmail', async () => {
      await sendDonationReceiptEmail({
        to: 'donateur@example.com',
        amount: 5000,
        currency: 'XOF',
        reference: 'ref1',
        date: new Date('2026-11-24T10:00:00Z')
      });
      expect(sendMailSmtp).toHaveBeenCalledTimes(1);
      expect(sendMailSmtp.mock.calls[0][0].to).toBe('donateur@example.com');
    });

    it("journalise l'erreur SMTP sans le mot de passe et leve une 502", async () => {
      const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      sendMailSmtp.mockRejectedValue(Object.assign(new Error('Invalid login'), { code: 'EAUTH', responseCode: 535 }));
      await expect(sendTicketEmail(ticketParams)).rejects.toMatchObject({ statusCode: 502 });
      const logged = log.mock.calls.flat().join(' ');
      expect(logged).toContain('EAUTH');
      expect(logged).not.toContain('abcd');
      log.mockRestore();
    });
  });

  it('leve une erreur si aucun fournisseur nest configure', async () => {
    delete process.env.RESEND_API_KEY;
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(sendTicketEmail(ticketParams)).rejects.toMatchObject({ statusCode: 500 });
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });
});
