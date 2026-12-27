import { getDatabaseStatus } from '../config/db.js';

/**
 * GET /api/health
 * Reports whether the Express server is reachable and whether MongoDB is connected.
 * Never exposes raw internal database error messages publicly.
 */
export function getHealth(_req, res) {
  const db = getDatabaseStatus();

  res.status(200).json({
    status: db.state === 'connected' ? 'ok' : 'degraded',
    message: 'server connected',
    database: db.state,
    databaseError: db.state === 'connected' ? null : 'Database unavailable',
    timestamp: new Date().toISOString(),
  });
}
