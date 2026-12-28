import mongoose from 'mongoose';

/**
 * Records one document per (user, local calendar day YYYY-MM-DD) from now on.
 * Daily streaks on the Progress page are calculated strictly from this collection
 * (never backfilled or invented from older Attempt timestamps).
 */
const dailyActivitySchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    dateKey: {
      type: String,
      required: true,
      trim: true,
    },
    actionsCount: {
      type: Number,
      default: 1,
      min: 1,
    },
  },
  { timestamps: true }
);

dailyActivitySchema.index({ user: 1, dateKey: 1 }, { unique: true });

const DailyActivity = mongoose.model('DailyActivity', dailyActivitySchema);

export default DailyActivity;
