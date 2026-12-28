import mongoose from 'mongoose';

/**
 * Spaced-repetition review schedule per (user, problem) for "Revise today".
 * Stages correspond to intervals: stage 0 = 1 day, stage 1 = 3 days, stage 2 = 7 days.
 * Passing on or after `dueDateKey` advances to the next stage; passing stage 2 marks `done`.
 * Failing a Submit (or using a hint / opening a warm-up) restarts at stage 0 (due +1 day).
 */
const reviewItemSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    problem: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Problem',
      required: true,
    },
    // 0 -> 1 day, 1 -> 3 days, 2 -> 7 days
    stage: {
      type: Number,
      enum: [0, 1, 2],
      default: 0,
    },
    status: {
      type: String,
      enum: ['active', 'done'],
      default: 'active',
    },
    // User's local calendar date string (YYYY-MM-DD) when the problem is due
    dueDateKey: {
      type: String,
      required: true,
      trim: true,
    },
    // Stable identifier for the current revision cycle so refreshing `?revise=1`
    // restores the same single revision attempt without creating duplicates.
    revisionKey: {
      type: String,
      default: '',
      trim: true,
    },
    lastTrigger: {
      type: String,
      enum: ['failed_submit', 'hint', 'warmup', 'passed_review'],
      default: 'failed_submit',
    },
    lastReviewedAt: {
      type: Date,
      default: Date.now,
    },
    completedAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true }
);

reviewItemSchema.index({ user: 1, problem: 1 }, { unique: true });
reviewItemSchema.index({ user: 1, status: 1, dueDateKey: 1 });

const ReviewItem = mongoose.model('ReviewItem', reviewItemSchema);

export default ReviewItem;
