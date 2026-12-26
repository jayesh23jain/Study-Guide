import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import express from 'express';
import cors from 'cors';
import healthRoutes from './routes/healthRoutes.js';
import authRoutes from './routes/authRoutes.js';
import problemRoutes from './routes/problemRoutes.js';
import attemptRoutes from './routes/attemptRoutes.js';
import hintRoutes from './routes/hintRoutes.js';
import explanationRoutes from './routes/explanationRoutes.js';
import roomRoutes from './routes/roomRoutes.js';
import aiRoutes from './routes/aiRoutes.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CLIENT_DIST_DIR = path.resolve(__dirname, '../../client/dist');
const CLIENT_INDEX_HTML = path.join(CLIENT_DIST_DIR, 'index.html');

function parseAllowedOrigins() {
  const raw = (process.env.CLIENT_ORIGIN || '').trim();
  if (!raw) return true; // same-origin or local dev proxy
  const list = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return list.length === 1 ? list[0] : list;
}

// Keeping Express app setup separate from app.listen() (in index.js)
// makes routes easy to test without starting a real network port.
const app = express();

// Trust the first reverse proxy (Render, etc.) so rate limits see real client IPs
app.set('trust proxy', 1);

// Allow requests from our React dev server or configured production origin(s)
app.use(
  cors({
    origin: parseAllowedOrigins(),
  })
);

// Parse incoming JSON request bodies (15mb supports base64 image/PDF uploads up to 10MB)
app.use(express.json({ limit: '15mb' }));

// Mount API routes
app.use('/api/health', healthRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/problems', problemRoutes);
app.use('/api/attempts', attemptRoutes);
app.use('/api/hints', hintRoutes);
app.use('/api/explanations', explanationRoutes);
app.use('/api/rooms', roomRoutes);
app.use('/api/ai', aiRoutes);

// Always return JSON 404 for unknown /api/* routes (even when serving SPA static files)
app.use('/api', (req, res) => {
  res.status(404).json({
    error: `Route not found: ${req.method} ${req.originalUrl}`,
  });
});

// In production (single-service deploy on Render), serve the built React app
// from the same origin as REST + Socket.IO so WebSockets work with zero CORS friction.
const shouldServeClient =
  (process.env.NODE_ENV === 'production' ||
    process.env.SERVE_CLIENT_DIST === 'true') &&
  fs.existsSync(CLIENT_INDEX_HTML);

if (shouldServeClient) {
  app.use(express.static(CLIENT_DIST_DIR));
  app.get('*', (_req, res) => {
    res.sendFile(CLIENT_INDEX_HTML);
  });
} else {
  // Catch-all 404 handler in standalone API/dev mode
  app.use((req, res) => {
    res.status(404).json({
      error: `Route not found: ${req.method} ${req.originalUrl}`,
    });
  });
}

// Central Express error handler (must have 4 parameters so Express recognizes it)
app.use((err, _req, res, _next) => {
  if (err?.type === 'entity.too.large') {
    return res.status(413).json({
      error: 'Uploaded file is too large. Please keep images/PDFs under 10 MB.',
    });
  }
  console.error('[Server Error]', err);
  res.status(err.status || 500).json({
    error: err.message || 'Internal server error',
    code: err.code || undefined,
    retryAfterSeconds: err.retryAfterSeconds ?? undefined,
    quota: err.quota || undefined,
  });
});

export default app;
