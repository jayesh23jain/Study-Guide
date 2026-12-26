import bcrypt from 'bcryptjs';
import User from '../models/User.js';
import Problem from '../models/Problem.js';
import { signAuthToken } from '../middleware/authMiddleware.js';

const MIN_PASSWORD_LENGTH = 8;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function formatUser(user) {
  return {
    _id: user._id,
    name: user.name,
    email: user.email,
  };
}

/**
 * POST /api/auth/signup
 * Creates a new user with a bcrypt-hashed password (minimum 8 characters).
 * If this is the very first user account, automatically claims any existing
 * unowned `source: "user"` problems (`owner: null`) so pre-Phase-4 problems
 * are kept privately under that first account.
 */
export async function signup(req, res, next) {
  try {
    const name = String(req.body?.name || '').trim();
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');

    if (!name) {
      return res.status(400).json({ error: 'Name is required.' });
    }
    if (!email || !EMAIL_RE.test(email)) {
      return res.status(400).json({ error: 'Please enter a valid email address.' });
    }
    if (password.length < MIN_PASSWORD_LENGTH) {
      return res.status(400).json({
        error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`,
      });
    }

    const existing = await User.findOne({ email }).lean();
    if (existing) {
      return res.status(409).json({
        error: 'An account with this email already exists. Try logging in.',
      });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const user = await User.create({ name, email, passwordHash });

    // Preserve any existing pre-Phase-4 user problems by assigning unowned
    // source:"user" problems (including hidden easier problems) to the first user.
    let claimedProblems = 0;
    const totalUsers = await User.countDocuments();
    if (totalUsers === 1) {
      const claimResult = await Problem.updateMany(
        {
          source: 'user',
          $or: [{ owner: null }, { owner: { $exists: false } }],
        },
        { $set: { owner: user._id } }
      );
      claimedProblems = claimResult.modifiedCount || 0;
    }

    const token = signAuthToken(user);

    res.status(201).json({
      token,
      user: formatUser(user),
      claimedProblems,
    });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /api/auth/login
 * Verifies email + bcrypt password hash and returns a signed JWT.
 */
export async function login(req, res, next) {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');

    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required.' });
    }

    const user = await User.findOne({ email }).select('+passwordHash');
    if (!user) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    const matches = await bcrypt.compare(password, user.passwordHash);
    if (!matches) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    const token = signAuthToken(user);

    res.json({
      token,
      user: formatUser(user),
    });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /api/auth/me
 * Validates the current JWT and returns the logged-in user profile.
 */
export async function getMe(req, res, next) {
  try {
    const user = await User.findById(req.user._id).lean();
    if (!user) {
      return res.status(401).json({
        error: 'Account not found. Please log in again.',
        code: 'INVALID_TOKEN',
      });
    }

    res.json({ user: formatUser(user) });
  } catch (error) {
    next(error);
  }
}
