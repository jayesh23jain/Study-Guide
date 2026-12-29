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
import progressRoutes from './routes/progressRoutes.js';
import { securityHeaders } from './middleware/securityHeaders.js';
import { createCorsOriginChecker } from './utils/corsConfig.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CLIENT_DIST_DIR = path.resolve(__dirname, '../../client/dist');
const CLIENT_INDEX_HTML = path.join(CLIENT_DIST_DIR, 'index.html');

// Keeping Express app setup separate from app.listen() (in index.js)
// makes routes easy to test without starting a real network port.
const app = express();

// Do not leak framework header
app.disable('x-powered-by');

// Trust the first reverse proxy (Render, etc.) so rate limits see real client IPs
app.set('trust proxy', 1);

// Apply security headers (including strict CSP without unsafe-eval on main app,
// and isolated policy on /sandbox.html)
app.use(securityHeaders);

// Restrict CORS strictly to configured origin(s) or local dev Vite origin
app.use(
  cors({
    origin: createCorsOriginChecker(),
  })
);

// Route-specific JSON size limits so image/PDF extraction (up to 10MB base64)
// and generated test bundles still work while every other route stays capped at 256kb.
app.use('/api/ai/extract-problem', express.json({ limit: '15mb' }));
app.use('/api/problems/:slug/generated-tests', express.json({ limit: '1mb' }));
app.use(express.json({ limit: '256kb' }));

// Mount API routes
app.use('/api/health', healthRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/problems', problemRoutes);
app.use('/api/attempts', attemptRoutes);
app.use('/api/hints', hintRoutes);
app.use('/api/explanations', explanationRoutes);
app.use('/api/rooms', roomRoutes);
app.use('/api/ai', aiRoutes);
app.use('/api/progress', progressRoutes);

// Always return JSON 404 for unknown /api/* routes (even when serving SPA static files)
app.use('/api', (req, res) => {
  res.status(404).json({
    error: `Route not found: ${req.method} ${req.originalUrl}`,
  });
});

// In production (single-service deploy), serve the built React app
// from the same origin as REST + Socket.IO so WebSockets work with zero CORS friction.
const shouldServeClient =
  (process.env.NODE_ENV === 'production' ||
    process.env.SERVE_CLIENT_DIST === 'true') &&
  fs.existsSync(CLIENT_INDEX_HTML);

if (shouldServeClient) {
  app.use(
    '/clang-assets',
    express.static(path.join(CLIENT_DIST_DIR, 'clang-assets'), {
      maxAge: '365d',
      immutable: true,
      setHeaders(res) {
        res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
      },
    })
  );
  app.use(
    '/teavm-assets',
    express.static(path.join(CLIENT_DIST_DIR, 'teavm-assets'), {
      maxAge: '365d',
      immutable: true,
      setHeaders(res) {
        res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
      },
    })
  );
  app.use(
    '/pyodide-assets',
    express.static(path.join(CLIENT_DIST_DIR, 'pyodide-assets'), {
      maxAge: '365d',
      immutable: true,
      setHeaders(res) {
        res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
      },
    })
  );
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
app.use((err, req, res, _next) => {
  if (err?.type === 'entity.too.large') {
    const isUploadRoute = String(req?.originalUrl || '').startsWith(
      '/api/ai/extract-problem'
    );
    return res.status(413).json({
      error: isUploadRoute
        ? 'Uploaded file is too large. Please keep images/PDFs under 10 MB.'
        : 'Request payload is too large.',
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
