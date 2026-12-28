import Attempt from '../models/Attempt.js';
import DailyActivity from '../models/DailyActivity.js';
import ReviewItem from '../models/ReviewItem.js';
import {
  REVIEW_INTERVAL_DAYS,
  buildRevisionKey,
  diffDateKeys,
  resolveLocalDateKey,
} from '../utils/spacedRepetition.js';
import {
  computeDailyStreak,
  computeProgressBreakdown,
} from '../utils/progressStats.js';

function formatDueReview(item, todayDateKey) {
  const stage = Number(item.stage) || 0;
  const intervalDays = REVIEW_INTERVAL_DAYS[stage] ?? 1;
  const overdueDays = Math.max(0, diffDateKeys(item.dueDateKey, todayDateKey));
  return {
    _id: item._id,
    problemSlug: item.problem.slug,
    title: item.problem.title,
    difficulty: item.problem.difficulty,
    concepts: item.problem.concepts || [],
    stage,
    intervalDays,
    dueDateKey: item.dueDateKey,
    overdueDays,
    revisionKey: item.revisionKey || buildRevisionKey(item.dueDateKey, stage),
    lastTrigger: item.lastTrigger || 'failed_submit',
  };
}

/**
 * GET /api/progress/due-reviews
 * Lightweight endpoint for HomePage "Revise today" card.
 */
export async function getDueReviews(req, res, next) {
  try {
    const todayDateKey = resolveLocalDateKey(req);

    const rows = await ReviewItem.find({
      user: req.user._id,
      status: 'active',
      dueDateKey: { $lte: todayDateKey },
    })
      .populate('problem', 'slug title difficulty concepts isEasierProblem')
      .sort({ dueDateKey: 1, stage: 1 })
      .lean();

    const dueToday = rows
      .filter((r) => r.problem && !r.problem.isEasierProblem)
      .map((r) => formatDueReview(r, todayDateKey));

    res.json({
      todayDateKey,
      count: dueToday.length,
      dueToday,
    });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /api/progress
 * Returns private progress stats for the logged-in user:
 * - Solved & attempted counts (overall, by difficulty, by concept)
 * - Weak topics (strictly concepts with >= 3 attempted problems and < 70% solve rate)
 * - Daily streak in the user's local timezone (strictly from DailyActivity, never backfilled)
 * - Active due reviews count & list
 */
export async function getProgress(req, res, next) {
  try {
    const todayDateKey = resolveLocalDateKey(req);

    const [attempts, activities, activeReviews] = await Promise.all([
      Attempt.find({ user: req.user._id, studyRoomCode: null })
        .select('problem status studyRoomCode')
        .populate('problem', 'slug title difficulty concepts isEasierProblem')
        .lean(),
      DailyActivity.find({ user: req.user._id }).select('dateKey').lean(),
      ReviewItem.find({ user: req.user._id, status: 'active' })
        .populate('problem', 'slug title difficulty concepts isEasierProblem')
        .sort({ dueDateKey: 1, stage: 1 })
        .lean(),
    ]);

    const breakdown = computeProgressBreakdown(attempts);
    const streak = computeDailyStreak(
      activities.map((a) => a.dateKey),
      todayDateKey
    );

    const validActiveReviews = activeReviews.filter(
      (r) => r.problem && !r.problem.isEasierProblem
    );
    const dueReviews = validActiveReviews
      .filter((r) => r.dueDateKey <= todayDateKey)
      .map((r) => formatDueReview(r, todayDateKey));

    res.json({
      todayDateKey,
      ...breakdown,
      streak,
      dueReviewsCount: dueReviews.length,
      upcomingReviewsCount: validActiveReviews.length - dueReviews.length,
      dueReviews,
    });
  } catch (error) {
    next(error);
  }
}
