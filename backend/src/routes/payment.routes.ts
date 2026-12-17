import { Router } from 'express';
import * as paypalService from '../services/paypal.service';

const router = Router();

// Configuration publique du bouton PayPal : client id (non secret), devise et taux fixe XOF/EUR.
// Une seule source de verite (les variables du backend) : pas de cle a dupliquer sur Vercel.
router.get('/paypal/config', (req, res) => {
  res.json(paypalService.publicConfig());
});

export default router;
