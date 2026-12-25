import express from 'express';
import cors from 'cors';
import healthRoutes from './routes/healthRoutes.js';
import problemRoutes from './routes/problemRoutes.js';

// Keeping Express app setup separate from app.listen() (in index.js)
// makes routes easy to test without starting a real network port.
const app = express();

// Allow requests from our React dev server (or configured origin)
app.use(
  cors({
    origin: process.env.CLIENT_ORIGIN || 'http://localhost:5173',
  })
);

// Parse incoming JSON request bodies (used heavily in Phase 1+)
app.use(express.json());

// Mount API routes
app.use('/api/health', healthRoutes);
app.use('/api/problems', problemRoutes);

// Catch-all 404 handler for unknown API routes
app.use((req, res) => {
  res.status(404).json({
    error: `Route not found: ${req.method} ${req.originalUrl}`,
  });
});

// Central Express error handler (must have 4 parameters so Express recognizes it)
app.use((err, _req, res, _next) => {
  console.error('[Server Error]', err);
  res.status(err.status || 500).json({
    error: err.message || 'Internal server error',
  });
});

export default app;
