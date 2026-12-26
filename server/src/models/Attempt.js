import mongoose from 'mongoose';

/**
 * Stores a user's private attempt on a problem.
 * One active attempt (`isActive: true`) is kept per (user, problem) and updated
 * on Save, Submit, and Dry run. Clicking "Start Fresh" archives the previous
 * active attempt (`isActive: false`) and creates a new active attempt.
 */
const attemptSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    problem: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Problem',
      required: true,
      index: true,
    },
    code: {
      type: String,
      default: '',
    },
    // Once "passed" is reached on full tests, server rules keep it "passed"
    // even if a later Submit fails. "Examples only" submits never become "passed".
    status: {
      type: String,
      enum: ['in_progress', 'passed', 'failed'],
      default: 'in_progress',
    },
    passedTests: {
      type: Number,
      default: 0,
    },
    totalTests: {
      type: Number,
      default: 0,
    },
    // Phase 5 ("What I learned" notes) + timestamp for draft-vs-server conflict detection
    notes: {
      type: String,
      default: '',
    },
    notesUpdatedAt: {
      type: Date,
      default: null,
    },
    // Phase 6 & 7: hints saved on the active attempt; hintsUsed tracks highest
    // sequential level successfully generated (0..3).
    hintsUsed: {
      type: Number,
      default: 0,
      min: 0,
      max: 3,
    },
    hints: {
      type: [
        new mongoose.Schema(
          {
            level: { type: Number, enum: [1, 2, 3], required: true },
            question: { type: String, default: '' },
            text: { type: String, required: true },
            provider: {
              type: String,
              enum: ['gemini', 'ollama'],
              default: 'ollama',
            },
            model: { type: String, default: '' },
            isRetry: { type: Boolean, default: false },
            createdAt: { type: Date, default: Date.now },
          },
          { _id: false }
        ),
      ],
      default: [],
    },
    // Phase 7: unlocked on a non-easier problem after all 3 hints AND another failed Submit.
    // Reset to false on "Start Fresh".
    easierOfferUnlocked: {
      type: Boolean,
      default: false,
    },
    // Saved Test Input / Dry Run input snapshot ({ rawInputs, freeformArgsText })
    dryRunInput: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    // Reserved for Phase 8 (Explanation after success)
    explanationViewed: {
      type: Boolean,
      default: false,
    },
    isActive: {
      type: Boolean,
      default: true,
      index: true,
    },
    date: {
      type: Date,
      default: Date.now,
    },
  },
  { timestamps: true }
);

attemptSchema.index({ user: 1, problem: 1, isActive: 1 });
attemptSchema.index({ user: 1, date: -1 });

const Attempt = mongoose.model('Attempt', attemptSchema);

export default Attempt;
