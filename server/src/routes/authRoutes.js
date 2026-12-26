import { Router } from 'express';
import { signup, login, getMe } from '../controllers/authController.js';
import { requireAuth } from '../middleware/authMiddleware.js';
import {
  loginRateLimiter,
  signupRateLimiter,
} from '../middleware/rateLimit.js';

const router = Router();

// Mounted at /api/auth in app.js
router.post('/signup', signupRateLimiter, signup);
router.post('/login', loginRateLimiter, login);
router.get('/me', requireAuth, getMe);

export default router;
