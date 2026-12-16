/** Adresse publique du site pour les liens des e-mails. FRONTEND_URL peut lister plusieurs origines (CORS) : la premiere fait foi. */
export const frontendBaseUrl = (): string =>
  (process.env.FRONTEND_URL || 'http://localhost:5173').split(',')[0].trim().replace(/\/+$/, '');
