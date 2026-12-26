import { Router } from 'express';
import { requestExplanation } from '../controllers/explanationController.js';
import { requireAuth } from '../middleware/authMiddleware.js';

const router = Router();

// Mounted at /api/explanations in app.js
router.post('/', requireAuth, requestExplanation);

export default router;
