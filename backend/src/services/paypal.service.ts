import { AppError } from '../utils/AppError';

/**
 * PayPal (Orders API v2). Le franc CFA (XOF) n'est pas une devise PayPal : les montants
 * du site restent en XOF et sont convertis en EUR au taux fixe legal (1 EUR = 655,957 XOF,
 * parite garantie par la BCEAO), uniquement au moment de creer la commande PayPal.
 */
export const PAYPAL_CURRENCY = 'EUR';
export const XOF_PER_EUR = 655.957;

/** Montant PayPal (chaine a 2 decimales) correspondant a un montant en XOF. */
export const xofToPaypalValue = (amountXof: number): string => {
  const cents = Math.round((amountXof / XOF_PER_EUR) * 100);
  if (!Number.isFinite(cents) || cents < 1) {
    throw new AppError(400, 'Montant trop faible pour un paiement PayPal');
  }
  return (cents / 100).toFixed(2);
};

export const isConfigured = (): boolean => !!(process.env.PAYPAL_CLIENT_ID && process.env.PAYPAL_CLIENT_SECRET);

export const getBaseUrl = (): string => {
  // PAYPAL_API_BASE : uniquement pour les tests locaux (faux serveur PayPal).
  if (process.env.PAYPAL_API_BASE) return process.env.PAYPAL_API_BASE.replace(/\/+$/, '');
  return process.env.PAYPAL_ENV === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com';
};

/** Configuration publique pour le bouton (le client id n'est pas secret). */
export const publicConfig = () => ({
  enabled: isConfigured(),
  clientId: isConfigured() ? process.env.PAYPAL_CLIENT_ID : undefined,
  currency: PAYPAL_CURRENCY,
  xofPerUnit: XOF_PER_EUR,
  sandbox: process.env.PAYPAL_ENV !== 'live'
});

let cachedToken: { value: string; expiresAt: number; key: string } | null = null;

const getAccessToken = async (): Promise<string> => {
  const clientId = process.env.PAYPAL_CLIENT_ID;
  const secret = process.env.PAYPAL_CLIENT_SECRET;
  if (!clientId || !secret) {
    throw new AppError(500, 'Paiement PayPal indisponible (PayPal non configure)');
  }
  const key = `${getBaseUrl()}|${clientId}`;
  if (cachedToken && cachedToken.key === key && cachedToken.expiresAt > Date.now()) {
    return cachedToken.value;
  }

  const res = await fetch(`${getBaseUrl()}/v1/oauth2/token`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${clientId}:${secret}`).toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: 'grant_type=client_credentials'
  });
  if (!res.ok) {
    throw new AppError(502, 'Connexion a PayPal impossible');
  }
  const body = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!body.access_token) {
    throw new AppError(502, 'Connexion a PayPal impossible');
  }
  // Marge d'une minute avant l'expiration annoncee.
  cachedToken = { value: body.access_token, key, expiresAt: Date.now() + Math.max(0, (body.expires_in ?? 0) - 60) * 1000 };
  return body.access_token;
};

/** Reinitialise le jeton en cache (tests). */
export const resetTokenCache = (): void => {
  cachedToken = null;
};

const api = async <T>(path: string, init: { method: string; body?: string; requestId?: string }): Promise<{ status: number; body: T }> => {
  const token = await getAccessToken();
  const res = await fetch(`${getBaseUrl()}${path}`, {
    method: init.method,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      // Idempotence : un nouvel essai avec le meme identifiant ne cree ni ne capture deux fois.
      ...(init.requestId ? { 'PayPal-Request-Id': init.requestId } : {})
    },
    body: init.body
  });
  const text = await res.text();
  let body: T;
  try {
    body = (text ? JSON.parse(text) : {}) as T;
  } catch {
    body = {} as T;
  }
  return { status: res.status, body };
};

interface Money {
  currency_code: string;
  value: string;
}

interface PaypalCapture {
  id: string;
  status: string;
  amount?: Money;
  custom_id?: string;
}

interface PaypalOrder {
  id: string;
  status: string;
  purchase_units?: { custom_id?: string; amount?: Money; payments?: { captures?: PaypalCapture[] } }[];
  details?: { issue?: string }[];
}

interface CreateOrderParams {
  value: string;
  /** Reference interne, ex. "donation:<id>" ; renvoyee par PayPal dans les webhooks. */
  customId: string;
  description: string;
  requestId: string;
}

export const createOrder = async ({ value, customId, description, requestId }: CreateOrderParams): Promise<string> => {
  const { status, body } = await api<PaypalOrder>('/v2/checkout/orders', {
    method: 'POST',
    requestId,
    body: JSON.stringify({
      intent: 'CAPTURE',
      purchase_units: [
        {
          custom_id: customId,
          description: description.slice(0, 127),
          amount: { currency_code: PAYPAL_CURRENCY, value }
        }
      ],
      payment_source: {
        paypal: {
          experience_context: {
            brand_name: 'Zone Baptiste Agape',
            shipping_preference: 'NO_SHIPPING',
            user_action: 'PAY_NOW',
            locale: 'fr-FR'
          }
        }
      }
    })
  });
  if (status >= 300 || !body.id) {
    throw new AppError(502, 'Impossible de creer le paiement PayPal');
  }
  return body.id;
};

export interface CaptureResult {
  /** completed : argent encaisse ; declined : refuse ; pending : en attente chez PayPal. */
  outcome: 'completed' | 'declined' | 'pending';
  captureId?: string;
  amount?: Money;
}

const fromCapture = (capture: PaypalCapture | undefined): CaptureResult => {
  if (!capture) return { outcome: 'pending' };
  const outcome = capture.status === 'COMPLETED' ? 'completed' : capture.status === 'DECLINED' || capture.status === 'FAILED' ? 'declined' : 'pending';
  return { outcome, captureId: capture.id, amount: capture.amount };
};

const firstCapture = (order: PaypalOrder): PaypalCapture | undefined => order.purchase_units?.[0]?.payments?.captures?.[0];

/** Etat d'une commande, lu chez PayPal (verification au retour, sans se fier au navigateur). */
export const getOrderState = async (orderId: string): Promise<CaptureResult & { orderStatus: string }> => {
  const { status, body } = await api<PaypalOrder>(`/v2/checkout/orders/${encodeURIComponent(orderId)}`, { method: 'GET' });
  if (status >= 300) {
    throw new AppError(502, 'Impossible de verifier le paiement PayPal');
  }
  if (body.status === 'VOIDED') return { orderStatus: body.status, outcome: 'declined' };
  return { orderStatus: body.status, ...fromCapture(firstCapture(body)) };
};

/**
 * Capture une commande approuvee par l'acheteur. Une commande deja capturee (double clic,
 * webhook arrive avant) n'est pas une erreur : on relit son etat.
 */
export const captureOrder = async (orderId: string, requestId: string): Promise<CaptureResult> => {
  const { status, body } = await api<PaypalOrder>(`/v2/checkout/orders/${encodeURIComponent(orderId)}/capture`, {
    method: 'POST',
    requestId
  });
  if (status < 300) return fromCapture(firstCapture(body));

  const issue = body.details?.[0]?.issue;
  if (issue === 'ORDER_ALREADY_CAPTURED') return getOrderState(orderId);
  // Moyen de paiement refuse : l'acheteur peut en choisir un autre dans la fenetre PayPal.
  if (issue === 'INSTRUMENT_DECLINED' || issue === 'PAYER_ACTION_REQUIRED') {
    throw new AppError(402, 'Paiement refuse par PayPal. Choisissez un autre moyen de paiement.');
  }
  throw new AppError(502, 'Impossible de finaliser le paiement PayPal');
};

export interface PaypalWebhookEvent {
  id: string;
  event_type: string;
  resource?: PaypalCapture & { supplementary_data?: { related_ids?: { order_id?: string } } };
}

/**
 * Verifie un webhook aupres de PayPal (POST /v1/notifications/verify-webhook-signature).
 * L'evenement est renvoye octet pour octet : PayPal recommande de ne pas re-serialiser
 * le corps, la verification pourrait echouer.
 */
export const verifyWebhook = async (rawBody: string, headers: Record<string, string | string[] | undefined>): Promise<PaypalWebhookEvent> => {
  const webhookId = process.env.PAYPAL_WEBHOOK_ID;
  if (!webhookId) {
    throw new AppError(500, 'Webhook PayPal non configure');
  }
  const h = (name: string): string => {
    const value = headers[name];
    if (typeof value !== 'string' || !value) throw new AppError(400, 'Signature webhook manquante');
    return value;
  };
  const fields = {
    auth_algo: h('paypal-auth-algo'),
    cert_url: h('paypal-cert-url'),
    transmission_id: h('paypal-transmission-id'),
    transmission_sig: h('paypal-transmission-sig'),
    transmission_time: h('paypal-transmission-time'),
    webhook_id: webhookId
  };

  let event: PaypalWebhookEvent;
  try {
    event = JSON.parse(rawBody) as PaypalWebhookEvent;
  } catch {
    throw new AppError(400, 'Corps du webhook invalide');
  }

  const payload = `${JSON.stringify(fields).slice(0, -1)},"webhook_event":${rawBody}}`;
  const { status, body } = await api<{ verification_status?: string }>('/v1/notifications/verify-webhook-signature', {
    method: 'POST',
    body: payload
  });
  if (status >= 300) {
    throw new AppError(502, 'Verification du webhook PayPal impossible');
  }
  if (body.verification_status !== 'SUCCESS') {
    throw new AppError(400, 'Signature webhook invalide');
  }
  return event;
};

/** Montant capture identique a celui de la commande creee par le serveur ? */
export const sameAmount = (amount: Money | undefined, expectedValue?: string): boolean =>
  !!amount && !!expectedValue && amount.currency_code === PAYPAL_CURRENCY && Number(amount.value) === Number(expectedValue);
