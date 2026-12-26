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

// Keeping Express app setup separate from app.listen() (in index.js)
// makes routes easy to test without starting a real network port.
const app = express();

// Allow requests from our React dev server (or configured origin)
app.use(
  cors({
    origin: process.env.CLIENT_ORIGIN || 'http://localhost:5173',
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

// Catch-all 404 handler for unknown API routes
app.use((req, res) => {
  res.status(404).json({
    error: `Route not found: ${req.method} ${req.originalUrl}`,
  });
});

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
  });
});

export default app;
