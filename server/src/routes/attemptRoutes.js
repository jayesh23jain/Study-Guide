import { Router } from 'express';
import { requireAuth } from '../middleware/authMiddleware.js';
import { attemptWriteRateLimiter } from '../middleware/rateLimit.js';
import {
  saveAttempt,
  startFreshAttempt,
  getActiveAttempt,
  listAttempts,
  getAttemptById,
  deleteAttempt,
} from '../controllers/attemptController.js';

const router = Router();

// All attempt routes are private per user (requireAuth)
router.use(requireAuth);

router.get('/', listAttempts);
router.post('/save', attemptWriteRateLimiter, saveAttempt);
router.post('/start-fresh', attemptWriteRateLimiter, startFreshAttempt);
router.get('/active/:slug', getActiveAttempt);
router.get('/:id', getAttemptById);
router.delete('/:id', attemptWriteRateLimiter, deleteAttempt);

export default router;
