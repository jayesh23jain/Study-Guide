/**
 * Per-user daily AI help quota (shared across Phase 6 hints and Phase 8 explanations).
 * - Controlled by AI_HELP_DAILY_LIMIT in server/.env (default: 10 per UTC day).
 * - Stored on User in MongoDB so limits persist across restarts and deployments.
 * - Saved results (e.g., reused saved explanations or viewing saved hints) NEVER count.
 * - Failed Groq calls (429, 401, unavailable model, 5xx) refund the reserved unit.
 */

import User from '../models/User.js';

export const DEFAULT_AI_HELP_DAILY_LIMIT = 10;

export function getAiHelpDailyLimit() {
  const raw = Number(process.env.AI_HELP_DAILY_LIMIT);
  if (Number.isFinite(raw) && raw > 0) {
    return Math.floor(raw);
  }
  return DEFAULT_AI_HELP_DAILY_LIMIT;
}

export function getUtcDateKey(now = new Date()) {
  const d = now instanceof Date ? now : new Date(now);
  return d.toISOString().slice(0, 10); // YYYY-MM-DD (UTC)
}

export function getNextUtcResetIso(now = new Date()) {
  const d = now instanceof Date ? now : new Date(now);
  const next = new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 0, 0)
  );
  return next.toISOString();
}

export function formatQuotaObject({ used = 0, limit = getAiHelpDailyLimit(), now = new Date() }) {
  const safeUsed = Math.max(0, Number(used) || 0);
  const safeLimit = Math.max(1, Number(limit) || DEFAULT_AI_HELP_DAILY_LIMIT);
  return {
    limit: safeLimit,
    used: Math.min(safeUsed, safeLimit),
    remaining: Math.max(0, safeLimit - safeUsed),
    resetAt: getNextUtcResetIso(now),
  };
}

export async function getUserAiHelpQuota(
  userId,
  { now = new Date(), UserModel = User } = {}
) {
  const limit = getAiHelpDailyLimit();
  const today = getUtcDateKey(now);

  const user = await UserModel.findById(userId)
    .select('aiHelpUsageDate aiHelpUsageCount')
    .lean();

  const used =
    user && user.aiHelpUsageDate === today
      ? Math.max(0, Number(user.aiHelpUsageCount) || 0)
      : 0;

  return formatQuotaObject({ used, limit, now });
}

/**
 * Atomically reserves 1 unit from the user's daily AI help allowance.
 * Returns { allowed: true, quota } if within limit, or { allowed: false, quota } if exhausted.
 */
export async function reserveUserAiHelpQuota(
  userId,
  { now = new Date(), UserModel = User } = {}
) {
  const limit = getAiHelpDailyLimit();
  const today = getUtcDateKey(now);

  // 1. If the user's stored date is from an earlier day (or unset), atomically roll over to today = 1
  const rolledOver = await UserModel.findOneAndUpdate(
    {
      _id: userId,
      aiHelpUsageDate: { $ne: today },
    },
    {
      $set: {
        aiHelpUsageDate: today,
        aiHelpUsageCount: 1,
      },
    },
    { returnDocument: 'after' }
  )
    .select('aiHelpUsageDate aiHelpUsageCount')
    .lean();

  if (rolledOver) {
    return {
      allowed: true,
      quota: formatQuotaObject({
        used: rolledOver.aiHelpUsageCount,
        limit,
        now,
      }),
    };
  }

  // 2. Same day: atomically increment ONLY if still under the daily limit
  const incremented = await UserModel.findOneAndUpdate(
    {
      _id: userId,
      aiHelpUsageDate: today,
      aiHelpUsageCount: { $lt: limit },
    },
    {
      $inc: { aiHelpUsageCount: 1 },
    },
    { returnDocument: 'after' }
  )
    .select('aiHelpUsageDate aiHelpUsageCount')
    .lean();

  if (incremented) {
    return {
      allowed: true,
      quota: formatQuotaObject({
        used: incremented.aiHelpUsageCount,
        limit,
        now,
      }),
    };
  }

  const current = await getUserAiHelpQuota(userId, { now, UserModel });
  return {
    allowed: false,
    quota: current,
  };
}

/**
 * Refunds 1 reserved unit when Groq returns an error (429, auth error, unavailable model, 5xx)
 * so failed requests NEVER burn the user's daily allowance.
 */
export async function refundUserAiHelpQuota(
  userId,
  { now = new Date(), UserModel = User } = {}
) {
  const today = getUtcDateKey(now);
  await UserModel.findOneAndUpdate(
    {
      _id: userId,
      aiHelpUsageDate: today,
      aiHelpUsageCount: { $gt: 0 },
    },
    {
      $inc: { aiHelpUsageCount: -1 },
    }
  ).lean();
}
