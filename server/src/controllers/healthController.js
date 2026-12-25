import { getDatabaseStatus } from '../config/db.js';

/**
 * GET /api/health
 * Reports whether the Express server is reachable and whether MongoDB is connected.
 */
export function getHealth(_req, res) {
  const db = getDatabaseStatus();

  res.status(200).json({
    status: db.state === 'connected' ? 'ok' : 'degraded',
    message: 'server connected',
    database: db.state,
    databaseError: db.error,
    timestamp: new Date().toISOString(),
  });
}
