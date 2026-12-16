import { Router, Response } from 'express';
import { body, param } from 'express-validator';
import Subscriber from '../models/Subscriber.model';
import { protect, AuthRequest } from '../middleware/auth.middleware';
import { asyncHandler } from '../middleware/asyncHandler';
import { validate } from '../middleware/validate';
import { publicFormLimiter } from '../middleware/rateLimit';
import { sendSubscriptionConfirmation } from '../services/newsletter.service';

const router = Router();

router.post(
  '/',
  publicFormLimiter,
  [body('email').isString().isEmail().withMessage('Email invalide')],
  validate,
  asyncHandler(async (req, res) => {
    const { email } = req.body;
    const normalizedEmail = email.toLowerCase();

    const existing = await Subscriber.findOne({ email: normalizedEmail });
    if (existing?.active) {
      return res.json({ message: 'Vous êtes déjà abonné', alreadySubscribed: true });
    }

    let subscriber = existing;
    if (subscriber) {
      subscriber.active = true;
      await subscriber.save();
    } else {
      try {
        subscriber = await Subscriber.create({ email: normalizedEmail });
      } catch (err) {
        // Deux demandes simultanees pour la meme adresse : l'autre a deja cree l'abonnement.
        if ((err as { code?: number }).code === 11000) {
          return res.json({ message: 'Vous êtes déjà abonné', alreadySubscribed: true });
        }
        throw err;
      }
    }

    const emailSent = await sendSubscriptionConfirmation(subscriber._id.toString(), subscriber.email);
    res.status(existing ? 200 : 201).json({
      message: existing ? 'Reabonnement reussi' : 'Abonnement reussi',
      id: subscriber._id,
      emailSent
    });
  })
);

// Desinscription par le jeton secret du lien recu par e-mail. L'adresse seule ne suffit pas :
// n'importe qui pourrait sinon desabonner quelqu'un d'autre.
router.post(
  '/unsubscribe',
  publicFormLimiter,
  [body('token').isString().matches(/^[A-Za-z0-9_-]{32}$/).withMessage('Lien de désinscription invalide')],
  validate,
  asyncHandler(async (req, res) => {
    const subscriber = await Subscriber.findOneAndUpdate({ unsubscribeToken: req.body.token }, { active: false });
    if (!subscriber) return res.status(404).json({ message: 'Lien de désinscription invalide' });
    res.json({ message: 'Désinscription réussie' });
  })
);

router.get(
  '/',
  protect,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const subscribers = await Subscriber.find().sort({ createdAt: -1 });
    res.json(subscribers);
  })
);

router.put(
  '/:id',
  protect,
  [param('id').isMongoId().withMessage('Identifiant invalide'), body('active').isBoolean().withMessage('Valeur invalide')],
  validate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { active } = req.body;
    const subscriber = await Subscriber.findByIdAndUpdate(req.params.id, { active }, { new: true });
    if (!subscriber) return res.status(404).json({ message: 'Abonne non trouve' });
    res.json(subscriber);
  })
);

router.delete(
  '/:id',
  protect,
  [param('id').isMongoId().withMessage('Identifiant invalide')],
  validate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const subscriber = await Subscriber.findByIdAndDelete(req.params.id);
    if (!subscriber) return res.status(404).json({ message: 'Abonne non trouve' });
    res.json({ message: 'Abonne supprime' });
  })
);

export default router;
