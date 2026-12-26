import mongoose from 'mongoose';

/**
 * Tracks app-wide daily usage counters (for example, GEMINI_TOTAL_DAILY_LIMIT)
 * in MongoDB so limits persist across restarts and deployments.
 */
const appDailyUsageSchema = new mongoose.Schema(
  {
    key: {
      type: String,
      required: true,
      trim: true,
    },
    date: {
      type: String, // YYYY-MM-DD (UTC)
      required: true,
      trim: true,
    },
    count: {
      type: Number,
      default: 0,
      min: 0,
    },
  },
  { timestamps: true }
);

appDailyUsageSchema.index({ key: 1, date: 1 }, { unique: true });

const AppDailyUsage = mongoose.model('AppDailyUsage', appDailyUsageSchema);

export default AppDailyUsage;
