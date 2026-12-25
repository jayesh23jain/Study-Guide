import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // ES module workers allow lazy code-splitting of @babel/standalone inside dryRun.worker.js
  worker: {
    format: 'es',
  },
  server: {
    port: 5173,
    // Proxy /api requests to our Express server during development.
    // This lets React call fetch('/api/health') without hardcoding localhost:5000.
    proxy: {
      '/api': {
        target: 'http://localhost:5000',
        changeOrigin: true,
      },
    },
  },
});
