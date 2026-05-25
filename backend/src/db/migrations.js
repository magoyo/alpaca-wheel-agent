// backend/src/db/migrations.js
// Run once on startup after schema.js to add new columns/tables
// to existing databases without breaking prior installations.
// Uses ALTER TABLE IF NOT EXISTS pattern (SQLite safe).

import logger from '../utils/logger.js';

export function runMigrations(db) {
  logger.info('Running DB migrations...');

  // ── Watchlist enhancements ────────────────────────────────────
  safeAddColumn(db, 'securities_watchlist', 'tier',
    `TEXT DEFAULT 'agent' CHECK(tier IN ('agent','human','priority'))`);
  safeAddColumn(db, 'securities_watchlist', 'added_by',
    `TEXT DEFAULT 'agent'`);
  safeAddColumn(db, 'securities_watchlist', 'iv_rank',
    `REAL`);
  safeAddColumn(db, 'securities_watchlist', 'avg_volume',
    `REAL`);
  safeAddColumn(db, 'securities_watchlist', 'market_cap',
    `REAL`);
  safeAddColumn(db, 'securities_watchlist', 'screening_score',
    `REAL`);
  safeAddColumn(db, 'securities_watchlist', 'last_screened',
    `TEXT`);
  safeAddColumn(db, 'securities_watchlist', 'times_reviewed',
    `INTEGER DEFAULT 0`);
  safeAddColumn(db, 'securities_watchlist', 'paused_until',
    `TEXT`);
  safeAddColumn(db, 'securities_watchlist', 'pause_reason',
    `TEXT`);

  // ── agent_decisions: screening summary column ─────────────────
  safeAddColumn(db, 'agent_decisions', 'screening_summary',
    `TEXT`);
  safeAddColumn(db, 'agent_decisions', 'watchlist_adds',
    `INTEGER DEFAULT 0`);
  safeAddColumn(db, 'agent_decisions', 'watchlist_removes',
    `INTEGER DEFAULT 0`);

  // ── No-trade list (new table) ─────────────────────────────────
  db.exec(`
    CREATE TABLE IF NOT EXISTS no_trade_list (
      id          INTEGER PRIMARY KEY,
      symbol      TEXT NOT NULL UNIQUE,
      reason      TEXT NOT NULL,
      added_by    TEXT DEFAULT 'human' CHECK(added_by IN ('human','agent')),
      added_at    TEXT DEFAULT (datetime('now')),
      is_permanent BOOLEAN DEFAULT 1,
      expires_at  TEXT,
      notes       TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_no_trade_symbol ON no_trade_list(symbol);
    CREATE INDEX IF NOT EXISTS idx_watchlist_tier ON securities_watchlist(tier);
    CREATE INDEX IF NOT EXISTS idx_watchlist_status ON securities_watchlist(status);
    CREATE INDEX IF NOT EXISTS idx_watchlist_score ON securities_watchlist(screening_score);
  `);

  logger.info('DB migrations complete');
}

function safeAddColumn(db, table, column, definition) {
  try {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    logger.info(`Migration: added column ${table}.${column}`);
  } catch (err) {
    // Column already exists — ignore
    if (!err.message.includes('duplicate column')) {
      logger.warn(`Migration note: ${table}.${column} — ${err.message}`);
    }
  }
}
