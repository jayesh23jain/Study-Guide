import { Router } from 'express';
import { requestExplanation } from '../controllers/explanationController.js';
import { requireAuth } from '../middleware/authMiddleware.js';
import { groqRateLimiter } from '../middleware/rateLimit.js';

const router = Router();

// Mounted at /api/explanations in app.js
router.post('/', requireAuth, groqRateLimiter, requestExplanation);

export default router;
