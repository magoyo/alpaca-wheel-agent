// backend/src/routes/watchlistRoutes.js
import { Router } from 'express';
import getDb from '../db/schema.js';
import logger from '../utils/logger.js';

const router = Router();

// ── WATCHLIST ─────────────────────────────────────────────────────

// GET /api/watchlist
router.get('/', (req, res) => {
  try {
    const db = getDb();
    const { status = 'active', tier } = req.query;

    let query = 'SELECT * FROM securities_watchlist';
    const params = [];
    const conditions = [];

    if (status !== 'all') {
      conditions.push('status = ?');
      params.push(status);
    }
    if (tier) {
      conditions.push('tier = ?');
      params.push(tier);
    }
    if (conditions.length) query += ' WHERE ' + conditions.join(' AND ');

    // COALESCE handles NULL values in new columns added by migration
    query += ` ORDER BY
      CASE COALESCE(tier, 'agent') WHEN 'priority' THEN 0 WHEN 'human' THEN 1 ELSE 2 END,
      COALESCE(screening_score, 0) DESC,
      added_at DESC`;

    const watchlist = db.prepare(query).all(...params);

    const counts = db.prepare(
      `SELECT status, COUNT(*) as cnt FROM securities_watchlist GROUP BY status`
    ).all();

    res.json({ watchlist, counts });
  } catch (err) {
    logger.error(`Watchlist GET error: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/watchlist — add single security
router.post('/', (req, res) => {
  try {
    const db = getDb();
    const { symbol, name, assetClass, sector, agentRationale, isDividendPayer, dividendYield, tier = 'human' } = req.body;
    if (!symbol) return res.status(400).json({ error: 'symbol required' });

    const sym = symbol.toUpperCase().trim();

    // Check no-trade list
    const noTrade = db.prepare('SELECT * FROM no_trade_list WHERE symbol = ?').get(sym);
    if (noTrade) {
      return res.status(400).json({
        error: `${sym} is on the no-trade list: ${noTrade.reason}`,
        noTradeEntry: noTrade,
      });
    }

    db.prepare(`
      INSERT INTO securities_watchlist (symbol, name, asset_class, sector, agent_rationale, is_dividend_payer, dividend_yield, status, tier, added_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, 'human')
      ON CONFLICT(symbol) DO UPDATE SET
        name = COALESCE(excluded.name, name),
        agent_rationale = excluded.agent_rationale,
        status = 'active',
        tier = excluded.tier,
        last_reviewed = date('now')
    `).run(sym, name || sym, assetClass || 'stock', sector || null, agentRationale || 'Manually added by user', isDividendPayer ? 1 : 0, dividendYield || null, tier);

    logger.info(`Watchlist: human added ${sym} (tier: ${tier})`);
    res.json({ success: true, symbol: sym });
  } catch (err) {
    logger.error(`Watchlist POST error: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/watchlist/bulk — add multiple tickers at once
router.post('/bulk', (req, res) => {
  try {
    const db = getDb();
    const { symbols, tier = 'human', rationale = 'Bulk added by user' } = req.body;

    if (!symbols || !Array.isArray(symbols)) {
      return res.status(400).json({ error: 'symbols must be an array' });
    }

    const noTradeList = new Set(
      db.prepare('SELECT symbol FROM no_trade_list').all().map(r => r.symbol)
    );

    const results = { added: [], skipped: [], blocked: [] };

    const insert = db.prepare(`
      INSERT INTO securities_watchlist (symbol, name, asset_class, agent_rationale, status, tier, added_by)
      VALUES (?, ?, 'stock', ?, 'active', ?, 'human')
      ON CONFLICT(symbol) DO UPDATE SET
        status = 'active',
        tier = CASE WHEN excluded.tier = 'priority' THEN 'priority' ELSE tier END,
        last_reviewed = date('now')
    `);

    for (const raw of symbols) {
      const sym = raw.toUpperCase().trim();
      if (!sym) continue;

      if (noTradeList.has(sym)) {
        results.blocked.push(sym);
        continue;
      }

      try {
        insert.run(sym, sym, rationale, tier);
        results.added.push(sym);
      } catch (err) {
        results.skipped.push({ symbol: sym, error: err.message });
      }
    }

    logger.info(`Watchlist bulk add: ${results.added.length} added, ${results.blocked.length} blocked`);
    res.json(results);
  } catch (err) {
    logger.error(`Watchlist bulk POST error: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// PATCH /api/watchlist/:symbol — update status, tier, or pause
router.patch('/:symbol', (req, res) => {
  try {
    const db = getDb();
    const sym = req.params.symbol.toUpperCase();
    const { status, tier, pauseDays, pauseReason, agentRationale } = req.body;

    if (status === 'paused' && pauseDays) {
      db.prepare(`
        UPDATE securities_watchlist
        SET status = 'paused',
            paused_until = date('now', '+' || ? || ' days'),
            pause_reason = ?,
            last_reviewed = date('now')
        WHERE symbol = ?
      `).run(pauseDays, pauseReason || 'Manually paused', sym);
    } else {
      const updates = [];
      const params = [];
      if (status)         { updates.push('status = ?');         params.push(status); }
      if (tier)           { updates.push('tier = ?');           params.push(tier); }
      if (agentRationale) { updates.push('agent_rationale = ?'); params.push(agentRationale); }
      updates.push("last_reviewed = date('now')");
      params.push(sym);
      db.prepare(`UPDATE securities_watchlist SET ${updates.join(', ')} WHERE symbol = ?`).run(...params);
    }

    res.json({ success: true, symbol: sym });
  } catch (err) {
    logger.error(`Watchlist PATCH error: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/watchlist/:symbol
router.delete('/:symbol', (req, res) => {
  try {
    const db = getDb();
    const sym = req.params.symbol.toUpperCase();
    db.prepare(`UPDATE securities_watchlist SET status = 'removed', last_reviewed = date('now') WHERE symbol = ?`).run(sym);
    res.json({ success: true, symbol: sym });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── NO-TRADE LIST ─────────────────────────────────────────────────

// GET /api/watchlist/no-trade
router.get('/no-trade', (req, res) => {
  try {
    const db = getDb();
    // Ensure table exists (in case migration hasn't run yet)
    db.exec(`
      CREATE TABLE IF NOT EXISTS no_trade_list (
        id          INTEGER PRIMARY KEY,
        symbol      TEXT NOT NULL UNIQUE,
        reason      TEXT NOT NULL,
        added_by    TEXT DEFAULT 'human',
        added_at    TEXT DEFAULT (datetime('now')),
        is_permanent BOOLEAN DEFAULT 1,
        expires_at  TEXT,
        notes       TEXT
      )
    `);
    const list = db.prepare('SELECT * FROM no_trade_list ORDER BY added_at DESC').all();
    res.json(list);
  } catch (err) {
    logger.error(`No-trade GET error: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/watchlist/no-trade
router.post('/no-trade', (req, res) => {
  try {
    const db = getDb();
    const { symbol, reason, isPermanent = true, expiresAt } = req.body;
    if (!symbol || !reason) return res.status(400).json({ error: 'symbol and reason required' });

    const sym = symbol.toUpperCase().trim();

    db.prepare(`
      INSERT INTO no_trade_list (symbol, reason, added_by, is_permanent, expires_at)
      VALUES (?, ?, 'human', ?, ?)
      ON CONFLICT(symbol) DO UPDATE SET
        reason = excluded.reason,
        is_permanent = excluded.is_permanent,
        expires_at = excluded.expires_at
    `).run(sym, reason, isPermanent ? 1 : 0, expiresAt || null);

    // Also remove from watchlist if present
    db.prepare(`UPDATE securities_watchlist SET status = 'removed' WHERE symbol = ?`).run(sym);

    logger.info(`No-trade list: added ${sym} — ${reason}`);
    res.json({ success: true, symbol: sym });
  } catch (err) {
    logger.error(`No-trade POST error: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/watchlist/no-trade/:symbol
router.delete('/no-trade/:symbol', (req, res) => {
  try {
    const db = getDb();
    const sym = req.params.symbol.toUpperCase();
    db.prepare('DELETE FROM no_trade_list WHERE symbol = ?').run(sym);
    logger.info(`No-trade list: removed ${sym}`);
    res.json({ success: true, symbol: sym });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;