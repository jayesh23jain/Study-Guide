import { Router } from 'express';
import {
  extractProblem,
  generateStage1Signature,
  generateStage2Tests,
  generateStage3Easier,
} from '../controllers/aiController.js';
import { requireAuth } from '../middleware/authMiddleware.js';

const router = Router();

// Mounted at /api/ai in app.js — require login so only authenticated users invoke Gemini
router.use(requireAuth);

router.post('/extract-problem', extractProblem);
router.post('/stage1-signature', generateStage1Signature);
router.post('/stage2-tests', generateStage2Tests);
router.post('/stage3-easier', generateStage3Easier);

export default router;
