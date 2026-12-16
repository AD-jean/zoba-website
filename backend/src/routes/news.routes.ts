import { Router, Response } from 'express';
import { body, param, query } from 'express-validator';
import News from '../models/News.model';
import { protect, hasValidAdminToken, AuthRequest } from '../middleware/auth.middleware';
import { asyncHandler } from '../middleware/asyncHandler';
import { validate } from '../middleware/validate';
import { newsletterSendLimiter } from '../middleware/rateLimit';
import { claimNewsletter, deliverNewsletter, getNewsletterState } from '../services/newsletter.service';

const router = Router();

// La trace d'envoi aux abonnes n'est ecrite que par le service newsletter, jamais par le corps d'une requete.
const editableFields = (body: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(body).filter(([key]) => !key.startsWith('newsletter') && !key.startsWith('$')));

const newsValidators = [
  body('title').isString().trim().notEmpty().withMessage('Titre requis'),
  body('content').isString().trim().notEmpty().withMessage('Contenu requis'),
  body('excerpt').isString().trim().notEmpty().withMessage('Extrait requis'),
  body('image').optional({ values: 'falsy' }).isString().trim(),
  body('category').optional({ values: 'falsy' }).isString().trim(),
  body('published').optional().isBoolean(),
  body('publishedAt').optional({ values: 'falsy' }).isISO8601().withMessage('Date invalide')
];

router.get(
  '/',
  [query('limit').optional().isInt({ min: 1, max: 100 })],
  validate,
  asyncHandler(async (req, res) => {
    const { limit, category } = req.query;
    const filter: Record<string, unknown> = { published: true };

    // Un admin authentifié (jeton vérifié) voit aussi les brouillons.
    const isAdmin = hasValidAdminToken(req);
    if (isAdmin) {
      delete filter.published;
    }

    // typeof string => neutralise une injection d'opérateur MongoDB
    // du type ?category[$ne]=x (req.query.category serait alors un objet).
    if (typeof category === 'string') filter.category = category;

    let query = News.find(filter, isAdmin ? '+newsletter' : undefined).sort({ publishedAt: -1 });
    if (limit) query = query.limit(parseInt(limit as string));

    const news = await query;
    res.json(news);
  })
);

router.get(
  '/:id',
  [param('id').isMongoId().withMessage('Identifiant invalide')],
  validate,
  asyncHandler(async (req, res) => {
    const news = await News.findById(req.params.id);
    if (!news) return res.status(404).json({ message: 'Article non trouve' });
    res.json(news);
  })
);

router.post(
  '/',
  protect,
  newsValidators,
  validate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const news = await News.create(editableFields(req.body));
    res.status(201).json(news);
  })
);

router.put(
  '/:id',
  protect,
  [param('id').isMongoId().withMessage('Identifiant invalide'), ...newsValidators],
  validate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const news = await News.findByIdAndUpdate(req.params.id, editableFields(req.body), { new: true, runValidators: true });
    if (!news) return res.status(404).json({ message: 'Article non trouve' });
    res.json(news);
  })
);

// Nombre de destinataires (pour la confirmation) et avancement de l'envoi.
router.get(
  '/:id/newsletter',
  protect,
  [param('id').isMongoId().withMessage('Identifiant invalide')],
  validate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    res.json(await getNewsletterState(req.params.id));
  })
);

// Envoi aux abonnes, uniquement sur demande de l'admin. Il continue en arriere-plan
// (plusieurs minutes pour des centaines d'abonnes) : le front suit l'avancement ci-dessus.
router.post(
  '/:id/newsletter',
  newsletterSendLimiter,
  protect,
  [param('id').isMongoId().withMessage('Identifiant invalide')],
  validate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const runId = await claimNewsletter(req.params.id);
    void deliverNewsletter(req.params.id, runId);
    res.status(202).json({ message: 'Envoi lance' });
  })
);

router.delete(
  '/:id',
  protect,
  [param('id').isMongoId().withMessage('Identifiant invalide')],
  validate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const news = await News.findByIdAndDelete(req.params.id);
    if (!news) return res.status(404).json({ message: 'Article non trouve' });
    res.json({ message: 'Article supprime' });
  })
);

export default router;
