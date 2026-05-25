// backend/src/index.js
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import path from 'path';
import fs from 'fs';

const __filename = fileURLToPath(import.meta.url);
const __dirname  = path.dirname(__filename);
const require    = createRequire(import.meta.url);

// ── Load .env before any local imports that read process.env ──
const dotenv = require('dotenv');
const envCandidates = [
  path.resolve(__dirname, '../../.env'),   // project root
  path.resolve(__dirname, '../.env'),       // backend/
  path.resolve(process.cwd(), '.env'),      // cwd fallback
];
let envLoaded = false;
for (const p of envCandidates) {
  if (fs.existsSync(p)) {
    dotenv.config({ path: p });
    console.log(`[env] Loaded .env from ${p}`);
    envLoaded = true;
    break;
  }
}
if (!envLoaded) {
  console.warn('[env] No .env file found — make sure KEYSTORE_MASTER_KEY and ANTHROPIC_API_KEY are set');
}

import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import logger from './utils/logger.js';
import getDb from './db/schema.js';
import keystoreRoutes from './routes/keystoreRoutes.js';
import agentRoutes from './routes/agentRoutes.js';
import { startScheduler } from './scheduler/scheduler.js';
import watchlistRoutes from './routes/watchlistRoutes.js';

fs.mkdirSync(path.resolve(__dirname, '../logs'), { recursive: true });

const app = express();
const PORT = process.env.PORT || 3001;

app.use(helmet());
app.use(cors({
  origin: process.env.NODE_ENV === 'production'
    ? ['http://localhost:5173', 'http://localhost:4173']
    : '*',
  credentials: true,
}));

app.use('/api', rateLimit({
  windowMs: 15 * 60 * 1000, max: 200,
  standardHeaders: true, legacyHeaders: false,
  message: { error: 'Too many requests' },
}));

app.use('/api/keystore', rateLimit({
  windowMs: 15 * 60 * 1000, max: 20,
  message: { error: 'Too many keystore requests' },
}));

app.use(express.json({ limit: '10kb' }));

try {
  getDb();
  logger.info('Database ready');
} catch (err) {
  logger.error(`Database initialization failed: ${err.message}`);
  process.exit(1);
}

// Order matters: specific routes first, broad catch-all last
app.use('/api/keystore',  keystoreRoutes);
app.use('/api/watchlist', watchlistRoutes);   // must be before /api broad mount
app.use('/api/agent',     agentRoutes);
app.use('/api',           agentRoutes);       // catch-all for /account, /positions, /tax, etc.

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', environment: process.env.NODE_ENV || 'development', timestamp: new Date().toISOString() });
});

app.use((err, req, res, next) => {
  logger.error(`Unhandled error: ${err.message}`);
  res.status(500).json({ error: 'Internal server error' });
});

app.listen(PORT, () => {
  logger.info(`Wheel Agent backend running on port ${PORT}`);
  logger.info(`Environment: ${process.env.NODE_ENV || 'development'}`);
  startScheduler();
});

export default app;