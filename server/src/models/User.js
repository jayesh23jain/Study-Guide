import mongoose from 'mongoose';

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 80,
    },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },
    // select: false prevents passwordHash from ever being returned by default queries
    passwordHash: {
      type: String,
      required: true,
      select: false,
    },
    // Daily AI help quota tracking (shared by Phase 6 hints & Phase 8 explanations)
    aiHelpUsageDate: {
      type: String,
      default: '',
    },
    aiHelpUsageCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    // Daily Gemini quota tracking (question import, tests, warm-ups)
    geminiUsageDate: {
      type: String,
      default: '',
    },
    geminiUsageCount: {
      type: Number,
      default: 0,
      min: 0,
    },
  },
  { timestamps: true }
);

const User = mongoose.model('User', userSchema);

export default User;
