// backend/src/routes/agentRoutes.js
import { Router } from 'express';
import { runAgentCycle } from '../agent/orchestrator.js';
import { scheduledRun, getSchedulerStatus, startScheduler, stopScheduler } from '../scheduler/scheduler.js';
import { buildPortfolioSnapshot } from '../agent/portfolioSnapshot.js';
import { getAlpacaClient } from '../alpaca/client.js';
import keystore from '../keystore/keystore.js';
import taxEngine from '../tax/taxEngine.js';
import getDb from '../db/schema.js';
import logger from '../utils/logger.js';

const router = Router();

// ── Agent Control ─────────────────────────────────────────────

// POST /api/agent/run — manually trigger one agent cycle
router.post('/run', async (req, res) => {
  try {
    const environment = req.body.environment || 'paper';
    logger.info(`Manual agent run triggered for ${environment}`);
    const result = await runAgentCycle(environment);
    res.json(result);
  } catch (err) {
    logger.error(`Manual run error: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/agent/run/forced — trigger even outside market hours (for testing)
router.post('/run/forced', async (req, res) => {
  try {
    const environment = req.body.environment || 'paper';
    logger.info(`FORCED manual agent run triggered for ${environment}`);
    const result = await runAgentCycle(environment);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/agent/status — scheduler and last run info
router.get('/status', (req, res) => {
  try {
    res.json(getSchedulerStatus());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/agent/scheduler/start
router.post('/scheduler/start', (req, res) => {
  startScheduler();
  res.json({ success: true, message: 'Scheduler started' });
});

// POST /api/agent/scheduler/stop
router.post('/scheduler/stop', (req, res) => {
  stopScheduler();
  res.json({ success: true, message: 'Scheduler stopped' });
});

// GET /api/agent/decisions — paginated decision log
router.get('/decisions', (req, res) => {
  try {
    const db = getDb();
    const limit = parseInt(req.query.limit || 20);
    const offset = parseInt(req.query.offset || 0);

    const decisions = db.prepare(`
      SELECT * FROM agent_decisions
      ORDER BY decision_time DESC
      LIMIT ? OFFSET ?
    `).all(limit, offset);

    const total = db.prepare('SELECT COUNT(*) as cnt FROM agent_decisions').get().cnt;
    res.json({ decisions, total, limit, offset });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Account & Positions ───────────────────────────────────────

// GET /api/account
router.get('/account', async (req, res) => {
  try {
    const env = req.query.environment || 'paper';
    if (!keystore.hasCredentials(env)) {
      return res.status(404).json({ error: `No credentials for ${env} environment` });
    }
    const alpaca = getAlpacaClient(env);
    const account = await alpaca.getAccount();
    res.json(account);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/positions
router.get('/positions', async (req, res) => {
  try {
    const env = req.query.environment || 'paper';
    if (!keystore.hasCredentials(env)) return res.json([]);

    const alpaca = getAlpacaClient(env);
    const [positions, openOptions] = await Promise.all([
      alpaca.getPositions(),
      getOpenOptionsFromDB(),
    ]);

    res.json({ positions, openOptions });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/market/clock
router.get('/market/clock', async (req, res) => {
  try {
    const env = req.query.environment || 'paper';
    if (!keystore.hasCredentials(env)) {
      return res.json({ is_open: false, next_open: null });
    }
    const alpaca = getAlpacaClient(env);
    const clock = await alpaca.getClock();
    res.json(clock);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Tax ───────────────────────────────────────────────────────

// GET /api/tax/summary
router.get('/tax/summary', (req, res) => {
  try {
    const summary = taxEngine.getBothYearSummaries();
    res.json(summary);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/tax/lots
router.get('/tax/lots', (req, res) => {
  try {
    const { symbol } = req.query;
    const lots = taxEngine.getOpenLots(symbol);
    res.json(lots);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/tax/trades — full trade history
router.get('/tax/trades', (req, res) => {
  try {
    const db = getDb();
    const limit = parseInt(req.query.limit || 50);
    const offset = parseInt(req.query.offset || 0);
    const year = req.query.year;

    let query = 'SELECT * FROM trades';
    const params = [];
    if (year) {
      query += ` WHERE strftime('%Y', trade_date) = ?`;
      params.push(String(year));
    }
    query += ' ORDER BY trade_date DESC, trade_time DESC LIMIT ? OFFSET ?';
    params.push(limit, offset);

    const trades = db.prepare(query).all(...params);
    const total = db.prepare(`SELECT COUNT(*) as cnt FROM trades${year ? ` WHERE strftime('%Y', trade_date) = '${year}'` : ''}`).get().cnt;

    res.json({ trades, total, limit, offset });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Watchlist ─────────────────────────────────────────────────

// Watchlist routes moved to watchlistRoutes.js

// ── Wheel Cycles ──────────────────────────────────────────────

// GET /api/cycles
router.get('/cycles', (req, res) => {
  try {
    const db = getDb();
    const status = req.query.status || 'active';
    const cycles = db.prepare(`SELECT * FROM wheel_cycles WHERE status = ? ORDER BY cycle_start DESC LIMIT 50`).all(status);
    res.json(cycles);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── PDT Status ────────────────────────────────────────────────
router.get('/pdt', (req, res) => {
  try {
    const db = getDb();
    const row = db.prepare(`
      SELECT COUNT(*) as cnt FROM day_trade_tracker
      WHERE is_day_trade = 1
        AND trade_date >= date('now', '-7 days')
        AND strftime('%w', trade_date) NOT IN ('0', '6')
    `).get();
    const used = row.cnt;
    res.json({ dayTradesUsed: used, dayTradesRemaining: Math.max(0, 3 - used), atRisk: used >= 3 });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Helpers ───────────────────────────────────────────────────
function getOpenOptionsFromDB() {
  const db = getDb();
  return db.prepare(`SELECT * FROM option_management WHERE status = 'open' ORDER BY expiration ASC`).all();
}

export default router;
