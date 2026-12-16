import { Link } from 'react-router-dom';
import { MapPin, Phone, Mail, Facebook, Youtube, Instagram, Heart, Cookie, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { subscribersApi } from '../lib/api';
import { TikTokIcon, WhatsAppIcon } from './icons/BrandIcons';

const COOKIE_NOTICE_KEY = 'zoba-cookie-notice';
const COOKIE_NOTICE_TTL_MS = 365 * 24 * 60 * 60 * 1000;

/**
 * Information cookies. Le site ne dépose aucun cookie de mesure d'audience ni de
 * publicité : seuls des éléments strictement nécessaires (paiement, admin) existent,
 * d'où une simple information (pas de recueil de consentement).
 */
function CookieNotice() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    try {
      const seenAt = Number(localStorage.getItem(COOKIE_NOTICE_KEY));
      if (!seenAt || Date.now() - seenAt > COOKIE_NOTICE_TTL_MS) setVisible(true);
    } catch {
      // stockage indisponible (navigation privée stricte) : on n'affiche rien plutôt que de boucler
    }
  }, []);

  const dismiss = () => {
    try {
      localStorage.setItem(COOKIE_NOTICE_KEY, String(Date.now()));
    } catch {
      // ignore
    }
    setVisible(false);
  };

  if (!visible) return null;

  return (
    <div
      role="region"
      aria-label="Information sur les cookies"
      className="fixed bottom-4 left-4 right-4 sm:right-auto sm:max-w-sm z-40 bg-white text-gray-700 rounded-2xl shadow-2xl border border-gray-100 p-5 animate-fade-in"
    >
      <button onClick={dismiss} aria-label="Fermer" className="absolute top-3 right-3 text-gray-400 hover:text-gray-600">
        <X size={16} />
      </button>
      <div className="flex items-start gap-3">
        <Cookie size={22} className="text-teal-600 flex-shrink-0 mt-0.5" />
        <div className="text-sm leading-relaxed">
          <p className="font-semibold text-gray-900 mb-1">Votre vie privée</p>
          <p>
            Ce site n'utilise aucun cookie publicitaire ni de suivi. Seuls des éléments indispensables au paiement
            sécurisé sont utilisés.{' '}
            <Link to="/confidentialite#cookies" onClick={dismiss} className="text-teal-700 underline whitespace-nowrap">
              En savoir plus
            </Link>
          </p>
          <button onClick={dismiss} className="btn-primary mt-3 !py-2 !px-4 text-sm">
            J'ai compris
          </button>
        </div>
      </div>
    </div>
  );
}

export default function Footer() {
  const [email, setEmail] = useState('');
  const [status, setStatus] = useState<'idle' | 'loading' | 'success' | 'already' | 'error'>('idle');
  const [emailSent, setEmailSent] = useState(false);

  const subscribe = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email) return;
    setStatus('loading');
    try {
      const res = await subscribersApi.subscribe(email);
      setEmailSent(res.emailSent === true);
      setStatus(res.alreadySubscribed ? 'already' : 'success');
      setEmail('');
    } catch {
      setStatus('error');
    }
  };

  return (
    <footer className="bg-teal-900 text-teal-100">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-16">
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-10">
          {/* Brand */}
          <div className="lg:col-span-1">
            <div className="flex items-center gap-3 mb-4">
              <img src="/android-chrome-192x192.png" alt="Logo ZOBA" className="w-10 h-10 rounded-full object-cover" />
              <div>
                <div className="text-white font-bold text-sm font-display">ZONE BAPTISTE</div>
                <div className="text-teal-400 text-xs tracking-widest font-semibold">AGAPÉ — ZOBA</div>
              </div>
            </div>
            <p className="text-sm text-teal-300 leading-relaxed mb-5">
              Fraternité, Foi et Service au sein de la Convention Baptiste du Togo. Ensemble pour la gloire de Dieu.
            </p>
            <div className="flex gap-3">
              <a
                href="#"
                aria-label="Facebook"
                className="w-9 h-9 rounded-lg bg-teal-700 flex items-center justify-center transition-all duration-200 hover:bg-teal-600 hover:-translate-y-0.5 active:scale-95"
              >
                <Facebook size={16} />
              </a>
              <a
                href="#"
                aria-label="Instagram"
                className="w-9 h-9 rounded-lg bg-teal-700 flex items-center justify-center transition-all duration-200 hover:bg-teal-600 hover:-translate-y-0.5 active:scale-95"
              >
                <Instagram size={16} />
              </a>
              <a
                href="#"
                aria-label="TikTok"
                className="w-9 h-9 rounded-lg bg-teal-700 flex items-center justify-center transition-all duration-200 hover:bg-teal-600 hover:-translate-y-0.5 active:scale-95"
              >
                <TikTokIcon size={16} />
              </a>
              <a
                href="#"
                aria-label="Youtube"
                className="w-9 h-9 rounded-lg bg-teal-700 flex items-center justify-center transition-all duration-200 hover:bg-teal-600 hover:-translate-y-0.5 active:scale-95"
              >
                <Youtube size={16} />
              </a>
              <a
                href="#"
                aria-label="WhatsApp"
                target="_blank"
                rel="noopener noreferrer"
                className="w-9 h-9 rounded-lg bg-teal-700 flex items-center justify-center transition-all duration-200 hover:bg-teal-600 hover:-translate-y-0.5 active:scale-95"
              >
                <WhatsAppIcon size={16} />
              </a>
            </div>
          </div>

          {/* Links */}
          <div>
            <h4 className="text-white font-semibold mb-4">Navigation</h4>
            <ul className="space-y-2 text-sm">
              {[
                ['Accueil', '/'],
                ['À propos', '/a-propos'],
                ['Départements', '/departements'],
                ['Activités', '/activites'],
                ['Actualités', '/actualites'],
                ['Galerie', '/galerie'],
                ['Contact', '/contact'],
                ['Faire un don', '/dons'],
              ].map(([label, href]) => (
                <li key={href}>
                  <Link to={href} className="text-teal-300 hover:text-white transition-all duration-200 inline-block hover:translate-x-0.5">
                    {label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>

          {/* Contact */}
          <div>
            <h4 className="text-white font-semibold mb-4">Informations</h4>
            <ul className="space-y-3 text-sm text-teal-300">
              <li className="flex items-start gap-2">
                <MapPin size={14} className="mt-0.5 flex-shrink-0 text-teal-400" />
                Lomé, Togo — Zone Baptiste Agapé
              </li>
              <li className="flex items-center gap-2">
                <Phone size={14} className="flex-shrink-0 text-teal-400" />
                <a href="tel:+22891754415" className="hover:text-white transition-colors">
                  +228 91 75 44 15
                </a>
              </li>
              <li className="flex items-center gap-2">
                <Mail size={14} className="flex-shrink-0 text-teal-400" />
                contact@zoba-cbt.org
              </li>
            </ul>
          </div>

          {/* Newsletter */}
          <div>
            <h4 className="text-white font-semibold mb-4">Newsletter</h4>
            <p className="text-sm text-teal-300 mb-4">
              Restez informé de nos activités et annonces.
            </p>
            {status === 'success' ? (
              <div role="status" className="text-teal-300 text-sm animate-scale-in">
                <p className="flex items-center gap-2">
                  <Heart size={14} className="text-teal-400" />
                  Merci pour votre inscription !
                </p>
                {emailSent && <p className="mt-1 text-xs">Un e-mail de confirmation vient de vous être envoyé.</p>}
              </div>
            ) : status === 'already' ? (
              <p role="status" className="text-teal-300 text-sm flex items-center gap-2 animate-scale-in">
                <Heart size={14} className="text-teal-400" />
                Vous êtes déjà abonné.
              </p>
            ) : (
              <form onSubmit={subscribe} className="space-y-2">
                <input
                  type="email"
                  inputMode="email"
                  autoComplete="email"
                  value={email}
                  onChange={e => setEmail(e.target.value)}
                  placeholder="Votre adresse e-mail"
                  required
                  className="w-full px-3 py-2.5 rounded-lg bg-teal-800 text-white placeholder-teal-400 border border-teal-700 transition-all duration-200 focus:outline-none focus:border-teal-400 text-sm"
                />
                <button
                  type="submit"
                  disabled={status === 'loading'}
                  className="w-full bg-teal-500 text-white px-4 py-2.5 rounded-lg text-sm font-semibold shadow-sm
                             transition-all duration-200 ease-out hover:bg-teal-400 hover:shadow-md hover:-translate-y-0.5
                             active:translate-y-0 active:scale-[0.98] disabled:opacity-60 disabled:hover:translate-y-0"
                >
                  {status === 'loading' ? 'Inscription...' : "S'inscrire"}
                </button>
                {status === 'error' && (
                  <p className="text-red-400 text-xs animate-fade-in">Une erreur est survenue. Réessayez.</p>
                )}
                <p className="text-[11px] text-teal-400 leading-snug">
                  Désinscription possible à tout moment.{' '}
                  <Link to="/confidentialite" className="underline hover:text-white">Confidentialité</Link>
                </p>
              </form>
            )}
          </div>
        </div>

        <div className="mt-12 pt-8 border-t border-teal-800 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-teal-500">
          <p>© {new Date().getFullYear()} Zone Baptiste Agapé — ZOBA. Tous droits réservés.</p>
          <nav aria-label="Informations légales" className="flex gap-4">
            <Link to="/confidentialite" className="hover:text-white transition-colors">Politique de confidentialité</Link>
            <Link to="/confidentialite#cookies" className="hover:text-white transition-colors">Cookies</Link>
          </nav>
        </div>
      </div>
      <CookieNotice />
    </footer>
  );
}
