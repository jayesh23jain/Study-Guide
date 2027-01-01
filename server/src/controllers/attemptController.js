import mongoose from 'mongoose';
import Attempt from '../models/Attempt.js';
import Problem from '../models/Problem.js';
import {
  advanceReviewOnPassSafe,
  recordDailyActivitySafe,
  resolveLocalDateKey,
  scheduleReviewOnStruggleSafe,
} from '../utils/spacedRepetition.js';

const ALLOWED_STATUSES = new Set(['in_progress', 'passed', 'failed']);
const ALLOWED_LANGUAGES = new Set(['javascript', 'cpp', 'java', 'python']);
const MAX_NOTES_LENGTH = 10000;
const MAX_CODE_LENGTH = 100000;
const MAX_DRY_RUN_INPUT_BYTES = 50000;
const MAX_REVISION_KEY_LENGTH = 80;

function userCanAccessProblem(problem, userId) {
  if (!problem) return false;
  if (problem.source === 'sample') return true;
  return Boolean(problem.owner && String(problem.owner) === String(userId));
}

function problemHasFullTests(problem) {
  const hasSeedTests = (problem.seedTests?.length || 0) > 0;
  const hasNonExampleTests = (problem.tests || []).some((t) => !t.isExample);
  return hasSeedTests || hasNonExampleTests;
}

/**
 * POST /api/attempts/save
 * Keeps ONE active attempt per (user, problem) and updates it on Save, Submit,
 * and Dry run.
 * Rules enforced strictly on the server:
 * 1. "Examples only" submits are NEVER saved as "passed".
 * 2. Once an attempt reaches "passed", keep "passed" even if a later Submit fails.
 */
export async function saveAttempt(req, res, next) {
  try {
    const {
      problemSlug,
      attemptId,
      language,
      code,
      status,
      passedTests,
      totalTests,
      dryRunInput,
      notes,
      easierOfferUnlocked,
      explanationViewed,
      examplesOnly = false,
      revisionKey,
    } = req.body || {};

    const cleanLanguage =
      typeof language === 'string' && ALLOWED_LANGUAGES.has(language.trim().toLowerCase())
        ? language.trim().toLowerCase()
        : null;

    const cleanRevisionKey =
      typeof revisionKey === 'string' && revisionKey.trim()
        ? revisionKey.trim().slice(0, MAX_REVISION_KEY_LENGTH)
        : null;

    const slug = String(problemSlug || '').toLowerCase().trim();
    if (!slug) {
      return res.status(400).json({ error: 'problemSlug is required.' });
    }
    if (typeof notes === 'string' && notes.length > MAX_NOTES_LENGTH) {
      return res.status(400).json({
        error: `Notes must be ${MAX_NOTES_LENGTH.toLocaleString('en-US')} characters or fewer.`,
      });
    }
    if (typeof code === 'string' && code.length > MAX_CODE_LENGTH) {
      return res.status(400).json({
        error: `Code must be ${MAX_CODE_LENGTH.toLocaleString('en-US')} characters or fewer.`,
      });
    }
    if (dryRunInput !== undefined && dryRunInput !== null) {
      let serializedDryRun = '';
      try {
        serializedDryRun = JSON.stringify(dryRunInput);
      } catch {
        return res.status(400).json({ error: 'dryRunInput must be valid JSON.' });
      }
      if (serializedDryRun.length > MAX_DRY_RUN_INPUT_BYTES) {
        return res.status(400).json({
          error: `Dry run input must be ${MAX_DRY_RUN_INPUT_BYTES.toLocaleString('en-US')} bytes or smaller.`,
        });
      }
    }

    const problem = await Problem.findOne({ slug });
    if (!userCanAccessProblem(problem, req.user._id)) {
      return res.status(404).json({ error: `Problem "${slug}" not found.` });
    }

    // Locate target attempt:
    // - In revision mode (`cleanRevisionKey`), reuse the SINGLE attempt created for
    //   this (user, problem, revisionKey) — never create duplicates on refresh or repeat saves.
    //   If none exists yet for this revisionKey, archive the old active attempt so the
    //   user's earlier code stays preserved in History, then create one revision attempt.
    // - Otherwise, use explicit attemptId (reopened from History) or current active attempt.
    let attempt = null;
    if (cleanRevisionKey) {
      attempt = await Attempt.findOne({
        user: req.user._id,
        problem: problem._id,
        revisionKey: cleanRevisionKey,
      });
    } else {
      if (attemptId && mongoose.Types.ObjectId.isValid(attemptId)) {
        attempt = await Attempt.findOne({
          _id: attemptId,
          user: req.user._id,
          problem: problem._id,
        });
      }
      if (!attempt) {
        attempt = await Attempt.findOne({
          user: req.user._id,
          problem: problem._id,
          isActive: true,
        }).sort({ updatedAt: -1 });
      }
    }

    let requestedStatus = ALLOWED_STATUSES.has(status) ? status : null;
    let examplesOnlyDowngraded = false;

    // Rule 1: Never mark "examples only" results as "passed"
    if (
      requestedStatus === 'passed' &&
      (Boolean(examplesOnly) || !problemHasFullTests(problem))
    ) {
      requestedStatus = 'in_progress';
      examplesOnlyDowngraded = true;
    }

    // Rule 2: Once "passed" is reached, keep "passed" even if a later Submit fails
    let finalStatus = attempt?.status || 'in_progress';
    if (finalStatus !== 'passed' && requestedStatus) {
      finalStatus = requestedStatus;
    }

    // Phase 7 rule: easierOfferUnlocked may only become true on a non-easier problem
    // after all 3 server-verified hints have been used (sticky until Start Fresh).
    // Never accept hintsUsed from the client — hintController.js is the sole writer.
    const serverHintsUsed = attempt?.hintsUsed || 0;
    const shouldUnlockEasier =
      !problem.isEasierProblem &&
      serverHintsUsed >= 3 &&
      (Boolean(attempt?.easierOfferUnlocked) || Boolean(easierOfferUnlocked));

    // Rule 3 (Phase 8): Save passedCode ONLY when this Submit passed all full tests
    // (examplesOnly / missing full tests already downgraded requestedStatus above).
    const isFullPassNow =
      requestedStatus === 'passed' && typeof code === 'string' && code.trim().length > 0;

    if (!attempt) {
      if (cleanRevisionKey) {
        // Archive previous active attempt(s) without deleting old code from History
        await Attempt.updateMany(
          { user: req.user._id, problem: problem._id, isActive: true },
          { $set: { isActive: false } }
        );
      }

      const hasNotesText = typeof notes === 'string' && notes.length > 0;
      const resolvedLang = cleanLanguage || 'javascript';
      const newAttemptFields = {
        user: req.user._id,
        problem: problem._id,
        language: resolvedLang,
        code: typeof code === 'string' ? code : problem.starterCode || '',
        passedCode: isFullPassNow ? code : '',
        passedLanguage: isFullPassNow ? resolvedLang : 'javascript',
        status: finalStatus,
        passedTests: Number.isFinite(passedTests) ? passedTests : 0,
        totalTests: Number.isFinite(totalTests) ? totalTests : 0,
        dryRunInput: dryRunInput !== undefined ? dryRunInput : null,
        notes: typeof notes === 'string' ? notes : '',
        notesUpdatedAt: hasNotesText ? new Date() : null,
        hintsUsed: 0,
        easierOfferUnlocked: shouldUnlockEasier,
        explanationViewed: Boolean(explanationViewed),
        explanation: null,
        isActive: true,
        revisionKey: cleanRevisionKey,
        date: new Date(),
      };

      try {
        attempt = await Attempt.create(newAttemptFields);
      } catch (createErr) {
        // Handle concurrent double-click race on the unique revisionKey index
        if (cleanRevisionKey && createErr?.code === 11000) {
          attempt = await Attempt.findOne({
            user: req.user._id,
            problem: problem._id,
            revisionKey: cleanRevisionKey,
          });
          if (!attempt) throw createErr;
          if (cleanLanguage) attempt.language = cleanLanguage;
          if (typeof code === 'string') attempt.code = code;
          if (isFullPassNow) {
            attempt.passedCode = code;
            attempt.passedLanguage = cleanLanguage || attempt.language || 'javascript';
          }
          if (attempt.status !== 'passed' && requestedStatus) {
            attempt.status = requestedStatus;
          }
          if (Number.isFinite(passedTests)) attempt.passedTests = passedTests;
          if (Number.isFinite(totalTests)) attempt.totalTests = totalTests;
          attempt.date = new Date();
          await attempt.save();
        } else {
          throw createErr;
        }
      }
    } else {
      if (cleanLanguage) attempt.language = cleanLanguage;
      if (typeof code === 'string') attempt.code = code;
      if (isFullPassNow) {
        attempt.passedCode = code;
        attempt.passedLanguage = cleanLanguage || attempt.language || 'javascript';
      }
      attempt.status = finalStatus;
      if (Number.isFinite(passedTests)) attempt.passedTests = passedTests;
      if (Number.isFinite(totalTests)) attempt.totalTests = totalTests;
      if (dryRunInput !== undefined) {
        attempt.dryRunInput = dryRunInput;
        attempt.markModified('dryRunInput');
      }
      if (typeof notes === 'string' && notes !== attempt.notes) {
        attempt.notes = notes;
        attempt.notesUpdatedAt = new Date();
      }
      if (shouldUnlockEasier) {
        attempt.easierOfferUnlocked = true;
      }
      if (explanationViewed === true) {
        attempt.explanationViewed = true;
      }
      attempt.date = new Date();
      await attempt.save();
    }

    // Non-fatal side effects: record today's local activity and update "Revise today".
    // If either fails, Save/Submit still succeeds cleanly.
    const todayDateKey = resolveLocalDateKey(req);
    await recordDailyActivitySafe({
      userId: req.user._id,
      dateKey: todayDateKey,
    });

    let reviewUpdate = null;
    if (!problem.isEasierProblem) {
      if (requestedStatus === 'failed') {
        const scheduled = await scheduleReviewOnStruggleSafe({
          userId: req.user._id,
          problemId: problem._id,
          isEasierProblem: false,
          trigger: 'failed_submit',
          todayDateKey,
        });
        if (scheduled) {
          reviewUpdate = {
            action: 'scheduled',
            stage: scheduled.stage,
            dueDateKey: scheduled.dueDateKey,
            status: scheduled.status,
          };
        }
      } else if (requestedStatus === 'passed') {
        const advanced = await advanceReviewOnPassSafe({
          userId: req.user._id,
          problemId: problem._id,
          isEasierProblem: false,
          todayDateKey,
        });
        if (advanced?.changed) {
          reviewUpdate = {
            action: advanced.completed ? 'completed' : 'advanced',
            stage: advanced.nextStage,
            nextIntervalDays: advanced.nextIntervalDays,
            dueDateKey: advanced.review?.dueDateKey || null,
            status: advanced.review?.status || (advanced.completed ? 'done' : 'active'),
          };
        }
      }
    }

    res.json({
      attempt,
      examplesOnlyDowngraded,
      reviewUpdate,
    });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /api/attempts/start-fresh
 * Archives any current active attempt for (user, problem) so it stays in History,
 * and creates a brand-new active attempt initialized with starterCode.
 */
export async function startFreshAttempt(req, res, next) {
  try {
    const slug = String(req.body?.problemSlug || '').toLowerCase().trim();
    if (!slug) {
      return res.status(400).json({ error: 'problemSlug is required.' });
    }

    const problem = await Problem.findOne({ slug });
    if (!userCanAccessProblem(problem, req.user._id)) {
      return res.status(404).json({ error: `Problem "${slug}" not found.` });
    }

    await Attempt.updateMany(
      { user: req.user._id, problem: problem._id, isActive: true },
      { $set: { isActive: false } }
    );

    const rawLang = String(req.body?.language || '').trim().toLowerCase();
    const freshLang = ALLOWED_LANGUAGES.has(rawLang) ? rawLang : 'javascript';
    const freshStarter =
      typeof req.body?.starterCode === 'string' && req.body.starterCode.length <= MAX_CODE_LENGTH
        ? req.body.starterCode
        : problem.starterCode || '';

    const created = await Attempt.create({
      user: req.user._id,
      problem: problem._id,
      language: freshLang,
      code: freshStarter,
      passedCode: '',
      passedLanguage: freshLang,
      status: 'in_progress',
      passedTests: 0,
      totalTests: 0,
      notes: '',
      hintsUsed: 0,
      hints: [],
      easierOfferUnlocked: false,
      dryRunInput: null,
      explanationViewed: false,
      explanation: null,
      isActive: true,
      date: new Date(),
    });

    res.status(201).json({ attempt: created });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /api/attempts/active/:slug
 * Returns the logged-in user's current active attempt for a problem (or null).
 */
export async function getActiveAttempt(req, res, next) {
  try {
    const slug = String(req.params.slug || '').toLowerCase().trim();
    const problem = await Problem.findOne({ slug }).lean();

    if (!userCanAccessProblem(problem, req.user._id)) {
      return res.status(404).json({ error: `Problem "${slug}" not found.` });
    }

    const attempt = await Attempt.findOne({
      user: req.user._id,
      problem: problem._id,
      isActive: true,
    })
      .sort({ updatedAt: -1 })
      .lean();

    res.json({ attempt: attempt || null });
  } catch (error) {
    next(error);
  }
}

const HISTORY_DEFAULT_LIMIT = 20;
const HISTORY_MAX_LIMIT = 50;
// Exclude heavy fields from History list responses (full document still loads on reopen)
const HISTORY_LIST_PROJECTION = '-code -passedCode -hints -explanation';

function toLightweightHistoryItem(item) {
  const { dryRunInput, ...rest } = item;
  return {
    ...rest,
    hasDryRunInput: Boolean(dryRunInput),
  };
}

/**
 * GET /api/attempts
 * Lists ONLY the logged-in user's private attempts with lightweight projection
 * and pagination ("Load more"), plus optional filters:
 * ?status=passed|failed|in_progress
 * ?difficulty=Easy|Medium|Hard
 * ?hasNotes=true
 * ?search=keyword (matches problem title, concepts, notes, sharedNotepad, partner)
 * ?page=1&limit=20
 */
export async function listAttempts(req, res, next) {
  try {
    const query = { user: req.user._id };

    if (ALLOWED_STATUSES.has(req.query.status)) {
      query.status = req.query.status;
    }

    const difficultyFilter = String(req.query.difficulty || '').trim();
    const validDifficulty = ['Easy', 'Medium', 'Hard'].includes(difficultyFilter)
      ? difficultyFilter
      : '';
    const searchFilter = String(req.query.search || '').trim().toLowerCase();
    const hasNotesOnly =
      req.query.hasNotes === 'true' || req.query.hasNotes === '1';

    const rawPage = Number.parseInt(req.query.page, 10);
    const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
    const rawLimit = Number.parseInt(req.query.limit, 10);
    const limit =
      Number.isFinite(rawLimit) && rawLimit > 0
        ? Math.min(rawLimit, HISTORY_MAX_LIMIT)
        : HISTORY_DEFAULT_LIMIT;
    const skip = (page - 1) * limit;

    const needsInMemoryFilter = Boolean(
      validDifficulty || searchFilter || hasNotesOnly
    );

    if (!needsInMemoryFilter) {
      const [total, rawRows] = await Promise.all([
        Attempt.countDocuments(query),
        Attempt.find(query)
          .select(HISTORY_LIST_PROJECTION)
          .populate('problem', 'slug title difficulty source concepts')
          .sort({ date: -1, updatedAt: -1 })
          .skip(skip)
          .limit(limit)
          .lean(),
      ]);

      const attempts = rawRows
        .filter((item) => Boolean(item.problem))
        .map(toLightweightHistoryItem);

      return res.json({
        attempts,
        total,
        page,
        limit,
        hasMore: skip + rawRows.length < total,
      });
    }

    // When searching or filtering by difficulty/notes, scan all lightweight rows
    // first so older attempts beyond page 1 are always found, then paginate.
    const allLightweight = await Attempt.find(query)
      .select(HISTORY_LIST_PROJECTION)
      .populate('problem', 'slug title difficulty source concepts')
      .sort({ date: -1, updatedAt: -1 })
      .lean();

    const filtered = allLightweight.filter((item) => {
      if (!item.problem) return false;
      if (
        hasNotesOnly &&
        !String(item.notes || '').trim() &&
        !String(item.sharedNotepad || '').trim() &&
        !(item.sharedNotepadDrawing?.shapes?.length > 0)
      ) {
        return false;
      }
      if (validDifficulty && item.problem.difficulty !== validDifficulty) {
        return false;
      }
      if (searchFilter) {
        const haystack = [
          item.problem.title || '',
          ...(item.problem.concepts || []),
          item.notes || '',
          item.sharedNotepad || '',
          item.studyPartnerName || '',
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(searchFilter)) return false;
      }
      return true;
    });

    const total = filtered.length;
    const pageItems = filtered
      .slice(skip, skip + limit)
      .map(toLightweightHistoryItem);

    res.json({
      attempts: pageItems,
      total,
      page,
      limit,
      hasMore: skip + pageItems.length < total,
    });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /api/attempts/:id
 * Returns one private attempt belonging to req.user._id so reopening restores
 * everything (code, status, dryRunInput, notes, hintsUsed, explanationViewed, date).
 */
export async function getAttemptById(req, res, next) {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(404).json({ error: 'Attempt not found.' });
    }

    const attempt = await Attempt.findOne({
      _id: id,
      user: req.user._id,
    })
      .populate('problem', 'slug title difficulty source')
      .lean();

    if (!attempt || !attempt.problem) {
      return res.status(404).json({ error: 'Attempt not found.' });
    }

    res.json({ attempt });
  } catch (error) {
    next(error);
  }
}

/**
 * DELETE /api/attempts/:id
 * Deletes one private attempt belonging to req.user._id.
 */
export async function deleteAttempt(req, res, next) {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(404).json({ error: 'Attempt not found.' });
    }

    const deleted = await Attempt.findOneAndDelete({
      _id: id,
      user: req.user._id,
    });

    if (!deleted) {
      return res.status(404).json({ error: 'Attempt not found.' });
    }

    res.json({ deleted: true, id });
  } catch (error) {
    next(error);
  }
}
