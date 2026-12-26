import Problem from '../models/Problem.js';
import {
  EASIER_SAMPLE_PROBLEMS,
  MAIN_SAMPLE_PROBLEMS,
} from '../data/sampleProblems.js';

/**
 * Inserts ONLY missing sample problems (source: "sample") on server startup.
 * Hard rule: NEVER modifies existing sample problems and NEVER touches any
 * user-created problems (source: "user"), users, attempts, or study rooms.
 */
export async function ensureMissingSamplesSeeded({ ProblemModel = Problem } = {}) {
  const allSlugs = [
    ...EASIER_SAMPLE_PROBLEMS.map((p) => p.slug),
    ...MAIN_SAMPLE_PROBLEMS.map((p) => p.slug),
  ];

  const existing = await ProblemModel.find({
    source: 'sample',
    slug: { $in: allSlugs },
  })
    .select('_id slug')
    .lean();

  const idBySlug = new Map(existing.map((doc) => [doc.slug, doc._id]));

  let insertedEasier = 0;
  for (const easier of EASIER_SAMPLE_PROBLEMS) {
    if (idBySlug.has(easier.slug)) continue;
    const created = await ProblemModel.create({
      ...easier,
      source: 'sample',
      easierProblem: null,
    });
    idBySlug.set(created.slug, created._id);
    insertedEasier += 1;
  }

  let insertedMain = 0;
  for (const sample of MAIN_SAMPLE_PROBLEMS) {
    if (idBySlug.has(sample.slug)) continue;
    const { easierSlug, ...problemData } = sample;
    const easierId = idBySlug.get(easierSlug) || null;
    const created = await ProblemModel.create({
      ...problemData,
      source: 'sample',
      easierProblem: easierId,
    });
    idBySlug.set(created.slug, created._id);
    insertedMain += 1;
  }

  if (insertedEasier > 0 || insertedMain > 0) {
    console.log(
      `[Seed] Added ${insertedMain} missing sample problem(s) and ${insertedEasier} missing warm-up sample(s).`
    );
  }

  return { insertedMain, insertedEasier };
}
