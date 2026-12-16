import crypto from 'crypto';
import { Types } from 'mongoose';
import News, { INews, INewsletterTrace } from '../models/News.model';
import Subscriber, { newUnsubscribeToken } from '../models/Subscriber.model';
import { AppError, MailError } from '../utils/AppError';
import { frontendBaseUrl } from '../utils/frontendUrl';
import { sendNewsEmail, sendSubscriptionEmail } from './email.service';

// Resend accepte 10 requetes/s par equipe : on reste a 4/s pour laisser passer billets et recus.
const DELAY_BETWEEN_EMAILS_MS = 250;
const RATE_LIMIT_RETRIES_MS = [1_000, 2_000, 4_000];
// Sans signe de vie pendant ce delai, l'envoi est considere comme interrompu (redemarrage du serveur).
const STALE_AFTER_MS = 2 * 60 * 1000;

// Erreurs qui toucheraient tous les abonnes suivants : inutile de continuer.
const FATAL_CODES = new Set([
  'not_configured', 'daily_quota_exceeded', 'monthly_quota_exceeded',
  'missing_api_key', 'invalid_api_key', 'restricted_api_key', 'invalid_from_address', 'EAUTH'
]);

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

// Le jeton est dans le fragment (#) : il n'est transmis ni aux serveurs, ni aux statistiques, ni en referrer.
export const unsubscribeUrl = (token: string): string => `${frontendBaseUrl()}/desinscription#${token}`;

/** Renvoie le jeton de l'abonne ; le cree pour ceux inscrits avant l'ajout du lien. */
const ensureUnsubscribeToken = async (subscriberId: Types.ObjectId | string): Promise<string> => {
  await Subscriber.updateOne(
    { _id: subscriberId, unsubscribeToken: { $exists: false } },
    { unsubscribeToken: newUnsubscribeToken() }
  );
  const subscriber = await Subscriber.findById(subscriberId).select('+unsubscribeToken');
  if (!subscriber?.unsubscribeToken) throw new AppError(404, 'Abonne non trouve');
  return subscriber.unsubscribeToken;
};

/** Mail de confirmation d'abonnement. Un echec est journalise sans annuler l'abonnement. */
export const sendSubscriptionConfirmation = async (subscriberId: Types.ObjectId | string, email: string): Promise<boolean> => {
  try {
    const token = await ensureUnsubscribeToken(subscriberId);
    await sendSubscriptionEmail({ to: email, unsubscribeUrl: unsubscribeUrl(token) });
    return true;
  } catch (err) {
    console.error('Envoi confirmation newsletter echoue pour', String(subscriberId), err);
    return false;
  }
};

const isStale = (trace: INewsletterTrace): boolean =>
  Date.now() - new Date(trace.heartbeatAt).getTime() > STALE_AFTER_MS;

const recipientsFilter = (sentTo: Types.ObjectId[] = []) => ({ active: true, _id: { $nin: sentTo } });

export interface NewsletterState {
  trace: Omit<INewsletterTrace, 'runId' | 'heartbeatAt'> | null;
  /** L'envoi s'est arrete en route (redemarrage du serveur) et peut etre repris. */
  interrupted: boolean;
  /** Abonnes actifs qui n'ont pas encore recu cette actualite. */
  recipients: number;
}

export const getNewsletterState = async (newsId: string): Promise<NewsletterState> => {
  const news = await News.findById(newsId).select('+newsletter +newsletterSentTo').lean<INews>();
  if (!news) throw new AppError(404, 'Article non trouve');
  const recipients = await Subscriber.countDocuments(recipientsFilter(news.newsletterSentTo));
  if (!news.newsletter) return { trace: null, interrupted: false, recipients };
  const { status, startedAt, finishedAt, sent, failed, lastError } = news.newsletter;
  return {
    trace: { status, startedAt, finishedAt, sent, failed, lastError },
    interrupted: status === 'sending' && isStale(news.newsletter),
    recipients
  };
};

/**
 * Reserve l'envoi de facon atomique : un double clic ou deux admins ne lancent qu'un seul envoi.
 * Un nouvel envoi n'est possible que s'il reste des echecs ou si le precedent a ete interrompu,
 * et ne vise alors que les abonnes pas encore servis.
 */
export const claimNewsletter = async (newsId: string): Promise<string> => {
  const state = await getNewsletterState(newsId);
  if (state.trace?.status === 'sending' && !state.interrupted) throw new AppError(409, 'Envoi deja en cours');
  if (state.trace?.status === 'done' && state.trace.failed === 0) {
    throw new AppError(409, 'Cette actualite a deja ete envoyee aux abonnes');
  }
  if (state.recipients === 0) throw new AppError(400, 'Aucun abonne actif a qui envoyer cette actualite');

  const runId = crypto.randomUUID();
  const now = new Date();
  const claimed = await News.findOneAndUpdate(
    {
      _id: newsId,
      published: true,
      $or: [
        { newsletter: { $exists: false } },
        { 'newsletter.status': 'done', 'newsletter.failed': { $gt: 0 } },
        { 'newsletter.status': 'sending', 'newsletter.heartbeatAt': { $lt: new Date(now.getTime() - STALE_AFTER_MS) } }
      ]
    },
    {
      $set: {
        newsletter: { status: 'sending', runId, startedAt: now, heartbeatAt: now, sent: state.trace?.sent ?? 0, failed: 0 }
      }
    },
    { new: true }
  );
  if (!claimed) {
    const news = await News.findById(newsId);
    if (news && !news.published) throw new AppError(400, "Publiez l'actualite avant de l'envoyer");
    throw new AppError(409, 'Envoi deja en cours');
  }
  return runId;
};

const describeError = (err: unknown): { code: string; detail: string } =>
  err instanceof MailError
    ? { code: err.code, detail: err.detail }
    : { code: 'unknown', detail: 'Erreur interne pendant l\'envoi' };

const withRateLimitRetry = async (send: () => Promise<void>): Promise<void> => {
  for (let attempt = 0; ; attempt++) {
    try {
      return await send();
    } catch (err) {
      const wait = RATE_LIMIT_RETRIES_MS[attempt];
      if (!(err instanceof MailError) || err.code !== 'rate_limit_exceeded' || wait === undefined) throw err;
      await sleep(wait);
    }
  }
};

/** Envoie l'actualite, un e-mail par abonne. Un echec isole n'arrete pas les suivants. */
export const deliverNewsletter = async (newsId: string, runId: string): Promise<void> => {
  const owned = { _id: newsId, 'newsletter.runId': runId };
  const finish = (extra: Record<string, unknown> = {}) =>
    News.updateOne(owned, { $set: { 'newsletter.status': 'done', 'newsletter.finishedAt': new Date(), ...extra } });

  let remaining = 0;
  try {
    const news = await News.findOne(owned).select('+newsletterSentTo');
    if (!news) return;
    const recipients = await Subscriber.find(recipientsFilter(news.newsletterSentTo)).select('email');
    remaining = recipients.length;

    for (const { _id, email } of recipients) {
      // Signe de vie, et arret si l'actualite a ete supprimee ou l'envoi repris ailleurs.
      const alive = await News.updateOne(owned, { $set: { 'newsletter.heartbeatAt': new Date() } });
      if (alive.matchedCount === 0) return;

      // Desinscrit depuis le debut de l'envoi : on ne lui ecrit plus.
      if (!(await Subscriber.exists({ _id, active: true }))) {
        remaining--;
        continue;
      }

      try {
        const token = await ensureUnsubscribeToken(_id as Types.ObjectId);
        await withRateLimitRetry(() =>
          sendNewsEmail({
            to: email,
            title: news.title,
            excerpt: news.excerpt,
            image: news.image,
            newsUrl: `${frontendBaseUrl()}/actualites`,
            unsubscribeUrl: unsubscribeUrl(token)
          })
        );
      } catch (err) {
        const { code, detail } = describeError(err);
        console.error('Newsletter: echec pour', String(_id), code, detail);
        if (FATAL_CODES.has(code)) {
          await News.updateOne(owned, { $inc: { 'newsletter.failed': remaining }, $set: { 'newsletter.lastError': detail } });
          remaining = 0;
          break;
        }
        await News.updateOne(owned, { $inc: { 'newsletter.failed': 1 }, $set: { 'newsletter.lastError': detail } });
        remaining--;
        await sleep(DELAY_BETWEEN_EMAILS_MS);
        continue;
      }

      await News.updateOne(owned, { $inc: { 'newsletter.sent': 1 }, $addToSet: { newsletterSentTo: _id } });
      remaining--;
      await sleep(DELAY_BETWEEN_EMAILS_MS);
    }
    await finish();
  } catch (err) {
    // Base injoignable, etc. : les abonnes restants comptent comme echecs pour pouvoir relancer.
    console.error('Newsletter: envoi interrompu pour', newsId, err);
    await News.updateOne(owned, { $inc: { 'newsletter.failed': Math.max(remaining, 1) } }).catch(() => undefined);
    await finish({ 'newsletter.lastError': 'Envoi interrompu par une erreur du serveur' }).catch(() => undefined);
  }
};
