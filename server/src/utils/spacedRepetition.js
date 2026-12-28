import mongoose from 'mongoose';
import ReviewItem from '../models/ReviewItem.js';
import DailyActivity from '../models/DailyActivity.js';

function isUnmockedDisconnectedModel(Model, methodName) {
  return Boolean(
    Model &&
      Model.collection &&
      Model.db?.readyState !== 1 &&
      Model[methodName] === mongoose.Model[methodName]
  );
}

export const REVIEW_INTERVAL_DAYS = [1, 3, 7];
const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Formats a Date into a UTC YYYY-MM-DD key.
 */
export function toUtcDateKey(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Parses a YYYY-MM-DD calendar date key into UTC midnight milliseconds.
 */
export function dateKeyToUtcMs(dateKey) {
  if (!DATE_KEY_RE.test(String(dateKey || ''))) return null;
  const [y, m, d] = String(dateKey).split('-').map(Number);
  const ms = Date.UTC(y, m - 1, d);
  // Guard against invalid dates like 2026-02-31 rolling over
  const check = new Date(ms);
  if (
    check.getUTCFullYear() !== y ||
    check.getUTCMonth() !== m - 1 ||
    check.getUTCDate() !== d
  ) {
    return null;
  }
  return ms;
}

/**
 * Adds (or subtracts) whole calendar days to a YYYY-MM-DD date key cleanly,
 * independent of server timezone or DST transitions.
 */
export function addDaysToDateKey(dateKey, days) {
  const baseMs = dateKeyToUtcMs(dateKey);
  if (baseMs === null) {
    return addDaysToDateKey(toUtcDateKey(), days);
  }
  const shifted = new Date(baseMs + Math.trunc(days) * 86_400_000);
  return toUtcDateKey(shifted);
}

/**
 * Returns whole calendar day difference: (dateKeyB - dateKeyA).
 */
export function diffDateKeys(dateKeyA, dateKeyB) {
  const a = dateKeyToUtcMs(dateKeyA);
  const b = dateKeyToUtcMs(dateKeyB);
  if (a === null || b === null) return 0;
  return Math.round((b - a) / 86_400_000);
}

/**
 * Extracts and validates the user's local calendar date (YYYY-MM-DD) from
 * `X-Local-Date` header, `?date=` query param, or `body.localDate`.
 * Clamps accepted client dates to within ±1 calendar day of server UTC so
 * timezone offsets (-12h to +14h) work accurately while preventing bogus dates.
 */
export function resolveLocalDateKey(req, now = new Date()) {
  const serverUtcKey = toUtcDateKey(now);
  const candidate = String(
    req?.headers?.['x-local-date'] ||
      req?.query?.date ||
      req?.body?.localDate ||
      ''
  ).trim();

  if (!DATE_KEY_RE.test(candidate)) {
    return serverUtcKey;
  }
  const parsedMs = dateKeyToUtcMs(candidate);
  if (parsedMs === null) {
    return serverUtcKey;
  }

  const diffDays = Math.abs(diffDateKeys(serverUtcKey, candidate));
  if (diffDays > 1) {
    return serverUtcKey;
  }
  return candidate;
}

export function buildRevisionKey(dueDateKey, stage) {
  return `${dueDateKey}:s${stage}`;
}

/**
 * Pure spaced-repetition transition for failure / hint / warm-up triggers.
 * Always schedules (or restarts) at stage 0, due in +1 day.
 */
export function computeReviewOnStruggle({ todayDateKey, trigger = 'failed_submit', now = new Date() }) {
  const dueDateKey = addDaysToDateKey(todayDateKey, REVIEW_INTERVAL_DAYS[0]);
  return {
    stage: 0,
    status: 'active',
    dueDateKey,
    revisionKey: buildRevisionKey(dueDateKey, 0),
    lastTrigger: trigger,
    lastReviewedAt: now,
    completedAt: null,
  };
}

/**
 * Pure spaced-repetition transition when the user passes all full tests.
 * - If no active review exists -> returns `{ changed: false }`.
 * - If passed BEFORE `dueDateKey` -> keeps current stage/dueDate (`{ changed: false }`).
 * - If passed ON or AFTER `dueDateKey`:
 *   - stage 0 (1d) -> stage 1 (due +3d)
 *   - stage 1 (3d) -> stage 2 (due +7d)
 *   - stage 2 (7d) -> status 'done'
 */
export function computeReviewOnPass(existingReview, { todayDateKey, now = new Date() }) {
  if (!existingReview || existingReview.status !== 'active') {
    return { changed: false, item: existingReview || null };
  }

  // Passing before the due date does not advance the spaced-repetition stage
  if (diffDateKeys(existingReview.dueDateKey, todayDateKey) < 0) {
    return { changed: false, item: existingReview };
  }

  const currentStage = Number(existingReview.stage) || 0;

  if (currentStage >= REVIEW_INTERVAL_DAYS.length - 1) {
    return {
      changed: true,
      completed: true,
      nextStage: currentStage,
      nextIntervalDays: null,
      update: {
        stage: currentStage,
        status: 'done',
        lastTrigger: 'passed_review',
        lastReviewedAt: now,
        completedAt: now,
      },
    };
  }

  const nextStage = currentStage + 1;
  const nextIntervalDays = REVIEW_INTERVAL_DAYS[nextStage];
  const nextDueDateKey = addDaysToDateKey(todayDateKey, nextIntervalDays);

  return {
    changed: true,
    completed: false,
    nextStage,
    nextIntervalDays,
    update: {
      stage: nextStage,
      status: 'active',
      dueDateKey: nextDueDateKey,
      revisionKey: buildRevisionKey(nextDueDateKey, nextStage),
      lastTrigger: 'passed_review',
      lastReviewedAt: now,
      completedAt: null,
    },
  };
}

/**
 * Fault-tolerant writer: adds/resets a problem in "Revise today" (stage 0, +1 day).
 * Never throws so Save, Submit, Hints, and Warm-up navigation always succeed.
 */
export async function scheduleReviewOnStruggleSafe({
  userId,
  problemId,
  isEasierProblem = false,
  trigger = 'failed_submit',
  todayDateKey,
  now = new Date(),
  ReviewModel = ReviewItem,
}) {
  if (!userId || !problemId || isEasierProblem) return null;
  if (isUnmockedDisconnectedModel(ReviewModel, 'findOneAndUpdate')) return null;
  try {
    const next = computeReviewOnStruggle({ todayDateKey, trigger, now });
    return await ReviewModel.findOneAndUpdate(
      { user: userId, problem: problemId },
      { $set: next },
      { upsert: true, returnDocument: 'after' }
    );
  } catch (err) {
    console.error('[ReviewItem] Failed to schedule review (non-fatal):', err.message);
    return null;
  }
}

/**
 * Fault-tolerant writer: advances (or completes) an active due ReviewItem on full pass.
 * Never throws so Submit always succeeds.
 */
export async function advanceReviewOnPassSafe({
  userId,
  problemId,
  isEasierProblem = false,
  todayDateKey,
  now = new Date(),
  ReviewModel = ReviewItem,
}) {
  if (!userId || !problemId || isEasierProblem) return { changed: false };
  if (isUnmockedDisconnectedModel(ReviewModel, 'findOne')) {
    return { changed: false };
  }
  try {
    const existing = await ReviewModel.findOne({
      user: userId,
      problem: problemId,
      status: 'active',
    }).lean();

    const transition = computeReviewOnPass(existing, { todayDateKey, now });
    if (!transition.changed) {
      return { changed: false, review: existing || null };
    }

    const updated = await ReviewModel.findOneAndUpdate(
      { user: userId, problem: problemId },
      { $set: transition.update },
      { returnDocument: 'after' }
    ).lean();

    return {
      changed: true,
      completed: transition.completed,
      nextStage: transition.nextStage,
      nextIntervalDays: transition.nextIntervalDays,
      review: updated,
    };
  } catch (err) {
    console.error('[ReviewItem] Failed to advance review on pass (non-fatal):', err.message);
    return { changed: false };
  }
}

/**
 * Fault-tolerant writer: records today's local activity for the daily streak.
 * Never throws so Save, Submit, Hints, and Explanations always succeed.
 */
export async function recordDailyActivitySafe({
  userId,
  dateKey,
  ActivityModel = DailyActivity,
}) {
  if (!userId || !DATE_KEY_RE.test(String(dateKey || ''))) return null;
  if (isUnmockedDisconnectedModel(ActivityModel, 'findOneAndUpdate')) {
    return null;
  }
  try {
    return await ActivityModel.findOneAndUpdate(
      { user: userId, dateKey },
      { $inc: { actionsCount: 1 } },
      { upsert: true, returnDocument: 'after' }
    );
  } catch (err) {
    console.error('[DailyActivity] Failed to record activity (non-fatal):', err.message);
    return null;
  }
}
