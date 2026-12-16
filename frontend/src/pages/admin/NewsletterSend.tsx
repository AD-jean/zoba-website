import { useCallback, useEffect, useState } from 'react';
import { Send } from 'lucide-react';
import { newsApi } from '../../lib/api';
import type { News, NewsletterState } from '../../types/database';

const plural = (n: number, word: string) => `${n} ${word}${n > 1 ? 's' : ''}`;
const message = (err: unknown) => (err instanceof Error ? err.message : 'Une erreur est survenue');

/** Envoi d'une actualité aux abonnés : confirmation avec le nombre de destinataires, avancement, résultat. */
export default function NewsletterSend({ news }: { news: News }) {
  const [state, setState] = useState<NewsletterState | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    const next = await newsApi.getNewsletter(news._id);
    setState(next);
    return next;
  }, [news._id]);

  const trace = state ? state.trace : news.newsletter ?? null;
  const interrupted = state?.interrupted ?? false;
  const sending = trace?.status === 'sending' && !interrupted;

  // Suit l'envoi jusqu'à la fin, y compris s'il a été lancé avant un rechargement de la page.
  useEffect(() => {
    if (!sending) return;
    const timer = setInterval(() => {
      refresh().then(() => setError('')).catch(err => setError(message(err)));
    }, 2000);
    return () => clearInterval(timer);
  }, [sending, refresh]);

  const ask = async () => {
    setBusy(true);
    setError('');
    try {
      await refresh();
      setConfirming(true);
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  };

  const send = async () => {
    setBusy(true);
    setError('');
    try {
      await newsApi.sendNewsletter(news._id);
    } catch (err) {
      setError(message(err));
    }
    setConfirming(false);
    await refresh().catch(() => undefined);
    setBusy(false);
  };

  const retry = interrupted || (trace?.status === 'done' && trace.failed > 0);
  const canSend = news.published && !sending && !confirming && (!trace || retry);

  return (
    <div className="mt-2 text-xs space-y-1.5" aria-live="polite">
      {sending && <p className="text-teal-700">Envoi en cours : {plural(trace.sent, 'envoyé')}, {plural(trace.failed, 'échec')}…</p>}
      {interrupted && trace && <p className="text-amber-700">Envoi interrompu après {plural(trace.sent, 'e-mail')}.</p>}
      {trace?.status === 'done' && (
        <p className={trace.failed === 0 ? 'text-green-700' : trace.sent === 0 ? 'text-red-600' : 'text-amber-700'}>
          {trace.sent === 0 ? "Aucun e-mail n'est parti" : `Envoyée à ${plural(trace.sent, 'abonné')}`}
          {trace.failed > 0 && `, ${plural(trace.failed, 'échec')}`}
          {trace.finishedAt && ` (${new Date(trace.finishedAt).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })})`}
          {trace.failed > 0 && trace.lastError && <span className="block text-gray-500 break-words">Dernière erreur : {trace.lastError}</span>}
        </p>
      )}

      {confirming && state && (
        <div className="flex flex-wrap items-center gap-2 p-2.5 bg-teal-50 border border-teal-200 rounded-lg animate-fade-in">
          {state.recipients === 0 ? (
            <span className="text-gray-700">Aucun abonné actif à qui l'envoyer.</span>
          ) : (
            <>
              <span className="text-gray-700">
                Envoyer par e-mail à <strong>{plural(state.recipients, 'abonné')}</strong> {state.recipients > 1 ? 'actifs' : 'actif'} ?
              </span>
              <button onClick={send} disabled={busy} className="px-2.5 py-1 rounded-full font-medium bg-teal-700 text-white hover:bg-teal-800 disabled:opacity-60">
                {busy ? 'Lancement…' : 'Confirmer'}
              </button>
            </>
          )}
          <button onClick={() => setConfirming(false)} disabled={busy} className="px-2.5 py-1 rounded-full font-medium text-gray-600 hover:bg-gray-100">
            {state.recipients === 0 ? 'Fermer' : 'Annuler'}
          </button>
        </div>
      )}

      {canSend && (
        <button onClick={ask} disabled={busy} className="inline-flex items-center gap-1.5 font-medium text-teal-700 hover:text-teal-900 hover:underline disabled:opacity-60">
          <Send size={12} /> {retry ? 'Renvoyer à ceux qui ne l\'ont pas reçue' : 'Envoyer aux abonnés'}
        </button>
      )}
      {error && <p role="alert" className="text-red-600">{error}</p>}
    </div>
  );
}
