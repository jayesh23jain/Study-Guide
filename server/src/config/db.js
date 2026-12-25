import mongoose from 'mongoose';

// Mongoose tracks connection state as a number (0-3).
// Mapping it to words makes our /api/health response easy to read.
const READY_STATE_LABELS = {
  0: 'disconnected',
  1: 'connected',
  2: 'connecting',
  3: 'disconnecting',
};

let lastConnectionError = null;

/**
 * Connect to MongoDB using Mongoose.
 * Uses a short serverSelectionTimeoutMS so a missing/offline DB fails fast
 * with a clear log message instead of hanging for 30 seconds.
 */
export async function connectDB(mongoUri) {
  if (!mongoUri) {
    lastConnectionError = 'MONGO_URI is not set in server/.env';
    console.warn(`[DB] ${lastConnectionError}`);
    return false;
  }

  try {
    const conn = await mongoose.connect(mongoUri, {
      serverSelectionTimeoutMS: 5000,
    });
    lastConnectionError = null;
    console.log(`[DB] MongoDB connected: ${conn.connection.host}`);
    return true;
  } catch (error) {
    lastConnectionError = error.message;
    console.error(`[DB] MongoDB connection failed: ${error.message}`);
    return false;
  }
}

export function getDatabaseStatus() {
  const state = READY_STATE_LABELS[mongoose.connection.readyState] ?? 'unknown';
  return {
    state,
    error: state === 'connected' ? null : lastConnectionError,
  };
}
