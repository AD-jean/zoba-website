import { useEffect, useState } from 'react';
import { paymentsApi, type PaypalConfig } from './api';

/** Sous-ensemble du SDK JavaScript PayPal (https://www.paypal.com/sdk/js) utilise par le site. */
export interface PayPalButtonsActions {
  restart: () => Promise<void>;
}

export interface PayPalButtonsOptions {
  fundingSource?: string;
  style?: Record<string, string | number | boolean>;
  createOrder: () => Promise<string>;
  onApprove: (data: { orderID: string }, actions: PayPalButtonsActions) => Promise<void>;
  onCancel?: () => void;
  onError?: (err: unknown) => void;
}

export interface PayPalButtonsInstance {
  render: (container: HTMLElement) => Promise<void>;
  close: () => Promise<void>;
  isEligible: () => boolean;
}

export interface PayPalNamespace {
  Buttons: (options: PayPalButtonsOptions) => PayPalButtonsInstance;
  FUNDING: { PAYPAL: string };
}

declare global {
  interface Window {
    paypal?: PayPalNamespace;
  }
}

let configPromise: Promise<PaypalConfig> | null = null;

/** Configuration publique du bouton, lue une fois sur l'API (client id, devise, taux). */
export function getPaypalConfig(): Promise<PaypalConfig> {
  configPromise ??= paymentsApi.paypalConfig().catch(err => {
    configPromise = null;
    throw err;
  });
  return configPromise;
}

let scriptPromise: Promise<PayPalNamespace> | null = null;

export function loadPayPalScript(clientId: string, currency: string): Promise<PayPalNamespace> {
  if (window.paypal) return Promise.resolve(window.paypal);
  if (scriptPromise) return scriptPromise;

  scriptPromise = new Promise<PayPalNamespace>((resolve, reject) => {
    const params = new URLSearchParams({
      'client-id': clientId,
      currency,
      intent: 'capture',
      components: 'buttons',
      locale: 'fr_FR',
      // Uniquement le bouton PayPal : la carte bancaire passe deja par Stripe sur le site.
      'disable-funding': 'card,credit,paylater,venmo',
    });
    const script = document.createElement('script');
    script.src = `https://www.paypal.com/sdk/js?${params.toString()}`;
    script.async = true;
    script.onload = () => (window.paypal ? resolve(window.paypal) : reject(new Error('PayPal indisponible')));
    script.onerror = () => {
      scriptPromise = null;
      script.remove();
      reject(new Error('PayPal indisponible'));
    };
    document.head.appendChild(script);
  });
  return scriptPromise;
}

/** Montant affiche au payeur, calcule comme le serveur (taux fixe, arrondi au centime). */
export function formatPaypalAmount(amountXof: number, config: PaypalConfig): string {
  const value = Math.round((amountXof / config.xofPerUnit) * 100) / 100;
  return value.toLocaleString('fr-FR', { style: 'currency', currency: config.currency });
}

/** Taux affiche : « 1 € = 655,957 F CFA ». */
export function formatPaypalRate(config: PaypalConfig): string {
  const unit = (1).toLocaleString('fr-FR', { style: 'currency', currency: config.currency, maximumFractionDigits: 0 });
  return `${unit} = ${config.xofPerUnit.toLocaleString('fr-FR', { maximumFractionDigits: 3 })} F CFA`;
}

/** Chargement de la configuration PayPal ; `null` tant qu'elle n'est pas connue. */
export function usePaypalConfig(): PaypalConfig | null | 'unavailable' {
  const [config, setConfig] = useState<PaypalConfig | null | 'unavailable'>(null);
  useEffect(() => {
    let active = true;
    getPaypalConfig()
      .then(c => active && setConfig(c.enabled && c.clientId ? c : 'unavailable'))
      .catch(() => active && setConfig('unavailable'));
    return () => {
      active = false;
    };
  }, []);
  return config;
}
