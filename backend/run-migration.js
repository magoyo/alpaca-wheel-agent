// run-migration.js
// Run this ONCE from the backend/ directory:
//   node run-migration.js
//
// Adds all new columns to the existing database without losing any data.

import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import path from 'path';
import fs from 'fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

// Load .env
const dotenv = require('dotenv');
for (const p of [
  path.resolve(__dirname, '../.env'),
  path.resolve(__dirname, '.env'),
]) {
  if (fs.existsSync(p)) { dotenv.config({ path: p }); break; }
}

const Database = require('better-sqlite3');
const dbPath = process.env.DB_PATH || './data/wheel_agent.db';
const absPath = path.resolve(process.cwd(), dbPath);

console.log(`Opening database at: ${absPath}`);
const db = new Database(absPath);
db.pragma('journal_mode = WAL');

const columns = [
  // securities_watchlist
  { table: 'securities_watchlist', column: 'tier',             def: `TEXT DEFAULT 'agent'` },
  { table: 'securities_watchlist', column: 'added_by',         def: `TEXT DEFAULT 'agent'` },
  { table: 'securities_watchlist', column: 'iv_rank',          def: `REAL` },
  { table: 'securities_watchlist', column: 'avg_volume',       def: `REAL` },
  { table: 'securities_watchlist', column: 'market_cap',       def: `REAL` },
  { table: 'securities_watchlist', column: 'screening_score',  def: `REAL` },
  { table: 'securities_watchlist', column: 'last_screened',    def: `TEXT` },
  { table: 'securities_watchlist', column: 'times_reviewed',   def: `INTEGER DEFAULT 0` },
  { table: 'securities_watchlist', column: 'paused_until',     def: `TEXT` },
  { table: 'securities_watchlist', column: 'pause_reason',     def: `TEXT` },
  // agent_decisions
  { table: 'agent_decisions',      column: 'screening_summary', def: `TEXT` },
  { table: 'agent_decisions',      column: 'watchlist_adds',    def: `INTEGER DEFAULT 0` },
  { table: 'agent_decisions',      column: 'watchlist_removes', def: `INTEGER DEFAULT 0` },
];

let added = 0, skipped = 0;
for (const { table, column, def } of columns) {
  try {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${def}`);
    console.log(`  ✓ Added ${table}.${column}`);
    added++;
  } catch (err) {
    if (err.message.includes('duplicate column')) {
      console.log(`  · Skipped ${table}.${column} (already exists)`);
      skipped++;
    } else {
      console.error(`  ✗ Failed ${table}.${column}: ${err.message}`);
    }
  }
}

// Create no_trade_list table
db.exec(`
  CREATE TABLE IF NOT EXISTS no_trade_list (
    id           INTEGER PRIMARY KEY,
    symbol       TEXT NOT NULL UNIQUE,
    reason       TEXT NOT NULL,
    added_by     TEXT DEFAULT 'human',
    added_at     TEXT DEFAULT (datetime('now')),
    is_permanent BOOLEAN DEFAULT 1,
    expires_at   TEXT,
    notes        TEXT
  )
`);
console.log('  ✓ no_trade_list table ready');

// Create indexes
db.exec(`
  CREATE INDEX IF NOT EXISTS idx_no_trade_symbol   ON no_trade_list(symbol);
  CREATE INDEX IF NOT EXISTS idx_watchlist_tier    ON securities_watchlist(tier);
  CREATE INDEX IF NOT EXISTS idx_watchlist_status  ON securities_watchlist(status);
  CREATE INDEX IF NOT EXISTS idx_watchlist_score   ON securities_watchlist(screening_score);
`);
console.log('  ✓ Indexes ready');

db.close();
console.log(`\nDone — ${added} columns added, ${skipped} already existed.`);
console.log('Restart your dev server.');
