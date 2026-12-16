import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { CheckCircle, Mail, XCircle } from 'lucide-react';
import { subscribersApi } from '../lib/api';

/**
 * Page du lien « Se désinscrire » des e-mails : /desinscription#<jeton>.
 * La désinscription n'a lieu qu'au clic : les antivirus et messageries qui ouvrent
 * les liens à l'avance ne désabonnent donc personne.
 */
export default function UnsubscribePage() {
  const token = useLocation().hash.slice(1);
  const [status, setStatus] = useState<'idle' | 'loading' | 'done' | 'error'>('idle');
  const [error, setError] = useState('');

  useEffect(() => {
    document.title = 'Désinscription de la newsletter — ZOBA';
    return () => {
      document.title = 'Zone Baptiste Agapé — ZOBA';
    };
  }, []);

  const confirm = async () => {
    setStatus('loading');
    try {
      await subscribersApi.unsubscribe(token);
      setStatus('done');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Une erreur est survenue. Réessayez.');
      setStatus('error');
    }
  };

  return (
    <section className="min-h-[70vh] bg-gray-50 flex items-center justify-center px-4 pt-28 pb-16">
      <div className="bg-white rounded-2xl shadow-lg border border-gray-100 max-w-md w-full p-8 text-center">
        {status === 'done' ? (
          <div role="status">
            <CheckCircle size={40} className="text-teal-600 mx-auto mb-4" />
            <h1 className="text-xl font-bold text-teal-800 mb-2">Vous êtes désinscrit</h1>
            <p className="text-gray-500 mb-6">Vous ne recevrez plus notre newsletter.</p>
            <Link to="/" className="btn-primary">Retour à l'accueil</Link>
          </div>
        ) : !token ? (
          <>
            <XCircle size={40} className="text-red-400 mx-auto mb-4" />
            <h1 className="text-xl font-bold text-gray-800 mb-2">Lien incomplet</h1>
            <p className="text-gray-500 mb-6">Utilisez le lien « Se désinscrire » présent dans nos e-mails.</p>
            <Link to="/" className="btn-primary">Retour à l'accueil</Link>
          </>
        ) : (
          <>
            <Mail size={40} className="text-teal-600 mx-auto mb-4" />
            <h1 className="text-xl font-bold text-teal-800 mb-2">Se désinscrire de la newsletter ?</h1>
            <p className="text-gray-500 mb-6">Vous ne recevrez plus nos actualités par e-mail.</p>
            <button onClick={confirm} disabled={status === 'loading'} className="btn-primary w-full justify-center disabled:opacity-60">
              {status === 'loading' ? 'Désinscription...' : 'Confirmer la désinscription'}
            </button>
            {status === 'error' && <p role="alert" className="text-red-600 text-sm mt-4">{error}</p>}
          </>
        )}
      </div>
    </section>
  );
}
