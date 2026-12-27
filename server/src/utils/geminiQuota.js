/**
 * Per-user AND app-wide daily quota enforcement for Gemini actions
 * (Auto-fill, Stage 1 signature, Stage 2 tests, Stage 3 warm-up generation).
 * - Per-user cap: GEMINI_DAILY_LIMIT (default: 6 per UTC day).
 * - App-wide cap: GEMINI_TOTAL_DAILY_LIMIT (default: 18 per UTC day) so the
 *   shared free-tier Gemini key stays safely below its ~20 RPD ceiling.
 * - Failed Gemini calls refund BOTH the user and app-wide units.
 * - Zero-AI local warm-up re-verification never calls Gemini and never uses quota.
 */

import User from '../models/User.js';
import AppDailyUsage from '../models/AppDailyUsage.js';
import {
  formatQuotaObject,
  getUtcDateKey,
} from './aiHelpQuota.js';

export const DEFAULT_GEMINI_DAILY_LIMIT = 6;
export const DEFAULT_GEMINI_TOTAL_DAILY_LIMIT = 18;
const APP_GEMINI_KEY = 'gemini';

export function getGeminiDailyLimit() {
  const raw = Number(process.env.GEMINI_DAILY_LIMIT);
  if (Number.isFinite(raw) && raw > 0) {
    return Math.floor(raw);
  }
  return DEFAULT_GEMINI_DAILY_LIMIT;
}

export function getGeminiTotalDailyLimit() {
  const raw = Number(process.env.GEMINI_TOTAL_DAILY_LIMIT);
  if (Number.isFinite(raw) && raw > 0) {
    return Math.floor(raw);
  }
  return DEFAULT_GEMINI_TOTAL_DAILY_LIMIT;
}

export async function getGeminiQuotaStatus(
  userId,
  {
    now = new Date(),
    UserModel = User,
    AppUsageModel = AppDailyUsage,
  } = {}
) {
  const userLimit = getGeminiDailyLimit();
  const appLimit = getGeminiTotalDailyLimit();
  const today = getUtcDateKey(now);

  const [user, appDoc] = await Promise.all([
    UserModel.findById(userId).select('geminiUsageDate geminiUsageCount').lean(),
    AppUsageModel.findOne({ key: APP_GEMINI_KEY, date: today })
      .select('count')
      .lean(),
  ]);

  const userUsed =
    user && user.geminiUsageDate === today
      ? Math.max(0, Number(user.geminiUsageCount) || 0)
      : 0;
  const appUsed = appDoc ? Math.max(0, Number(appDoc.count) || 0) : 0;

  return {
    user: formatQuotaObject({ used: userUsed, limit: userLimit, now }),
    app: formatQuotaObject({ used: appUsed, limit: appLimit, now }),
  };
}

/**
 * Atomically reserves 1 unit from BOTH the user's daily Gemini quota AND the
 * app-wide daily Gemini cap. Rolls back the user unit if the app-wide cap is full.
 */
export async function reserveGeminiQuota(
  userId,
  {
    now = new Date(),
    UserModel = User,
    AppUsageModel = AppDailyUsage,
  } = {}
) {
  const userLimit = getGeminiDailyLimit();
  const appLimit = getGeminiTotalDailyLimit();
  const today = getUtcDateKey(now);

  // 1. Reserve per-user unit (handle day rollover or same-day increment atomically)
  let userDoc = await UserModel.findOneAndUpdate(
    { _id: userId, geminiUsageDate: { $ne: today } },
    { $set: { geminiUsageDate: today, geminiUsageCount: 1 } },
    { returnDocument: 'after' }
  )
    .select('geminiUsageDate geminiUsageCount')
    .lean();

  if (!userDoc) {
    userDoc = await UserModel.findOneAndUpdate(
      { _id: userId, geminiUsageDate: today, geminiUsageCount: { $lt: userLimit } },
      { $inc: { geminiUsageCount: 1 } },
      { returnDocument: 'after' }
    )
      .select('geminiUsageDate geminiUsageCount')
      .lean();
  }

  if (!userDoc) {
    const quota = await getGeminiQuotaStatus(userId, {
      now,
      UserModel,
      AppUsageModel,
    });
    return { allowed: false, scope: 'user', quota };
  }

  // 2. Ensure today's app-wide counter document exists (idempotent upsert-on-insert)
  try {
    await AppUsageModel.updateOne(
      { key: APP_GEMINI_KEY, date: today },
      { $setOnInsert: { key: APP_GEMINI_KEY, date: today, count: 0 } },
      { upsert: true }
    );
  } catch (err) {
    // Ignore duplicate key race if two requests upsert today's doc simultaneously
    if (err?.code !== 11000) {
      await UserModel.findOneAndUpdate(
        { _id: userId, geminiUsageDate: today, geminiUsageCount: { $gt: 0 } },
        { $inc: { geminiUsageCount: -1 } }
      ).lean();
      throw err;
    }
  }

  // 3. Atomically increment app-wide counter ONLY if below GEMINI_TOTAL_DAILY_LIMIT
  const appDoc = await AppUsageModel.findOneAndUpdate(
    { key: APP_GEMINI_KEY, date: today, count: { $lt: appLimit } },
    { $inc: { count: 1 } },
    { returnDocument: 'after' }
  )
    .select('count')
    .lean();

  if (!appDoc) {
    // Roll back the user's unit because the app-wide cap rejected this request
    await UserModel.findOneAndUpdate(
      { _id: userId, geminiUsageDate: today, geminiUsageCount: { $gt: 0 } },
      { $inc: { geminiUsageCount: -1 } }
    ).lean();
    const quota = await getGeminiQuotaStatus(userId, {
      now,
      UserModel,
      AppUsageModel,
    });
    return { allowed: false, scope: 'app', quota };
  }

  return {
    allowed: true,
    scope: null,
    quota: {
      user: formatQuotaObject({
        used: userDoc.geminiUsageCount,
        limit: userLimit,
        now,
      }),
      app: formatQuotaObject({
        used: appDoc.count,
        limit: appLimit,
        now,
      }),
    },
  };
}

/**
 * Refunds 1 unit from BOTH the user's daily counter and the app-wide counter
 * when a Gemini request fails (429, 503, auth error, empty response).
 */
export async function refundGeminiQuota(
  userId,
  {
    now = new Date(),
    UserModel = User,
    AppUsageModel = AppDailyUsage,
  } = {}
) {
  const today = getUtcDateKey(now);
  await Promise.all([
    UserModel.findOneAndUpdate(
      { _id: userId, geminiUsageDate: today, geminiUsageCount: { $gt: 0 } },
      { $inc: { geminiUsageCount: -1 } }
    ).lean(),
    AppUsageModel.findOneAndUpdate(
      { key: APP_GEMINI_KEY, date: today, count: { $gt: 0 } },
      { $inc: { count: -1 } }
    ).lean(),
  ]);
}
