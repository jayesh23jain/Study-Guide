import { Router } from 'express';
import { getHealth } from '../controllers/healthController.js';

const router = Router();

// Mounted at /api/health in app.js, so "/" here handles GET /api/health
router.get('/', getHealth);

export default router;
