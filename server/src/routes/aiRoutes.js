import { Router } from 'express';
import {
  extractProblem,
  generateStage1Signature,
  generateStage2Tests,
  generateStage3Easier,
  getGeminiQuota,
} from '../controllers/aiController.js';
import { requireAuth } from '../middleware/authMiddleware.js';
import { geminiRateLimiter } from '../middleware/rateLimit.js';

const router = Router();

// Mounted at /api/ai in app.js — require login so only authenticated users invoke Gemini
router.use(requireAuth);

router.get('/quota', getGeminiQuota);
router.post('/extract-problem', geminiRateLimiter, extractProblem);
router.post('/stage1-signature', geminiRateLimiter, generateStage1Signature);
router.post('/stage2-tests', geminiRateLimiter, generateStage2Tests);
router.post('/stage3-easier', geminiRateLimiter, generateStage3Easier);

export default router;
