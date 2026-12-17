import { Router, Request, Response } from 'express';
import Stripe from 'stripe';
import { asyncHandler } from '../middleware/asyncHandler';
import * as stripeService from '../services/stripe.service';
import * as fedapayService from '../services/fedapay.service';
import * as paypalService from '../services/paypal.service';
import Donation from '../models/Donation.model';
import Registration from '../models/Registration.model';
import * as donationService from '../services/donation.service';
import * as registrationService from '../services/registration.service';
import { AppError } from '../utils/AppError';

const router = Router();

// Un seul endpoint webhook par fournisseur (deja configure dans les dashboards Stripe/FedaPay) :
// on route vers le bon service selon la metadonnee presente, plutot que de demander a
// l'utilisateur de creer un second endpoint webhook pour les billets d'activites.

router.post(
  '/stripe',
  asyncHandler(async (req: Request, res: Response) => {
    const signature = req.headers['stripe-signature'];
    if (!signature || typeof signature !== 'string') {
      throw new AppError(400, 'Signature manquante');
    }
    if (!Buffer.isBuffer(req.body)) {
      throw new AppError(400, 'Corps de requete invalide');
    }
    const event = stripeService.constructWebhookEvent(req.body, signature);

    const metadata = (event.data.object as Stripe.PaymentIntent).metadata;
    if (metadata?.registrationId) {
      await registrationService.applyStripeEvent(event);
    } else if (metadata?.donationId) {
      await donationService.applyStripeEvent(event);
    }

    res.json({ received: true });
  })
);

router.post(
  '/fedapay',
  asyncHandler(async (req: Request, res: Response) => {
    const signature = req.headers['x-fedapay-signature'];
    if (!Buffer.isBuffer(req.body)) {
      throw new AppError(400, 'Corps de requete invalide');
    }
    const event = fedapayService.constructWebhookEvent(
      req.body.toString('utf8'),
      typeof signature === 'string' ? signature : undefined
    );

    const metadata = event.entity?.custom_metadata;
    if (metadata?.registrationId) {
      await registrationService.applyFedapayEvent(event);
    } else if (metadata?.donationId) {
      await donationService.applyFedapayEvent(event);
    }

    res.json({ received: true });
  })
);

// PayPal : un seul webhook (PAYMENT.CAPTURE.*) pour les dons et les billets, distingues par
// custom_id ("donation:<id>" ou "registration:<id>"), pose par le serveur a la creation.
router.post(
  '/paypal',
  asyncHandler(async (req: Request, res: Response) => {
    if (!Buffer.isBuffer(req.body)) {
      throw new AppError(400, 'Corps de requete invalide');
    }
    const event = await paypalService.verifyWebhook(req.body.toString('utf8'), req.headers);

    const outcome =
      event.event_type === 'PAYMENT.CAPTURE.COMPLETED' ? 'completed'
        : event.event_type === 'PAYMENT.CAPTURE.DENIED' || event.event_type === 'PAYMENT.CAPTURE.DECLINED' ? 'declined'
          : null;
    const resource = event.resource;
    const [kind, id] = (resource?.custom_id ?? '').split(':');
    if (!outcome || !resource || !id || !/^[a-f0-9]{24}$/.test(id)) {
      res.json({ received: true });
      return;
    }
    const orderId = resource.supplementary_data?.related_ids?.order_id;
    const result = { outcome, captureId: resource.id, amount: resource.amount } as const;

    if (kind === 'donation') {
      const donation = await Donation.findById(id);
      if (donation && donation.provider === 'paypal' && (!orderId || orderId === donation.paypalOrderId)) {
        await donationService.settlePaypalDonation(donation, result);
      }
    } else if (kind === 'registration') {
      const registration = await Registration.findById(id);
      if (registration && registration.provider === 'paypal' && (!orderId || orderId === registration.paypalOrderId)) {
        await registrationService.settlePaypalRegistration(registration, result);
      }
    }

    res.json({ received: true });
  })
);

export default router;
