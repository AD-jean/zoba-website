import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';

const { send } = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock('resend', () => ({ Resend: vi.fn().mockImplementation(() => ({ emails: { send } })) }));

import app from '../src/app';
import Admin from '../src/models/Admin.model';
import News from '../src/models/News.model';
import Subscriber from '../src/models/Subscriber.model';
import * as newsletter from '../src/services/newsletter.service';

const NEWS_ID = '665f0c0c0c0c0c0c0c0c0c01';
const SECRET = 'secret_de_test_uniquement';
const auth = () => `Bearer ${jwt.sign({ id: '665f0c0c0c0c0c0c0c0c0c0a' }, SECRET)}`;
const tokenOf = (id: string) => `jeton-${id}`.padEnd(32, 'x');

type Doc = Record<string, any>;
const chain = (value: unknown) => {
  const q: Doc = { select: () => q, lean: () => q, then: (ok: never, ko: never) => Promise.resolve(value).then(ok, ko) };
  return q as never;
};

let news: Doc;
let subscribers: Doc[];

/** Base simulee : juste ce que le service newsletter lit et ecrit. */
const fakeDatabase = () => {
  const pending = () => subscribers.filter(s => s.active && !(news.newsletterSentTo ?? []).includes(s._id));
  vi.spyOn(News, 'findById').mockImplementation(() => chain(news));
  vi.spyOn(News, 'findOne').mockImplementation(((f: Doc) => chain(news.newsletter?.runId === f['newsletter.runId'] ? news : null)) as never);
  vi.spyOn(News, 'findOneAndUpdate').mockImplementation(((_f: Doc, u: Doc) => {
    if (!news.published) return chain(null);
    news.newsletter = { ...u.$set.newsletter };
    return chain(news);
  }) as never);
  vi.spyOn(News, 'updateOne').mockImplementation(((f: Doc, u: Doc) => {
    if (news.newsletter?.runId !== f['newsletter.runId']) return chain({ matchedCount: 0 });
    for (const [k, v] of Object.entries(u.$set ?? {})) news.newsletter[k.split('.')[1]] = v;
    for (const [k, v] of Object.entries(u.$inc ?? {})) news.newsletter[k.split('.')[1]] += v as number;
    if (u.$addToSet) news.newsletterSentTo = [...(news.newsletterSentTo ?? []), u.$addToSet.newsletterSentTo];
    return chain({ matchedCount: 1 });
  }) as never);
  vi.spyOn(Subscriber, 'countDocuments').mockImplementation((() => chain(pending().length)) as never);
  vi.spyOn(Subscriber, 'find').mockImplementation((() => chain(pending())) as never);
  vi.spyOn(Subscriber, 'exists').mockImplementation(((f: Doc) => chain(subscribers.find(s => s._id === f._id)?.active ? {} : null)) as never);
  vi.spyOn(Subscriber, 'updateOne').mockImplementation((() => chain({})) as never);
  vi.spyOn(Subscriber, 'findById').mockImplementation(((id: string) => chain({ unsubscribeToken: tokenOf(id) })) as never);
};

const deliver = async () => newsletter.deliverNewsletter(NEWS_ID, await newsletter.claimNewsletter(NEWS_ID));
const refuse = (name: string, message: string) => ({ data: null, error: { name, message } });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout'] , shouldAdvanceTime: true, advanceTimeDelta: 500 });
  process.env.JWT_SECRET = SECRET;
  process.env.RESEND_API_KEY = 're_test';
  process.env.EMAIL_FROM = 'ZOBA <zoba@example.com>';
  process.env.FRONTEND_URL = 'https://zoba.example, https://autre.example';
  delete process.env.GMAIL_USER;
  delete process.env.GMAIL_APP_PASSWORD;
  send.mockReset().mockResolvedValue({ data: { id: 'x' }, error: null });
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(Admin, 'exists').mockResolvedValue({ _id: 'a' } as never);
  news = { _id: NEWS_ID, published: true, title: 'Culte <b>& louange</b>', excerpt: '<script>x</script>\nSuite', image: 'javascript:alert(1)' };
  subscribers = ['a', 'b', 'c'].map(id => ({ _id: id, email: `${id}@example.com`, active: true }));
  fakeDatabase();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("envoi d'une actualite aux abonnes", () => {
  it('envoie un e-mail distinct par abonne actif, avec son propre lien de desinscription', async () => {
    subscribers[1].active = false;
    await deliver();
    expect(send.mock.calls.map(c => c[0].to)).toEqual(['a@example.com', 'c@example.com']);
    expect(send.mock.calls[0][0].html).toContain(`https://zoba.example/desinscription#${tokenOf('a')}`);
    expect(send.mock.calls[1][0].html).toContain(`https://zoba.example/desinscription#${tokenOf('c')}`);
    expect(news.newsletter).toMatchObject({ status: 'done', sent: 2, failed: 0 });
  });

  it('echappe le contenu et ignore une image non https', async () => {
    await deliver();
    const { html } = send.mock.calls[0][0];
    expect(html).toContain('Culte &lt;b&gt;&amp; louange&lt;/b&gt;');
    expect(html).toContain('&lt;script&gt;x&lt;/script&gt;<br />Suite');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('javascript:');
  });

  it("un echec isole n'arrete pas les autres, et la relance ne vise que les non servis", async () => {
    send.mockImplementation(async ({ to }) => (to === 'b@example.com' ? refuse('validation_error', 'adresse refusee') : { data: {}, error: null }));
    await deliver();
    expect(news.newsletter).toMatchObject({ status: 'done', sent: 2, failed: 1, lastError: 'adresse refusee' });

    send.mockReset().mockResolvedValue({ data: {}, error: null });
    await deliver();
    expect(send.mock.calls.map(c => c[0].to)).toEqual(['b@example.com']);
    expect(news.newsletter).toMatchObject({ sent: 3, failed: 0 });
  });

  it('compte un echec total (domaine de test Resend)', async () => {
    send.mockResolvedValue(refuse('validation_error', 'You can only send testing emails to your own email address'));
    await deliver();
    expect(news.newsletter).toMatchObject({ status: 'done', sent: 0, failed: 3 });
  });

  it('reessaie apres une limite de debit', async () => {
    send.mockResolvedValueOnce(refuse('rate_limit_exceeded', 'Too many requests'));
    await deliver();
    expect(send).toHaveBeenCalledTimes(4);
    expect(news.newsletter).toMatchObject({ sent: 3, failed: 0 });
  });

  it('arrete tout quand le quota quotidien est atteint et compte les restants en echec', async () => {
    send.mockResolvedValueOnce({ data: {}, error: null }).mockResolvedValue(refuse('daily_quota_exceeded', 'quota'));
    await deliver();
    expect(send).toHaveBeenCalledTimes(2);
    expect(news.newsletter).toMatchObject({ status: 'done', sent: 1, failed: 2 });
  });

  it("s'arrete si l'envoi a ete repris ailleurs", async () => {
    const runId = await newsletter.claimNewsletter(NEWS_ID);
    send.mockImplementationOnce(async () => {
      news.newsletter.runId = 'autre';
      return { data: {}, error: null };
    });
    await newsletter.deliverNewsletter(NEWS_ID, runId);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('refuse un double envoi, un envoi en cours, un brouillon et une liste vide', async () => {
    news.newsletter = { status: 'done', sent: 3, failed: 0, heartbeatAt: new Date() };
    await expect(newsletter.claimNewsletter(NEWS_ID)).rejects.toMatchObject({ statusCode: 409 });
    news.newsletter = { status: 'sending', sent: 0, failed: 0, heartbeatAt: new Date() };
    await expect(newsletter.claimNewsletter(NEWS_ID)).rejects.toMatchObject({ statusCode: 409 });
    news.newsletter.heartbeatAt = new Date(Date.now() - 10 * 60 * 1000);
    await expect(newsletter.claimNewsletter(NEWS_ID)).resolves.toBeTruthy();
    news.newsletter = undefined;
    news.published = false;
    await expect(newsletter.claimNewsletter(NEWS_ID)).rejects.toMatchObject({ statusCode: 400 });
    news.published = true;
    subscribers = [];
    await expect(newsletter.claimNewsletter(NEWS_ID)).rejects.toMatchObject({ statusCode: 400 });
  });

  it('exige un administrateur', async () => {
    expect((await request(app).post(`/api/news/${NEWS_ID}/newsletter`)).status).toBe(401);
    expect((await request(app).get(`/api/news/${NEWS_ID}/newsletter`)).status).toBe(401);
    expect(send).not.toHaveBeenCalled();
    const res = await request(app).get(`/api/news/${NEWS_ID}/newsletter`).set('Authorization', auth());
    expect(res.body).toEqual({ trace: null, interrupted: false, recipients: 3 });
  });

  it("ignore une trace d'envoi fournie dans le corps d'une modification", async () => {
    const update = vi.spyOn(News, 'findByIdAndUpdate').mockResolvedValue(news as never);
    await request(app).put(`/api/news/${NEWS_ID}`).set('Authorization', auth())
      .send({ title: 't', content: 'c', excerpt: 'e', newsletter: { sent: 0 }, 'newsletter.failed': 1, newsletterSentTo: [] });
    expect(update.mock.calls[0][1]).toEqual({ title: 't', content: 'c', excerpt: 'e' });
  });
});

describe('abonnement', () => {
  const doc = (extra: Doc = {}) => ({ _id: { toString: () => 'a' }, email: 'a@example.com', active: true, save: vi.fn(), ...extra });

  it('enregistre puis envoie la confirmation', async () => {
    vi.spyOn(Subscriber, 'findOne').mockResolvedValue(null as never);
    vi.spyOn(Subscriber, 'create').mockResolvedValue(doc() as never);
    const res = await request(app).post('/api/subscribers').send({ email: 'A@example.com' });
    expect(res.status).toBe(201);
    expect(res.body.emailSent).toBe(true);
    expect(send.mock.calls[0][0].to).toBe('a@example.com');
    expect(send.mock.calls[0][0].html).toContain(`/desinscription#${tokenOf('a')}`);
  });

  it("garde l'abonnement et renvoie emailSent=false si le mail echoue", async () => {
    vi.spyOn(Subscriber, 'findOne').mockResolvedValue(null as never);
    vi.spyOn(Subscriber, 'create').mockResolvedValue(doc() as never);
    send.mockResolvedValue(refuse('validation_error', 'refus'));
    const res = await request(app).post('/api/subscribers').send({ email: 'a@example.com' });
    expect(res.status).toBe(201);
    expect(res.body.emailSent).toBe(false);
    expect(console.error).toHaveBeenCalled();
  });

  it('signale une adresse deja abonnee sans renvoyer de mail', async () => {
    vi.spyOn(Subscriber, 'findOne').mockResolvedValue(doc() as never);
    const res = await request(app).post('/api/subscribers').send({ email: 'a@example.com' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ alreadySubscribed: true, message: 'Vous êtes déjà abonné' });
    expect(send).not.toHaveBeenCalled();
  });
});

describe('desinscription', () => {
  it('desabonne avec le jeton du lien', async () => {
    const update = vi.spyOn(Subscriber, 'findOneAndUpdate').mockResolvedValue({} as never);
    const res = await request(app).post('/api/subscribers/unsubscribe').send({ token: tokenOf('a') });
    expect(res.status).toBe(200);
    expect(update).toHaveBeenCalledWith({ unsubscribeToken: tokenOf('a') }, { active: false });
  });

  it('refuse une adresse seule, un jeton inconnu et un operateur MongoDB', async () => {
    const update = vi.spyOn(Subscriber, 'findOneAndUpdate').mockResolvedValue(null as never);
    expect((await request(app).post('/api/subscribers/unsubscribe').send({ email: 'a@example.com' })).status).toBe(400);
    expect((await request(app).post('/api/subscribers/unsubscribe').send({ token: { $ne: null } })).status).toBe(400);
    expect(update).not.toHaveBeenCalled();
    expect((await request(app).post('/api/subscribers/unsubscribe').send({ token: tokenOf('z') })).status).toBe(404);
    // L'ancienne route (DELETE avec une adresse) ne desabonne plus personne.
    expect((await request(app).delete('/api/subscribers/unsubscribe').send({ email: 'a@example.com' })).status).toBe(401);
  });
});
