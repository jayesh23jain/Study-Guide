import { Router } from 'express';
import { requireAuth } from '../middleware/authMiddleware.js';
import { requestHint } from '../controllers/hintController.js';

const router = Router();

// Mounted at /api/hints in app.js — private per logged-in user
router.post('/', requireAuth, requestHint);

export default router;
