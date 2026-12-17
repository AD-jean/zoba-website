import { useEffect, useRef, useState } from 'react';
import { Info } from 'lucide-react';
import type { PaypalConfig } from '../lib/api';
import { formatPaypalAmount, formatPaypalRate, loadPayPalScript } from '../lib/paypal';

interface PayPalCheckoutProps {
  config: PaypalConfig;
  /** Montant en F CFA, pour afficher l'equivalent debite par PayPal. */
  amountXof: number;
  /** Cree la commande cote serveur et renvoie son identifiant PayPal. */
  createOrder: () => Promise<string>;
  /** Capture cote serveur ; renvoyer 'retry' si PayPal demande un autre moyen de paiement. */
  onApprove: (orderId: string) => Promise<'retry' | void>;
  onCancel?: () => void;
  onError: (message: string) => void;
}

/**
 * Bouton PayPal integre (SDK JavaScript) : la fenetre PayPal s'ouvre sur la page, sans
 * redirection. Le montant n'est jamais fixe ici : la commande est creee et capturee par
 * le serveur, qui convertit lui-meme le montant en euros.
 */
export default function PayPalCheckout({ config, amountXof, createOrder, onApprove, onCancel, onError }: PayPalCheckoutProps) {
  const container = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  // Les rappels PayPal sont figes au rendu du bouton : on passe par une ref pour toujours
  // appeler les dernieres versions (montant ou coordonnees modifies entre-temps).
  const handlers = useRef({ createOrder, onApprove, onCancel, onError });
  useEffect(() => {
    handlers.current = { createOrder, onApprove, onCancel, onError };
  });

  useEffect(() => {
    let closed = false;
    let buttons: { close: () => Promise<void> } | null = null;

    loadPayPalScript(config.clientId!, config.currency)
      .then(paypal => {
        if (closed || !container.current) return;
        const instance = paypal.Buttons({
          fundingSource: paypal.FUNDING.PAYPAL,
          style: { layout: 'horizontal', color: 'gold', shape: 'rect', label: 'paypal', height: 46, tagline: false },
          createOrder: () => handlers.current.createOrder(),
          onApprove: async (data, actions) => {
            const result = await handlers.current.onApprove(data.orderID);
            if (result === 'retry') return actions.restart();
          },
          onCancel: () => handlers.current.onCancel?.(),
          onError: () => handlers.current.onError("Le paiement PayPal n'a pas pu aboutir. Aucun montant n'a été débité."),
        });
        buttons = instance;
        if (!instance.isEligible()) {
          setState('failed');
          return;
        }
        return instance.render(container.current).then(() => !closed && setState('ready'));
      })
      .catch(() => !closed && setState('failed'));

    return () => {
      closed = true;
      buttons?.close().catch(() => undefined);
    };
  }, [config.clientId, config.currency]);

  return (
    <div>
      <div className="flex gap-2 items-start text-xs text-[#003087] bg-[#0070BA]/5 border border-[#0070BA]/15 rounded-xl p-3 mb-4">
        <Info size={14} className="shrink-0 mt-0.5" />
        <p>
          PayPal ne gère pas le franc CFA : <strong>{amountXof.toLocaleString('fr-FR')} F CFA</strong> seront débités
          en euros, soit <strong>{formatPaypalAmount(amountXof, config)}</strong> (taux fixe {formatPaypalRate(config)}).
          Votre banque peut ajouter ses propres frais de conversion.
        </p>
      </div>

      {state === 'loading' && <div className="h-[46px] rounded-md bg-gray-100 animate-pulse" aria-label="Chargement de PayPal" />}
      {state === 'failed' && (
        <p className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-xl p-4">
          PayPal ne peut pas être chargé pour le moment. Choisissez un autre moyen de paiement ou réessayez plus tard.
        </p>
      )}
      <div ref={container} className={state === 'ready' ? 'relative z-0' : 'hidden'} />

      {config.sandbox && state === 'ready' && (
        <p className="text-[11px] text-gray-400 mt-2">Mode test PayPal (sandbox) : aucun vrai paiement n'est effectué.</p>
      )}
    </div>
  );
}
