import mongoose from 'mongoose';

// Supported input/return types (version 1 + binary trees; no linked lists)
export const PARAM_TYPES = [
  'int',
  'string',
  'boolean',
  'int[]',
  'string[]',
  'int[][]',
  'tree',
];

const paramSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    type: { type: String, enum: PARAM_TYPES, required: true },
  },
  { _id: false }
);

// Constraints hold readable text for Phase 1 display plus optional numeric bounds
// that Phase 2B will use to validate custom inputs and generate tests.
const constraintSchema = new mongoose.Schema(
  {
    param: { type: String, default: '', trim: true },
    description: { type: String, required: true, trim: true },
    min: { type: Number },
    max: { type: Number },
    minLength: { type: Number },
    maxLength: { type: Number },
  },
  { _id: false }
);

const testCaseSchema = new mongoose.Schema(
  {
    // Mixed lets us store structured JSON inputs like { nums: [2,7,11,15], target: 9 }
    input: { type: mongoose.Schema.Types.Mixed, required: true },
    expected: { type: mongoose.Schema.Types.Mixed, required: true },
    isExample: { type: Boolean, default: false },
    explanation: { type: String, default: '' },
    label: { type: String, default: '' },
    sizeSummary: { type: String, default: '' },
  },
  { _id: false }
);

// Lightweight seed descriptors for medium, large, and max-length tests.
// Large inputs are regenerated deterministically in a browser Web Worker from
// these seeds on Submit — never stored as massive JSON arrays in MongoDB.
const seedTestSchema = new mongoose.Schema(
  {
    label: { type: String, required: true, trim: true },
    tier: {
      type: String,
      enum: [
        'min-length',
        'small',
        'medium',
        'large',
        'max-length',
        'all-min',
        'all-max',
      ],
      required: true,
    },
    seed: { type: Number, required: true },
    sizeHint: { type: Number, required: true },
    valueMode: {
      type: String,
      enum: ['random', 'all-min', 'all-max'],
      default: 'random',
    },
    treeShape: {
      type: String,
      enum: ['', 'empty', 'single', 'balanced', 'left-skewed', 'right-skewed'],
      default: '',
    },
    uniqueValues: {
      type: Boolean,
      default: false,
    },
    sizeSummary: { type: String, default: '' },
    cappedFrom: { type: Number, default: null },
  },
  { _id: false }
);

const problemSchema = new mongoose.Schema(
  {
    slug: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
    },
    difficulty: {
      type: String,
      enum: ['Easy', 'Medium', 'Hard'],
      default: 'Easy',
    },
    statement: {
      type: String,
      required: true,
      trim: true,
    },
    // Sample and user problems share the exact same schema, runner, and rules.
    source: {
      type: String,
      enum: ['sample', 'user'],
      required: true,
      default: 'user',
    },
    // Owner of a private user problem (null for shared sample problems).
    owner: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true,
    },
    // AI-filled fields are optional for user problems in Phase 1 (filled in Phase 2B).
    functionName: {
      type: String,
      trim: true,
      default: '',
    },
    params: {
      type: [paramSchema],
      default: [],
    },
    returnType: {
      type: String,
      enum: [...PARAM_TYPES, ''],
      default: '',
    },
    starterCode: {
      type: String,
      default: '',
    },
    constraints: {
      type: [constraintSchema],
      default: [],
    },
    tests: {
      type: [testCaseSchema],
      default: [],
    },
    seedTests: {
      type: [seedTestSchema],
      default: [],
    },
    // Visible warnings if any tier was capped at the 1,000,000 browser limit
    // or could not be generated/verified — never skip or cap silently.
    tierWarnings: {
      type: [String],
      default: [],
    },
    // Reference, brute-force, and generator code run ONLY in a browser Web Worker (never on server).
    referenceSolution: {
      type: String,
      default: '',
    },
    bruteForceSolution: {
      type: String,
      default: '',
    },
    inputGenerator: {
      type: String,
      default: '',
    },
    anyOrder: {
      type: Boolean,
      default: false,
    },
    // Use a static default so Mongoose query upserts (setDefaultsOnInsert)
    // do not call a function default with `this === null`.
    verificationStatus: {
      type: String,
      enum: ['verified', 'unverified'],
      default: 'unverified',
    },
    verificationNote: {
      type: String,
      default: '',
    },
    // Set to true on new user problems or when constraints change so the UI
    // automatically regenerates & re-verifies tests in a browser Web Worker.
    testsStale: {
      type: Boolean,
      default: false,
    },
    concepts: {
      type: [String],
      default: [],
    },
    // Links a main problem to its hidden easier fallback problem (used in Phase 7).
    easierProblem: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Problem',
      default: null,
    },
    // Easier problems stay hidden from the main problem list until Phase 7 offers them.
    isEasierProblem: {
      type: Boolean,
      default: false,
    },
  },
  { timestamps: true }
);

// Guardrails from PLAN.md:
// 1. Sample problems must declare a functionName (optional for user problems in Phase 1).
// 2. Never make an easier problem for an easier problem.
problemSchema.pre('validate', function validateProblemRules() {
  if (this.source === 'sample' && !this.functionName) {
    this.invalidate('functionName', 'Sample problems must specify a functionName.');
  }
  if (this.isEasierProblem && this.easierProblem) {
    this.invalidate(
      'easierProblem',
      'An easier problem cannot link to another easier problem.'
    );
  }
});

problemSchema.index({ isEasierProblem: 1, source: 1, owner: 1, createdAt: -1 });
problemSchema.index({ easierProblem: 1 });

const Problem = mongoose.model('Problem', problemSchema);

export default Problem;
