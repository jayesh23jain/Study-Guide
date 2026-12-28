import { Router } from 'express';
import {
  listProblems,
  getProblemBySlug,
  createProblem,
  updateProblem,
  saveGeneratedTests,
  deleteProblem,
  convertProblemToTree,
} from '../controllers/problemController.js';
import { optionalAuth, requireAuth } from '../middleware/authMiddleware.js';
import { problemWriteRateLimiter } from '../middleware/rateLimit.js';

const router = Router();

// Mounted at /api/problems in app.js
// Reads use optionalAuth (public samples + private user problems when logged in).
// Mutations require login and verify ownership in problemController.
router.get('/', optionalAuth, listProblems);
router.post('/', requireAuth, problemWriteRateLimiter, createProblem);
router.get('/:slug', optionalAuth, getProblemBySlug);
router.put('/:slug', requireAuth, problemWriteRateLimiter, updateProblem);
router.delete('/:slug', requireAuth, problemWriteRateLimiter, deleteProblem);
router.put(
  '/:slug/generated-tests',
  requireAuth,
  problemWriteRateLimiter,
  saveGeneratedTests
);
router.post(
  '/:slug/convert-to-tree',
  requireAuth,
  problemWriteRateLimiter,
  convertProblemToTree
);

export default router;
