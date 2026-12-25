// Load variables from server/.env into process.env before importing app/db config
import 'dotenv/config';
import app from './app.js';
import { connectDB } from './config/db.js';

const PORT = Number(process.env.PORT) || 5000;

async function startServer() {
  // Attempt MongoDB connection on boot; Express still starts so /api/health
  // can report live server + database status clearly during setup.
  await connectDB(process.env.MONGO_URI);

  app.listen(PORT, () => {
    console.log(`[Server] Listening on http://localhost:${PORT}`);
  });
}

startServer();
