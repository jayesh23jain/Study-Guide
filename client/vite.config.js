import path from 'path';
import { fileURLToPath } from 'url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      // Allows y-monaco to bind directly to the Monaco instance loaded by @monaco-editor/react
      'monaco-editor/esm/vs/editor/editor.api.js': path.resolve(
        __dirname,
        'src/utils/monacoApiShim.js'
      ),
    },
  },
  // ES module workers allow lazy code-splitting of @babel/standalone inside dryRun.worker.js
  worker: {
    format: 'es',
  },
  server: {
    port: 5173,
    // Proxy /api and /socket.io requests to our Express + Socket.IO server during development.
    proxy: {
      '/api': {
        target: 'http://localhost:5000',
        changeOrigin: true,
      },
      '/socket.io': {
        target: 'http://localhost:5000',
        changeOrigin: true,
        ws: true,
      },
    },
  },
});
