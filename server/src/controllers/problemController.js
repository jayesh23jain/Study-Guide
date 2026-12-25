import Problem, { PARAM_TYPES } from '../models/Problem.js';

const ALLOWED_DIFFICULTIES = ['Easy', 'Medium', 'Hard'];
const JS_IDENTIFIER_RE = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/;

// Turn a title like "Two Sum!" into a URL-safe slug like "two-sum".
function slugifyTitle(title) {
  const base = title
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

  return base || 'problem';
}

// Guarantee a unique slug in MongoDB (e.g. "two-sum" -> "two-sum-2" if taken).
async function generateUniqueSlug(title) {
  const base = slugifyTitle(title);
  let candidate = base;
  let counter = 2;

  while (await Problem.exists({ slug: candidate })) {
    candidate = `${base}-${counter}`;
    counter += 1;
  }

  return candidate;
}

// Build a clean default JS skeleton when the user hasn't provided starterCode yet.
function buildDefaultStarterCode(functionName, params = []) {
  if (functionName) {
    const argList = params.map((p) => p.name).join(', ');
    return `function ${functionName}(${argList}) {\n  // Write your solution here\n}\n`;
  }
  return `// Write your JavaScript solution here\nfunction solve() {\n  \n}\n`;
}

// Shared validation & normalization used by both createProblem and updateProblem.
function validateUserProblemBody(body = {}) {
  const {
    title,
    statement,
    difficulty = 'Easy',
    concepts = [],
    constraints = [],
    functionName = '',
    params = [],
    returnType = '',
    anyOrder = false,
    starterCode = '',
  } = body;

  if (!title || !String(title).trim()) {
    return { error: 'Title is required.' };
  }
  if (!statement || !String(statement).trim()) {
    return { error: 'Problem statement is required.' };
  }
  if (!ALLOWED_DIFFICULTIES.includes(difficulty)) {
    return { error: 'Difficulty must be Easy, Medium, or Hard.' };
  }

  const cleanFunctionName = String(functionName).trim();
  if (cleanFunctionName && !JS_IDENTIFIER_RE.test(cleanFunctionName)) {
    return {
      error: 'Function name must be a valid JavaScript identifier (e.g. twoSum).',
    };
  }

  // Validate optional typed params against version 1 types
  const cleanParams = [];
  if (Array.isArray(params)) {
    for (const p of params) {
      const name = String(p?.name || '').trim();
      const type = String(p?.type || '').trim();
      if (!name && !type) continue;
      if (!name || !JS_IDENTIFIER_RE.test(name)) {
        return {
          error: `Invalid parameter name "${name}". Use a valid JS identifier.`,
        };
      }
      if (!PARAM_TYPES.includes(type)) {
        return {
          error: `Unsupported parameter type "${type}". Allowed: ${PARAM_TYPES.join(', ')}.`,
        };
      }
      cleanParams.push({ name, type });
    }
  }

  const cleanReturnType = String(returnType || '').trim();
  if (cleanReturnType && !PARAM_TYPES.includes(cleanReturnType)) {
    return { error: `Unsupported return type "${cleanReturnType}".` };
  }

  // Normalize concepts from either array of strings or comma-separated string
  const cleanConcepts = (
    Array.isArray(concepts) ? concepts : String(concepts).split(',')
  )
    .map((c) => String(c).trim())
    .filter(Boolean);

  // Normalize constraints from strings or objects
  const cleanConstraints = Array.isArray(constraints)
    ? constraints
        .map((item) => {
          if (typeof item === 'string') {
            const description = item.trim();
            return description ? { param: '', description } : null;
          }
          const description = String(item?.description || '').trim();
          if (!description) return null;
          return {
            param: String(item?.param || '').trim(),
            description,
            ...(item.min !== undefined ? { min: item.min } : {}),
            ...(item.max !== undefined ? { max: item.max } : {}),
            ...(item.minLength !== undefined ? { minLength: item.minLength } : {}),
            ...(item.maxLength !== undefined ? { maxLength: item.maxLength } : {}),
          };
        })
        .filter(Boolean)
    : [];

  const cleanStarterCode = String(starterCode).trim()
    ? String(starterCode)
    : buildDefaultStarterCode(cleanFunctionName, cleanParams);

  return {
    data: {
      title: String(title).trim(),
      statement: String(statement).trim(),
      difficulty,
      concepts: cleanConcepts,
      constraints: cleanConstraints,
      functionName: cleanFunctionName,
      params: cleanParams,
      returnType: cleanReturnType,
      anyOrder: Boolean(anyOrder),
      starterCode: cleanStarterCode,
    },
  };
}

/**
 * GET /api/problems
 * Lists all visible problems (hiding easier fallback problems until Phase 7).
 * Optional query: ?source=sample or ?source=user
 */
export async function listProblems(req, res, next) {
  try {
    const filter = { isEasierProblem: false };

    if (req.query.source === 'sample' || req.query.source === 'user') {
      filter.source = req.query.source;
    }

    const problems = await Problem.find(filter)
      .select(
        'slug title difficulty source verificationStatus concepts functionName params returnType anyOrder createdAt'
      )
      // Sort user problems before samples, newest first within each group
      .sort({ source: -1, createdAt: -1 })
      .lean();

    res.json({ problems });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /api/problems/:slug
 * Fetches one problem for the editor and browser Web Worker runner.
 * Per AGENTS.md, referenceSolution may reach the browser so custom-input
 * expected outputs run ONLY in a browser Web Worker (never on the server).
 */
export async function getProblemBySlug(req, res, next) {
  try {
    const slug = req.params.slug.toLowerCase().trim();
    const problem = await Problem.findOne({ slug }).lean();

    if (!problem) {
      return res.status(404).json({ error: `Problem "${slug}" not found.` });
    }

    const allTests = problem.tests || [];
    const examples = allTests.filter((t) => t.isExample);

    res.json({
      problem: {
        _id: problem._id,
        slug: problem.slug,
        title: problem.title,
        difficulty: problem.difficulty,
        statement: problem.statement,
        source: problem.source,
        functionName: problem.functionName,
        params: problem.params,
        returnType: problem.returnType,
        starterCode:
          problem.starterCode ||
          buildDefaultStarterCode(problem.functionName, problem.params),
        constraints: problem.constraints,
        examples,
        tests: allTests,
        totalTests: allTests.length,
        referenceSolution: problem.referenceSolution || '',
        anyOrder: problem.anyOrder,
        verificationStatus: problem.verificationStatus,
        concepts: problem.concepts,
        isEasierProblem: problem.isEasierProblem,
        createdAt: problem.createdAt,
      },
    });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /api/problems
 * Creates a user-added problem (source: "user").
 */
export async function createProblem(req, res, next) {
  try {
    const { data, error } = validateUserProblemBody(req.body);
    if (error) {
      return res.status(400).json({ error });
    }

    const slug = await generateUniqueSlug(data.title);

    const created = await Problem.create({
      ...data,
      slug,
      source: 'user',
      isEasierProblem: false,
      easierProblem: null,
      verificationStatus: 'unverified',
    });

    res.status(201).json({
      problem: {
        _id: created._id,
        slug: created.slug,
        title: created.title,
        difficulty: created.difficulty,
        source: created.source,
        verificationStatus: created.verificationStatus,
      },
    });
  } catch (error) {
    next(error);
  }
}

/**
 * PUT /api/problems/:slug
 * Updates a user-added problem (source: "user" only).
 * Sample problems cannot be edited through this endpoint.
 */
export async function updateProblem(req, res, next) {
  try {
    const slug = req.params.slug.toLowerCase().trim();
    const existing = await Problem.findOne({ slug });

    if (!existing) {
      return res.status(404).json({ error: `Problem "${slug}" not found.` });
    }

    if (existing.source !== 'user') {
      return res
        .status(403)
        .json({ error: 'Sample problems cannot be edited.' });
    }

    const { data, error } = validateUserProblemBody(req.body);
    if (error) {
      return res.status(400).json({ error });
    }

    Object.assign(existing, data);
    await existing.save();

    res.json({
      problem: {
        _id: existing._id,
        slug: existing.slug,
        title: existing.title,
        difficulty: existing.difficulty,
        source: existing.source,
        verificationStatus: existing.verificationStatus,
      },
    });
  } catch (error) {
    next(error);
  }
}
