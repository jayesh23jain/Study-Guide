import 'dotenv/config';
import mongoose from 'mongoose';
import { connectDB } from '../config/db.js';
import Problem from '../models/Problem.js';
import {
  EASIER_SAMPLE_PROBLEMS,
  MAIN_SAMPLE_PROBLEMS,
} from '../data/sampleProblems.js';

/**
 * Idempotent seed script for Phase 1.
 * Upserts the 3 hidden easier sample problems first, then upserts the 3 main
 * sample problems linked to their easier problem via ObjectId.
 * User-created problems (source: "user") are never modified or deleted.
 */
async function seedSamples() {
  const connected = await connectDB(process.env.MONGO_URI);
  if (!connected) {
    console.error('[Seed] Aborting because MongoDB is not connected.');
    process.exit(1);
  }

  try {
    const easierIdBySlug = new Map();

    // Step 1: Upsert the 3 hidden easier problems first so we have their _ids
    for (const easier of EASIER_SAMPLE_PROBLEMS) {
      const doc = await Problem.findOneAndUpdate(
        { slug: easier.slug },
        { $set: { ...easier, easierProblem: null } },
        { upsert: true, returnDocument: 'after', runValidators: true, setDefaultsOnInsert: true }
      );
      easierIdBySlug.set(doc.slug, doc._id);
    }

    // Step 2: Upsert the 3 main sample problems and link each to its easier problem
    for (const sample of MAIN_SAMPLE_PROBLEMS) {
      const { easierSlug, ...problemData } = sample;
      const easierId = easierIdBySlug.get(easierSlug) || null;

      await Problem.findOneAndUpdate(
        { slug: problemData.slug },
        { $set: { ...problemData, easierProblem: easierId } },
        { upsert: true, returnDocument: 'after', runValidators: true, setDefaultsOnInsert: true }
      );
    }

    console.log(
      `[Seed] Upserted ${MAIN_SAMPLE_PROBLEMS.length} sample problems and ${EASIER_SAMPLE_PROBLEMS.length} hidden easier problems.`
    );
  } finally {
    await mongoose.disconnect();
  }
}

seedSamples().catch((error) => {
  console.error('[Seed] Failed:', error);
  process.exit(1);
});
