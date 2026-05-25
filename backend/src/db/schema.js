// backend/src/db/schema.js
// Single source of truth for all DB tables.
// Uses better-sqlite3 (synchronous, perfect for Node single-thread use).

import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import logger from '../utils/logger.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

let _db = null;

export function getDb() {
  if (_db) return _db;

  const dbPath = process.env.DB_PATH || './data/wheel_agent.db';
  const absPath = path.resolve(process.cwd(), dbPath);

  // Ensure directory exists
  fs.mkdirSync(path.dirname(absPath), { recursive: true });

  _db = new Database(absPath);
  _db.pragma('journal_mode = WAL');
  _db.pragma('foreign_keys = ON');

  initSchema(_db);
  logger.info(`Database initialized at ${absPath}`);
  return _db;
}

function initSchema(db) {
  db.exec(`
    -- ============================================================
    -- KEYSTORE: encrypted Alpaca API credentials
    -- Keys are AES-256 encrypted with KEYSTORE_MASTER_KEY.
    -- The plaintext never touches disk or logs.
    -- ============================================================
    CREATE TABLE IF NOT EXISTS keystore (
      id          INTEGER PRIMARY KEY,
      environment TEXT NOT NULL CHECK(environment IN ('paper', 'live')),
      label       TEXT NOT NULL,
      key_name    TEXT NOT NULL,       -- e.g. 'APCA_API_KEY_ID'
      key_value   TEXT NOT NULL,       -- AES-256 encrypted ciphertext
      created_at  TEXT DEFAULT (datetime('now')),
      updated_at  TEXT DEFAULT (datetime('now')),
      UNIQUE(environment, key_name)
    );

    -- ============================================================
    -- POSITIONS: current holdings (shares + options)
    -- ============================================================
    CREATE TABLE IF NOT EXISTS positions (
      id              INTEGER PRIMARY KEY,
      symbol          TEXT NOT NULL,
      asset_type      TEXT NOT NULL CHECK(asset_type IN ('stock', 'option')),
      quantity        REAL NOT NULL,
      avg_cost        REAL NOT NULL,       -- per share / per contract (x100)
      current_price   REAL,
      market_value    REAL,
      unrealized_pnl  REAL,
      -- Option-specific fields
      option_type     TEXT CHECK(option_type IN ('call', 'put', NULL)),
      strike          REAL,
      expiration      TEXT,               -- ISO date YYYY-MM-DD
      dte             INTEGER,            -- days to expiration (updated daily)
      delta           REAL,
      original_credit REAL,               -- premium received when opened
      wheel_stage     TEXT CHECK(wheel_stage IN ('csp', 'cc', 'buy_write', 'pmcc_leap', 'pmcc_short', NULL)),
      parent_symbol   TEXT,               -- underlying for options
      -- Tracking
      opened_at       TEXT DEFAULT (datetime('now')),
      updated_at      TEXT DEFAULT (datetime('now')),
      alpaca_order_id TEXT,
      notes           TEXT                -- agent's plain-english rationale
    );

    -- ============================================================
    -- TRADES: immutable log of every executed trade
    -- ============================================================
    CREATE TABLE IF NOT EXISTS trades (
      id              INTEGER PRIMARY KEY,
      trade_date      TEXT NOT NULL DEFAULT (date('now')),
      trade_time      TEXT NOT NULL DEFAULT (datetime('now')),
      symbol          TEXT NOT NULL,
      asset_type      TEXT NOT NULL CHECK(asset_type IN ('stock', 'option')),
      action          TEXT NOT NULL CHECK(action IN ('buy', 'sell', 'buy_to_open', 'sell_to_open', 'buy_to_close', 'sell_to_close', 'assigned', 'exercised', 'expired')),
      quantity        REAL NOT NULL,
      price           REAL NOT NULL,
      total_value     REAL NOT NULL,       -- quantity * price * multiplier
      commission      REAL DEFAULT 0,
      -- Option fields
      option_type     TEXT,
      strike          REAL,
      expiration      TEXT,
      wheel_stage     TEXT,
      -- P&L (populated on closing trades)
      realized_pnl    REAL,
      days_held       INTEGER,
      gain_type       TEXT CHECK(gain_type IN ('short_term', 'long_term', 'wash_sale', NULL)),
      -- Agent decision context
      strategy_rationale    TEXT,         -- why this trade
      sizing_rationale      TEXT,         -- why this size
      tax_rationale         TEXT,         -- tax impact considered
      -- Lots for FIFO tracking
      opening_trade_id  INTEGER REFERENCES trades(id),
      alpaca_order_id   TEXT,
      alpaca_fill_id    TEXT
    );

    -- ============================================================
    -- TAX_LOTS: FIFO lot tracking for accurate gain classification
    -- ============================================================
    CREATE TABLE IF NOT EXISTS tax_lots (
      id              INTEGER PRIMARY KEY,
      symbol          TEXT NOT NULL,
      asset_type      TEXT NOT NULL,
      quantity        REAL NOT NULL,
      remaining_qty   REAL NOT NULL,      -- decremented as lots are closed
      cost_basis      REAL NOT NULL,      -- per share
      acquired_date   TEXT NOT NULL,
      closed_date     TEXT,
      close_price     REAL,
      realized_pnl    REAL,
      gain_type       TEXT CHECK(gain_type IN ('short_term', 'long_term', 'wash_sale', NULL)),
      opening_trade_id  INTEGER REFERENCES trades(id),
      closing_trade_id  INTEGER REFERENCES trades(id)
    );

    -- ============================================================
    -- TAX_SUMMARY: running YTD and prior-year tallies
    -- ============================================================
    CREATE TABLE IF NOT EXISTS tax_summary (
      id                      INTEGER PRIMARY KEY,
      tax_year                INTEGER NOT NULL UNIQUE,
      short_term_gains        REAL DEFAULT 0,
      short_term_losses       REAL DEFAULT 0,
      long_term_gains         REAL DEFAULT 0,
      long_term_losses        REAL DEFAULT 0,
      total_premium_income    REAL DEFAULT 0,   -- options premium (always short-term)
      total_dividends         REAL DEFAULT 0,
      qualified_dividends     REAL DEFAULT 0,
      wash_sale_disallowed    REAL DEFAULT 0,
      updated_at              TEXT DEFAULT (datetime('now'))
    );

    -- ============================================================
    -- AGENT_DECISIONS: log of every AI decision cycle
    -- ============================================================
    CREATE TABLE IF NOT EXISTS agent_decisions (
      id              INTEGER PRIMARY KEY,
      decision_date   TEXT NOT NULL DEFAULT (date('now')),
      decision_time   TEXT NOT NULL DEFAULT (datetime('now')),
      portfolio_value REAL,
      cash_available  REAL,
      market_summary  TEXT,               -- brief market context used
      decisions_json  TEXT NOT NULL,      -- full JSON array of decisions
      trades_executed INTEGER DEFAULT 0,
      trades_skipped  INTEGER DEFAULT 0,
      error           TEXT,
      duration_ms     INTEGER
    );

    -- ============================================================
    -- OPTION_MANAGEMENT: tracks open option positions for 
    -- 50% profit/loss and 21-DTE rule monitoring
    -- ============================================================
    CREATE TABLE IF NOT EXISTS option_management (
      id                  INTEGER PRIMARY KEY,
      position_id         INTEGER REFERENCES positions(id),
      symbol              TEXT NOT NULL,
      option_type         TEXT NOT NULL,
      strike              REAL NOT NULL,
      expiration          TEXT NOT NULL,
      original_credit     REAL NOT NULL,    -- premium received at open
      target_close_price  REAL NOT NULL,    -- 50% of original_credit
      stop_price          REAL NOT NULL,    -- 200% of original_credit
      opened_at           TEXT NOT NULL,
      opening_trade_id    INTEGER REFERENCES trades(id),
      dte_at_open         INTEGER,
      status              TEXT DEFAULT 'open' CHECK(status IN ('open', 'closed_profit', 'closed_loss', 'closed_dte', 'assigned', 'expired')),
      closed_at           TEXT,
      close_reason        TEXT,
      wheel_stage         TEXT,
      underlying_symbol   TEXT NOT NULL,
      ex_div_date         TEXT,             -- next ex-dividend date if applicable
      dividend_amount     REAL
    );

    -- ============================================================
    -- WHEEL_CYCLES: tracks complete wheel cycles per security
    -- ============================================================
    CREATE TABLE IF NOT EXISTS wheel_cycles (
      id                INTEGER PRIMARY KEY,
      symbol            TEXT NOT NULL,
      cycle_start       TEXT NOT NULL,
      cycle_end         TEXT,
      status            TEXT DEFAULT 'active' CHECK(status IN ('active', 'completed', 'abandoned')),
      -- CSP leg
      csp_strike        REAL,
      csp_premium       REAL,
      csp_opened        TEXT,
      csp_closed        TEXT,
      csp_outcome       TEXT CHECK(csp_outcome IN ('expired', 'closed_50pct', 'closed_loss', 'assigned', NULL)),
      -- Stock leg (if assigned)
      shares_acquired   REAL,
      share_cost_basis  REAL,
      -- CC leg
      cc_strike         REAL,
      cc_premium        REAL,
      cc_opened         TEXT,
      cc_closed         TEXT,
      cc_outcome        TEXT CHECK(cc_outcome IN ('expired', 'closed_50pct', 'closed_loss', 'assigned', NULL)),
      -- Totals
      total_premium     REAL DEFAULT 0,
      total_pnl         REAL,
      notes             TEXT
    );

    -- ============================================================
    -- SECURITIES_WATCHLIST: securities the agent considers
    -- ============================================================
    CREATE TABLE IF NOT EXISTS securities_watchlist (
      id              INTEGER PRIMARY KEY,
      symbol          TEXT NOT NULL UNIQUE,
      name            TEXT,
      asset_class     TEXT CHECK(asset_class IN ('stock', 'etf')),
      sector          TEXT,
      is_dividend_payer BOOLEAN DEFAULT 0,
      dividend_yield  REAL,
      ex_div_date     TEXT,
      pay_date        TEXT,
      agent_rationale TEXT,               -- why agent selected this
      added_at        TEXT DEFAULT (datetime('now')),
      last_reviewed   TEXT,
      status          TEXT DEFAULT 'active' CHECK(status IN ('active', 'paused', 'removed'))
    );

    -- ============================================================
    -- DAY_TRADE_TRACKER: PDT rule compliance
    -- ============================================================
    CREATE TABLE IF NOT EXISTS day_trade_tracker (
      id          INTEGER PRIMARY KEY,
      trade_date  TEXT NOT NULL,
      symbol      TEXT NOT NULL,
      open_id     INTEGER REFERENCES trades(id),
      close_id    INTEGER REFERENCES trades(id),
      is_day_trade BOOLEAN DEFAULT 0
    );

    -- Indexes for performance
    CREATE INDEX IF NOT EXISTS idx_trades_date ON trades(trade_date);
    CREATE INDEX IF NOT EXISTS idx_trades_symbol ON trades(symbol);
    CREATE INDEX IF NOT EXISTS idx_tax_lots_symbol ON tax_lots(symbol);
    CREATE INDEX IF NOT EXISTS idx_positions_symbol ON positions(symbol);
    CREATE INDEX IF NOT EXISTS idx_option_mgmt_status ON option_management(status);
    CREATE INDEX IF NOT EXISTS idx_option_mgmt_expiration ON option_management(expiration);
  `);

  // Initialize current and prior year tax summary rows if not present
  const currentYear = new Date().getFullYear();
  const insertYear = db.prepare(`
    INSERT OR IGNORE INTO tax_summary (tax_year) VALUES (?)
  `);
  insertYear.run(currentYear);
  insertYear.run(currentYear - 1);
}

export default getDb;
