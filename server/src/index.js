// Load variables from server/.env into process.env before importing app/db config
import 'dotenv/config';
import http from 'http';
import app from './app.js';
import { connectDB } from './config/db.js';
import { attachStudySocket } from './realtime/studySocket.js';
import { ensureMissingSamplesSeeded } from './utils/seedSamples.js';

const PORT = Number(process.env.PORT) || 5000;

async function startServer() {
  // Attempt MongoDB connection on boot; Express still starts so /api/health
  // can report live server + database status clearly during setup.
  const connected = await connectDB(process.env.MONGO_URI);
  if (connected) {
    // Insert ONLY missing sample problems (source: "sample") — never touches user data
    await ensureMissingSamplesSeeded().catch((err) => {
      console.error('[Seed] Startup missing-sample check failed:', err.message);
    });
  }

  // Use explicit http.Server so Express and Socket.IO share the same port
  const httpServer = http.createServer(app);
  attachStudySocket(httpServer);

  httpServer.listen(PORT, () => {
    console.log(`[Server] Listening on http://localhost:${PORT} (REST + Socket.IO)`);
  });
}

startServer();
