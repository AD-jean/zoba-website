import nodemailer, { Transporter } from 'nodemailer';
import { Resend } from 'resend';
import { MailError } from '../utils/AppError';

// Deux fournisseurs possibles, choisis selon les variables definies :
//  1. Gmail en SMTP (GMAIL_USER + GMAIL_APP_PASSWORD) : pas besoin de nom de domaine ;
//  2. Resend (RESEND_API_KEY + EMAIL_FROM sur un domaine verifie chez Resend).
// Attention : les services Render gratuits bloquent les ports SMTP sortants (25, 465, 587).
// Gmail SMTP ne fonctionne donc que sur une instance payante (ou en local).

export const SENDER_NAME = 'Zone Baptiste Agapé';

export interface MailAttachment {
  filename: string;
  content: Buffer;
  contentType: string;
  contentId: string;
}

export interface Mail {
  to: string;
  subject: string;
  html: string;
  attachments?: MailAttachment[];
}

let resendClient: Resend | null = null;
let gmailTransport: { user: string; transport: Transporter } | null = null;

const getGmailTransport = (user: string, pass: string): Transporter => {
  if (!gmailTransport || gmailTransport.user !== user) {
    gmailTransport = {
      user,
      transport: nodemailer.createTransport({
        host: 'smtp.gmail.com',
        port: 465,
        secure: true,
        auth: { user, pass },
        // Delais courts : si le port SMTP est bloque par l'hebergeur, on echoue vite au lieu de
        // faire attendre l'inscription pendant plusieurs minutes.
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 20_000
      })
    };
  }
  return gmailTransport.transport;
};

const sendWithGmail = async (mail: Mail, user: string, pass: string): Promise<void> => {
  try {
    await getGmailTransport(user, pass).sendMail({
      from: { name: SENDER_NAME, address: user },
      to: mail.to,
      subject: mail.subject,
      html: mail.html,
      attachments: mail.attachments?.map(a => ({
        filename: a.filename,
        content: a.content,
        contentType: a.contentType,
        cid: a.contentId
      }))
    });
  } catch (err) {
    const e = err as { code?: string; responseCode?: number; message?: string };
    // Jamais le mot de passe : seulement le code et le message renvoyes par le serveur SMTP.
    console.error('Gmail SMTP a refuse l\'envoi:', e.code, e.responseCode, e.message, '| user =', user);
    throw new MailError(502, "Impossible d'envoyer l'email", e.code ?? 'smtp_error', e.message ?? 'Erreur SMTP');
  }
};

const sendWithResend = async (mail: Mail, apiKey: string): Promise<void> => {
  const from = process.env.EMAIL_FROM;
  if (!from) {
    throw new MailError(500, 'Envoi d\'email indisponible (EMAIL_FROM non configure)', 'not_configured', 'EMAIL_FROM non configure');
  }
  if (!resendClient) resendClient = new Resend(apiKey);
  const { error } = await resendClient.emails.send({ from, ...mail });
  if (error) {
    // Le detail de Resend (ex. « domain is not verified ») est indispensable pour diagnostiquer
    // un mail qui n'arrive pas : on le journalise, sans l'exposer au client.
    console.error('Resend a refuse l\'envoi:', error.name, error.message, '| from =', from);
    throw new MailError(502, "Impossible d'envoyer l'email", error.name, error.message);
  }
};

/** Envoie un e-mail via Gmail SMTP si configure, sinon via Resend. Leve une AppError en cas d'echec. */
export const sendMail = async (mail: Mail): Promise<void> => {
  const user = process.env.GMAIL_USER?.trim();
  const pass = process.env.GMAIL_APP_PASSWORD?.replace(/\s+/g, '');
  if (user && pass) return sendWithGmail(mail, user, pass);

  const apiKey = process.env.RESEND_API_KEY;
  if (apiKey) return sendWithResend(mail, apiKey);

  console.error('Aucun fournisseur e-mail configure (GMAIL_USER/GMAIL_APP_PASSWORD ou RESEND_API_KEY)');
  throw new MailError(500, "Envoi d'email indisponible (aucun fournisseur configure)", 'not_configured', 'Aucun fournisseur configure');
};

// Les noms, titres et lieux viennent de saisies utilisateur/admin : on les echappe avant
// de les injecter dans le HTML du mail (sinon un nom du type "<a href=...>" s'afficherait
// comme un vrai lien dans la boite du destinataire).
export const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

export const QR_CONTENT_ID = 'billet-qr';

interface TicketEmailParams {
  to: string;
  name: string;
  activityTitle: string;
  activityDate?: string;
  activityLocation: string;
  ticketUrl: string;
  /** PNG du QR code. Envoye en piece jointe inline (cid:) : Gmail/Outlook bloquent les images data:. */
  qrPng: Buffer;
}

export const sendTicketEmail = async ({
  to,
  name,
  activityTitle,
  activityDate,
  activityLocation,
  ticketUrl,
  qrPng
}: TicketEmailParams): Promise<void> => {
  const title = escapeHtml(activityTitle);
  const html = `
    <div style="font-family: sans-serif; max-width: 480px; margin: 0 auto; color: #1f2937;">
      <h2 style="color: #0f766e;">Votre billet — ${title}</h2>
      <p>Bonjour ${escapeHtml(name)},</p>
      <p>Votre inscription est confirmée. Présentez ce billet (à l'écran ou imprimé) à l'entrée.</p>
      <table style="width: 100%; margin: 16px 0; font-size: 14px;">
        ${activityDate ? `<tr><td style="padding:4px 0;color:#6b7280;">Date</td><td>${escapeHtml(activityDate)}</td></tr>` : ''}
        <tr><td style="padding:4px 0;color:#6b7280;">Lieu</td><td>${escapeHtml(activityLocation)}</td></tr>
      </table>
      <div style="text-align: center; margin: 24px 0;">
        <img src="cid:${QR_CONTENT_ID}" alt="QR code du billet" width="240" height="240" />
      </div>
      <p style="text-align: center;"><a href="${escapeHtml(ticketUrl)}" style="color:#0f766e;">Voir mon billet en ligne</a></p>
      <p style="color:#9ca3af; font-size: 12px; margin-top: 24px;">Zone Baptiste Agapé — ZOBA</p>
    </div>
  `;

  await sendMail({
    to,
    subject: `Votre billet — ${activityTitle}`,
    html,
    attachments: [
      { filename: 'billet-qr.png', content: qrPng, contentType: 'image/png', contentId: QR_CONTENT_ID }
    ]
  });
};

interface DonationReceiptParams {
  to: string;
  name?: string;
  amount: number;
  currency: string;
  reference: string;
  date: Date;
}

export const sendDonationReceiptEmail = async ({
  to,
  name,
  amount,
  currency,
  reference,
  date
}: DonationReceiptParams): Promise<void> => {
  const formattedAmount = `${amount.toLocaleString('fr-FR')} ${escapeHtml(currency)}`;
  const html = `
    <div style="font-family: sans-serif; max-width: 480px; margin: 0 auto; color: #1f2937;">
      <h2 style="color: #0f766e;">Merci pour votre don</h2>
      <p>Bonjour${name ? ` ${escapeHtml(name)}` : ''},</p>
      <p>Nous avons bien reçu votre don. Que Dieu vous bénisse pour votre générosité.</p>
      <table style="width: 100%; margin: 16px 0; font-size: 14px;">
        <tr><td style="padding:4px 0;color:#6b7280;">Montant</td><td><strong>${formattedAmount}</strong></td></tr>
        <tr><td style="padding:4px 0;color:#6b7280;">Date</td><td>${date.toLocaleDateString('fr-FR')}</td></tr>
        <tr><td style="padding:4px 0;color:#6b7280;">Référence</td><td>${escapeHtml(reference)}</td></tr>
      </table>
      <p style="color:#9ca3af; font-size: 12px; margin-top: 24px;">Zone Baptiste Agapé — ZOBA. Conservez ce message comme justificatif de votre don.</p>
    </div>
  `;

  await sendMail({ to, subject: 'Merci pour votre don — Zone Baptiste Agapé', html });
};

const newsletterFooter = (unsubscribeUrl: string): string => `
      <p style="color:#6b7280; font-size: 12px; margin-top: 32px; border-top: 1px solid #e5e7eb; padding-top: 12px;">
        Zone Baptiste Agapé — ZOBA. Vous recevez ce message car cette adresse est abonnée à notre newsletter.<br />
        <a href="${escapeHtml(unsubscribeUrl)}" style="color:#6b7280;">Se désinscrire</a>
      </p>`;

interface SubscriptionEmailParams {
  to: string;
  unsubscribeUrl: string;
}

export const sendSubscriptionEmail = async ({ to, unsubscribeUrl }: SubscriptionEmailParams): Promise<void> => {
  await sendMail({
    to,
    subject: 'Votre abonnement à la newsletter — Zone Baptiste Agapé',
    html: `
    <div style="font-family: sans-serif; max-width: 560px; margin: 0 auto; color: #1f2937;">
      <h2 style="color: #0f766e;">Merci pour votre abonnement</h2>
      <p>Vous recevrez désormais nos actualités à cette adresse.</p>
      <p>Si vous n'êtes pas à l'origine de cet abonnement, désinscrivez-vous avec le lien ci-dessous.</p>
      ${newsletterFooter(unsubscribeUrl)}
    </div>`
  });
};

interface NewsEmailParams {
  to: string;
  title: string;
  excerpt: string;
  image?: string;
  newsUrl: string;
  unsubscribeUrl: string;
}

export const sendNewsEmail = async ({ to, title, excerpt, image, newsUrl, unsubscribeUrl }: NewsEmailParams): Promise<void> => {
  const picture = image && /^https:\/\//i.test(image)
    ? `<img src="${escapeHtml(image)}" alt="" width="560" style="width:100%; max-width:560px; height:auto; border-radius:8px;" />`
    : '';
  await sendMail({
    to,
    // Un sujet tient sur une seule ligne.
    subject: title.replace(/\s+/g, ' ').trim(),
    html: `
    <div style="font-family: sans-serif; max-width: 560px; margin: 0 auto; color: #1f2937;">
      ${picture}
      <h2 style="color: #0f766e;">${escapeHtml(title)}</h2>
      <p style="line-height: 1.6;">${escapeHtml(excerpt).replace(/\r?\n/g, '<br />')}</p>
      <p><a href="${escapeHtml(newsUrl)}" style="color:#0f766e; font-weight: bold;">Lire l'actualité sur le site</a></p>
      ${newsletterFooter(unsubscribeUrl)}
    </div>`
  });
};
