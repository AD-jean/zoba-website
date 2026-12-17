import { Router, Response } from 'express';
import { body, param, query } from 'express-validator';
import Donation from '../models/Donation.model';
import { protect, AuthRequest } from '../middleware/auth.middleware';
import { asyncHandler } from '../middleware/asyncHandler';
import { validate } from '../middleware/validate';
import { publicFormLimiter, paymentStatusLimiter } from '../middleware/rateLimit';
import * as stripeService from '../services/stripe.service';
import * as fedapayService from '../services/fedapay.service';
import * as paypalService from '../services/paypal.service';
import { AppError } from '../utils/AppError';
import * as donationService from '../services/donation.service';

const router = Router();

const ALLOWED_CURRENCIES = ['XOF'];
const MAX_AMOUNT = 5_000_000;

const donorFieldValidators = [
  body('donorEmail').optional({ values: 'falsy' }).isEmail().withMessage('Email invalide'),
  body('donorName').optional({ values: 'falsy' }).isString().trim().isLength({ max: 200 }),
  body('donorPhone').optional({ values: 'falsy' }).isString().trim().isLength({ max: 30 })
];

router.post(
  '/',
  publicFormLimiter,
  [
    body('amount').isFloat({ gt: 0, lt: MAX_AMOUNT }).withMessage('Montant invalide'),
    body('currency').optional().isIn(ALLOWED_CURRENCIES).withMessage('Devise non supportee'),
    body('paymentMethod').isString().trim().notEmpty().withMessage('Mode de paiement requis'),
    body('message').optional({ values: 'falsy' }).isString().trim().isLength({ max: 1000 }),
    ...donorFieldValidators
  ],
  validate,
  asyncHandler(async (req, res) => {
    const { amount, currency, paymentMethod, donorName, donorEmail, donorPhone, message } = req.body;
    const donation = await Donation.create({
      amount,
      currency: currency || 'XOF',
      paymentMethod,
      donorName,
      donorEmail,
      donorPhone,
      message
    });
    res.status(201).json({ message: 'Don enregistre', id: donation._id });
  })
);

router.get(
  '/',
  protect,
  [query('status').optional().isIn(['pending', 'completed', 'failed'])],
  validate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { status } = req.query;
    const filter: Record<string, unknown> = {};
    if (status) filter.status = status;
    const donations = await Donation.find(filter).sort({ createdAt: -1 });
    res.json(donations);
  })
);

router.get(
  '/stats',
  protect,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const stats = await Donation.aggregate([
      { $match: { status: 'completed' } },
      {
        $group: {
          _id: null,
          totalAmount: { $sum: '$amount' },
          count: { $sum: 1 },
          avgAmount: { $avg: '$amount' }
        }
      }
    ]);
    res.json(stats[0] || { totalAmount: 0, count: 0, avgAmount: 0 });
  })
);

router.put(
  '/:id',
  protect,
  [param('id').isMongoId().withMessage('Identifiant invalide'), body('status').isIn(['pending', 'completed', 'failed'])],
  validate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { status } = req.body;
    const donation = await Donation.findByIdAndUpdate(req.params.id, { status }, { new: true });
    if (!donation) return res.status(404).json({ message: 'Don non trouve' });
    res.json(donation);
  })
);

router.delete(
  '/:id',
  protect,
  [param('id').isMongoId().withMessage('Identifiant invalide')],
  validate,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const donation = await Donation.findByIdAndDelete(req.params.id);
    if (!donation) return res.status(404).json({ message: 'Don non trouve' });
    res.json({ message: 'Don supprime' });
  })
);

router.post(
  '/checkout',
  publicFormLimiter,
  [
    body('amount').isFloat({ gt: 0, lt: MAX_AMOUNT }).withMessage('Montant invalide'),
    body('currency').optional().isIn(ALLOWED_CURRENCIES).withMessage('Devise non supportee'),
    body('provider').isIn(['stripe', 'fedapay']).withMessage('Fournisseur de paiement invalide'),
    ...donorFieldValidators
  ],
  validate,
  asyncHandler(async (req, res) => {
    const { amount, currency, provider, donorName, donorEmail, donorPhone } = req.body;
    const finalCurrency = currency || 'XOF';

    const donation = await Donation.create({
      amount,
      currency: finalCurrency,
      paymentMethod: provider === 'stripe' ? 'Stripe' : 'FedaPay',
      provider,
      donorName,
      donorEmail,
      donorPhone,
      status: 'pending'
    });

    const frontendUrl = (process.env.FRONTEND_URL || 'http://localhost:5173').split(',')[0].trim();
    // Page de retour propre a ce don : le front y interroge GET /donations/:id/status pour
    // afficher "paiement accepte / refuse" selon le statut reel (jamais selon l'URL seule).
    // Chemin sans query string : FedaPay ajoute lui-meme ?id=...&status=... a l'URL de rappel.
    const returnUrl = `${frontendUrl}/dons/retour/${donation._id.toString()}`;

    try {
      if (provider === 'stripe') {
        const session = await stripeService.createCheckoutSession({
          amount,
          currency: finalCurrency,
          metadata: { donationId: donation._id.toString() },
          donorEmail,
          successUrl: returnUrl,
          cancelUrl: `${returnUrl}?annule=1`
        });
        donation.stripeCheckoutSessionId = session.id;
        await donation.save();
        return res.json({ provider: 'stripe', url: session.url });
      }

      const transactionId = await fedapayService.createTransaction({
        amount,
        currency: finalCurrency,
        description: donorName ? `Don ZOBA - ${donorName}` : 'Don ZOBA',
        metadata: { donationId: donation._id.toString() },
        donorName,
        donorEmail,
        donorPhone,
        callbackUrl: returnUrl
      });
      donation.fedapayTransactionId = String(transactionId);
      await donation.save();
      const url = await fedapayService.generateCheckoutUrl(transactionId);
      return res.json({ provider: 'fedapay', url });
    } catch (err) {
      donation.status = 'failed';
      await donation.save();
      throw err;
    }
  })
);

// --- PayPal (boutons integres) : la commande est creee et capturee ici, jamais par le navigateur.

router.post(
  '/paypal/order',
  publicFormLimiter,
  [body('amount').isInt({ min: 100, max: MAX_AMOUNT - 1 }).withMessage('Montant invalide'), ...donorFieldValidators],
  validate,
  asyncHandler(async (req, res) => {
    if (!paypalService.isConfigured()) throw new AppError(503, 'Paiement PayPal indisponible');
    const amount = Number(req.body.amount);
    const { donorName, donorEmail } = req.body;
    // Montant PayPal calcule ici depuis le montant en XOF (taux fixe), jamais recu du navigateur.
    const paypalAmount = paypalService.xofToPaypalValue(amount);

    const donation = await Donation.create({
      amount,
      currency: 'XOF',
      paymentMethod: 'PayPal',
      provider: 'paypal',
      donorName,
      donorEmail,
      status: 'pending',
      paypalAmount,
      paypalCurrency: paypalService.PAYPAL_CURRENCY
    });
    const donationId = donation._id.toString();

    try {
      const orderId = await paypalService.createOrder({
        value: paypalAmount,
        customId: `donation:${donationId}`,
        description: 'Don - Zone Baptiste Agape',
        requestId: `order-donation-${donationId}`
      });
      donation.paypalOrderId = orderId;
      await donation.save();
      res.json({ orderId, id: donationId, amount, paypalAmount, paypalCurrency: paypalService.PAYPAL_CURRENCY });
    } catch (err) {
      donation.status = 'failed';
      await donation.save();
      throw err;
    }
  })
);

router.post(
  '/paypal/capture',
  publicFormLimiter,
  [body('orderId').isString().trim().matches(/^[A-Z0-9]{5,40}$/).withMessage('Commande invalide')],
  validate,
  asyncHandler(async (req, res) => {
    const donation = await Donation.findOne({ paypalOrderId: req.body.orderId, provider: 'paypal' });
    if (!donation) return res.status(404).json({ message: 'Don non trouve' });
    if (donation.status !== 'pending') return res.json({ id: donation._id, status: donation.status });

    const donationId = donation._id.toString();
    const result = await paypalService.captureOrder(req.body.orderId, `capture-donation-${donationId}`);
    const status = await donationService.settlePaypalDonation(donation, result);
    res.json({ id: donationId, status });
  })
);

// Statut public d'un don, consulte par la page de retour apres paiement. L'_id n'est connu
// que du navigateur qui a lance le paiement ; on ne renvoie aucune donnee personnelle.
router.get(
  '/:id/status',
  paymentStatusLimiter,
  [param('id').isMongoId().withMessage('Identifiant invalide')],
  validate,
  asyncHandler(async (req, res) => {
    const donation = await Donation.findById(req.params.id);
    if (!donation) return res.status(404).json({ message: 'Don non trouve' });
    const status = await donationService.reconcileDonation(donation);
    res.json({ status, amount: donation.amount, currency: donation.currency, provider: donation.provider });
  })
);

export default router;
