import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Wallet } from 'lucide-react';
import { donationsApi, errorStatus } from '../../lib/api';
import PayPalCheckout from '../../components/PayPalCheckout';
import { usePaypalConfig } from '../../lib/paypal';

interface PayPalPanelProps {
  amount: number;
}

export default function PayPalPanel({ amount }: PayPalPanelProps) {
  const navigate = useNavigate();
  const config = usePaypalConfig();
  const [donor, setDonor] = useState({ name: '', email: '' });
  const [error, setError] = useState<string | null>(null);
  const latest = useRef({ amount, donor });
  useEffect(() => {
    latest.current = { amount, donor };
  });

  const createOrder = async () => {
    setError(null);
    const { amount: current, donor: d } = latest.current;
    try {
      const order = await donationsApi.paypalOrder({
        amount: current,
        donorName: d.name || undefined,
        donorEmail: d.email || undefined,
      });
      return order.orderId;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Impossible d'initialiser le paiement PayPal.");
      throw err;
    }
  };

  const onApprove = async (orderId: string) => {
    try {
      const res = await donationsApi.paypalCapture(orderId);
      // La page de retour interroge le serveur et affiche le message (validé, refusé, en cours).
      navigate(`/dons/retour/${res.id}`);
    } catch (err) {
      if (errorStatus(err) === 402) return 'retry' as const;
      setError("Le paiement n'a pas pu être finalisé. Si votre compte a été débité, contactez-nous avec la date du don.");
    }
  };

  return (
    <div className="rounded-2xl border-2 border-[#0070BA]/20 bg-white p-6 animate-fade-in">
      <div className="flex items-center gap-2 mb-4">
        <Wallet size={20} className="text-[#0070BA]" />
        <h4 className="font-bold text-[#003087]">Compte PayPal</h4>
      </div>

      {config === null && <div className="h-24 rounded-xl bg-gray-100 animate-pulse" />}
      {config === 'unavailable' && (
        <p className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-xl p-4">
          Le paiement PayPal n'est pas encore disponible. Choisissez la carte bancaire ou le Mobile Money.
        </p>
      )}
      {config && config !== 'unavailable' && (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-4">
            <input
              autoComplete="name"
              value={donor.name}
              onChange={e => setDonor(d => ({ ...d, name: e.target.value }))}
              placeholder="Nom complet (optionnel)"
              className="w-full border border-gray-300 rounded-xl px-4 py-2.5 text-sm transition-all duration-200 focus:outline-none focus:ring-2 focus:ring-[#0070BA]"
            />
            <input
              type="email"
              inputMode="email"
              autoComplete="email"
              value={donor.email}
              onChange={e => setDonor(d => ({ ...d, email: e.target.value }))}
              placeholder="E-mail pour le reçu (optionnel)"
              className="w-full border border-gray-300 rounded-xl px-4 py-2.5 text-sm transition-all duration-200 focus:outline-none focus:ring-2 focus:ring-[#0070BA]"
            />
          </div>

          {error && <p role="alert" className="text-red-500 text-sm mb-3 animate-fade-in">{error}</p>}

          <PayPalCheckout
            config={config}
            amountXof={amount}
            createOrder={createOrder}
            onApprove={onApprove}
            onCancel={() => setError(null)}
            onError={message => setError(current => current ?? message)}
          />

          <p className="text-xs text-gray-400 mt-4">
            La fenêtre sécurisée de PayPal s'ouvre sur cette page. Vos identifiants PayPal ne transitent jamais par nos serveurs.
          </p>
        </>
      )}
    </div>
  );
}
