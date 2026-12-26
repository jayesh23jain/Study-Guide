import { Router } from 'express';
import { requireAuth } from '../middleware/authMiddleware.js';
import { groqRateLimiter } from '../middleware/rateLimit.js';
import { getHintQuota, requestHint } from '../controllers/hintController.js';

const router = Router();

// Mounted at /api/hints in app.js — private per logged-in user
router.get('/quota', requireAuth, getHintQuota);
router.post('/', requireAuth, groqRateLimiter, requestHint);

export default router;
