import { Router } from 'express';
import { requireAuth } from '../middleware/authMiddleware.js';
import { getDueReviews, getProgress } from '../controllers/progressController.js';

const router = Router();

// Mounted at /api/progress — all progress and review data is private per user
router.use(requireAuth);

router.get('/', getProgress);
router.get('/due-reviews', getDueReviews);

export default router;
