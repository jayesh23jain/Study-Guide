import {
  addDaysToDateKey,
  dateKeyToUtcMs,
  diffDateKeys,
} from './spacedRepetition.js';

export const WEAK_TOPIC_MIN_ATTEMPTED = 3;
export const WEAK_TOPIC_MAX_SOLVE_RATE = 0.7; // < 70% solved

/**
 * Computes current & longest daily streaks strictly from recorded DailyActivity
 * date keys (YYYY-MM-DD in the user's local timezone). Never invents past streaks
 * from older Attempt documents.
 */
export function computeDailyStreak(activityDateKeys = [], todayDateKey) {
  const validUnique = Array.from(
    new Set(
      (activityDateKeys || []).filter((k) => dateKeyToUtcMs(k) !== null)
    )
  ).sort();

  const dateSet = new Set(validUnique);
  const activeToday = dateSet.has(todayDateKey);
  const yesterdayKey = addDaysToDateKey(todayDateKey, -1);

  // Current streak: count consecutive active days ending today, or ending yesterday
  // (grace window during today before the user's first practice action of the day).
  let current = 0;
  let cursor = activeToday
    ? todayDateKey
    : dateSet.has(yesterdayKey)
      ? yesterdayKey
      : null;

  while (cursor && dateSet.has(cursor)) {
    current += 1;
    cursor = addDaysToDateKey(cursor, -1);
  }

  // Longest streak across all recorded DailyActivity dates
  let longest = 0;
  let run = 0;
  let prevKey = null;
  for (const key of validUnique) {
    if (prevKey && diffDateKeys(prevKey, key) === 1) {
      run += 1;
    } else {
      run = 1;
    }
    if (run > longest) longest = run;
    prevKey = key;
  }

  // Last 14 local calendar days (oldest -> today) for the activity strip UI
  const recentDays = [];
  for (let offset = -13; offset <= 0; offset++) {
    const key = addDaysToDateKey(todayDateKey, offset);
    recentDays.push({
      dateKey: key,
      active: dateSet.has(key),
      isToday: offset === 0,
    });
  }

  return {
    current,
    longest,
    activeToday,
    totalActiveDays: validUnique.length,
    recentDays,
  };
}

/**
 * Aggregates solved and attempted counts per unique main problem across
 * difficulty levels and concepts, plus Weak Topics (strictly concepts with
 * at least 3 attempted problems and solve rate < 70%).
 */
export function computeProgressBreakdown(attempts = []) {
  // Collapse multiple attempts on the same problem into one unique problem record
  const byProblem = new Map();

  for (const att of attempts || []) {
    const prob = att?.problem;
    if (!prob || prob.isEasierProblem) continue;
    // Study room shared-notepad entries do not count as solo solves/attempts
    if (att.studyRoomCode) continue;

    const probId = String(prob._id || prob.slug);
    let rec = byProblem.get(probId);
    if (!rec) {
      rec = {
        difficulty: ['Easy', 'Medium', 'Hard'].includes(prob.difficulty)
          ? prob.difficulty
          : 'Easy',
        concepts: Array.isArray(prob.concepts) ? prob.concepts : [],
        solved: false,
      };
      byProblem.set(probId, rec);
    }
    if (att.status === 'passed') {
      rec.solved = true;
    }
  }

  const diffBuckets = {
    Easy: { difficulty: 'Easy', solved: 0, attempted: 0 },
    Medium: { difficulty: 'Medium', solved: 0, attempted: 0 },
    Hard: { difficulty: 'Hard', solved: 0, attempted: 0 },
  };
  const conceptMap = new Map(); // lowercase -> { concept, solved, attempted }

  let totalAttempted = 0;
  let totalSolved = 0;

  for (const rec of byProblem.values()) {
    totalAttempted += 1;
    if (rec.solved) totalSolved += 1;

    const d = diffBuckets[rec.difficulty];
    d.attempted += 1;
    if (rec.solved) d.solved += 1;

    const seenConcepts = new Set();
    for (const rawConcept of rec.concepts) {
      const clean = String(rawConcept || '').trim();
      if (!clean) continue;
      const norm = clean.toLowerCase();
      if (seenConcepts.has(norm)) continue;
      seenConcepts.add(norm);

      let entry = conceptMap.get(norm);
      if (!entry) {
        entry = { concept: clean, solved: 0, attempted: 0 };
        conceptMap.set(norm, entry);
      }
      entry.attempted += 1;
      if (rec.solved) entry.solved += 1;
    }
  }

  const withRate = (item) => ({
    ...item,
    solveRate:
      item.attempted > 0 ? Math.round((item.solved / item.attempted) * 100) : 0,
  });

  const byDifficulty = ['Easy', 'Medium', 'Hard'].map((k) =>
    withRate(diffBuckets[k])
  );

  const byConcept = Array.from(conceptMap.values())
    .map(withRate)
    .sort((a, b) => {
      if (b.attempted !== a.attempted) return b.attempted - a.attempted;
      return a.concept.localeCompare(b.concept);
    });

  // Weak topics: ONLY concepts with at least 3 attempted problems and solve rate < 70%
  const weakTopics = byConcept
    .filter(
      (c) =>
        c.attempted >= WEAK_TOPIC_MIN_ATTEMPTED &&
        c.solved / c.attempted < WEAK_TOPIC_MAX_SOLVE_RATE
    )
    .sort((a, b) => {
      const rateA = a.solved / a.attempted;
      const rateB = b.solved / b.attempted;
      if (rateA !== rateB) return rateA - rateB;
      if (b.attempted !== a.attempted) return b.attempted - a.attempted;
      return a.concept.localeCompare(b.concept);
    });

  return {
    summary: {
      totalAttempted,
      totalSolved,
      solveRate:
        totalAttempted > 0
          ? Math.round((totalSolved / totalAttempted) * 100)
          : 0,
    },
    byDifficulty,
    byConcept,
    weakTopics,
  };
}
