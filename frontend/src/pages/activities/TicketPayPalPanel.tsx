import { useEffect, useRef, useState } from 'react';
import { Wallet } from 'lucide-react';
import { errorStatus, registrationsApi, type TicketPaymentResult } from '../../lib/api';
import PayPalCheckout from '../../components/PayPalCheckout';
import { usePaypalConfig } from '../../lib/paypal';

interface TicketPayPalPanelProps {
  activityId: string;
  price: number;
  name: string;
  email: string;
  phone: string;
  onResult: (result: TicketPaymentResult) => void;
}

/** Paiement d'un billet par PayPal ; ne s'affiche pas si PayPal n'est pas configure. */
export default function TicketPayPalPanel({ activityId, price, name, email, phone, onResult }: TicketPayPalPanelProps) {
  const config = usePaypalConfig();
  const [error, setError] = useState<string | null>(null);
  const registrationId = useRef<string | null>(null);
  const latest = useRef({ name, email, phone });
  useEffect(() => {
    latest.current = { name, email, phone };
  });

  if (!config || config === 'unavailable') return null;

  const createOrder = async () => {
    setError(null);
    try {
      const order = await registrationsApi.paypalOrder({ activityId, ...latest.current });
      registrationId.current = order.id;
      return order.orderId;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Impossible d'initialiser le paiement PayPal.");
      throw err;
    }
  };

  const onApprove = async (orderId: string) => {
    try {
      const res = await registrationsApi.paypalCapture(orderId);
      if (res.paymentStatus === 'failed') {
        onResult({ registrationId: res.id, kind: 'failed', message: "Le paiement PayPal a été refusé. Aucun montant n'a été débité." });
        return;
      }
      onResult({ registrationId: res.id, kind: res.paymentStatus === 'paid' ? 'paid' : 'processing' });
    } catch (err) {
      if (errorStatus(err) === 402) return 'retry' as const;
      if (registrationId.current) {
        // Verification serveur : le message final viendra du statut reel du billet.
        onResult({ registrationId: registrationId.current, kind: 'processing' });
        return;
      }
      setError("Le paiement n'a pas pu être finalisé. Veuillez réessayer.");
    }
  };

  return (
    <>
      <div className="flex items-center gap-3 text-xs text-gray-400">
        <div className="flex-1 h-px bg-gray-200" /> OU <div className="flex-1 h-px bg-gray-200" />
      </div>
      <div className="rounded-2xl border-2 border-[#0070BA]/20 bg-white p-6 animate-fade-in">
        <div className="flex items-center gap-2 mb-4">
          <Wallet size={20} className="text-[#0070BA]" />
          <h4 className="font-bold text-[#003087]">Compte PayPal</h4>
        </div>
        {error && <p role="alert" className="text-red-500 text-sm mb-3 animate-fade-in">{error}</p>}
        <PayPalCheckout
          config={config}
          amountXof={price}
          createOrder={createOrder}
          onApprove={onApprove}
          onCancel={() => setError(null)}
          onError={message => setError(current => current ?? message)}
        />
      </div>
    </>
  );
}
