import { Router } from 'express';
import {
  listProblems,
  getProblemBySlug,
  createProblem,
  updateProblem,
} from '../controllers/problemController.js';

const router = Router();

// Mounted at /api/problems in app.js
router.get('/', listProblems);
router.post('/', createProblem);
router.get('/:slug', getProblemBySlug);
router.put('/:slug', updateProblem);

export default router;
