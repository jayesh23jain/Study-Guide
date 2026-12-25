import { Router } from 'express';
import {
  listProblems,
  getProblemBySlug,
  createProblem,
  updateProblem,
  saveGeneratedTests,
  deleteProblem,
} from '../controllers/problemController.js';

const router = Router();

// Mounted at /api/problems in app.js
router.get('/', listProblems);
router.post('/', createProblem);
router.get('/:slug', getProblemBySlug);
router.put('/:slug', updateProblem);
router.delete('/:slug', deleteProblem);
router.put('/:slug/generated-tests', saveGeneratedTests);

export default router;
