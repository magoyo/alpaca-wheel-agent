// backend/src/agent/universeScreener.js
// Builds a broad, pre-filtered universe of optionable securities
// for Claude to evaluate each cycle. This runs BEFORE the Claude call
// so Claude gets concrete candidates with real data, not just names.
//
// Screening pipeline:
//   1. Start from a curated master list (~120 high-quality names)
//   2. Filter out no-trade list
//   3. Filter out already-on-watchlist (unless due for re-evaluation)
//   4. Pull snapshots in batches
//   5. Score each on: IV proxy, volume, price range, spread quality
//   6. Return top N candidates with data for Claude to reason about

import { getAlpacaClient } from '../alpaca/client.js';
import getDb from '../db/schema.js';
import logger from '../utils/logger.js';

// ── Master universe: liquid, optionable, wheel-appropriate ────────
// Curated for: options liquidity, share price ($20-$800 range for CSP sizing),
// strong fundamentals, available on Alpaca paper
const MASTER_UNIVERSE = {
  etfs: [
    'SPY','QQQ','IWM','DIA','GLD','SLV','TLT','HYG','XLF','XLV',
    'XLE','XLK','XLI','XLU','XLP','XLRE','XLB','XLC','XLY','VNQ',
    'EEM','EFA','ARKK','SMH','IBB','XBI','KRE','IAT','SOXX','HACK',
    'GDXJ','GDX','USO','UNG','JETS','MSOS','VIG','SCHD','SPHD','DVY',
  ],
  megacap: [
    'AAPL','MSFT','GOOGL','AMZN','NVDA','META','TSLA','BRK.B',
    'JPM','V','MA','UNH','JNJ','PG','HD','BAC','XOM','CVX',
    'ABBV','MRK','LLY','PFE','KO','PEP','WMT','COST','MCD',
  ],
  largecap: [
    'AMD','INTC','QCOM','TXN','MU','AMAT','KLAC','LRCX','MRVL',
    'CRM','ORCL','SAP','NOW','ADBE','INTU','PANW','CRWD','ZS',
    'CSCO','AVGO','HPE','IBM','EMR','HON','CAT','DE','GE','MMM',
    'BA','LMT','RTX','GD','NOC','UPS','FDX','DAL','UAL','LUV',
    'JPM','GS','MS','WFC','C','AXP','BLK','SCHW','CME','ICE',
    'CVS','WBA','MCK','ABC','CAH','HUM','CI','ELV','CNC',
    'NEE','SO','DUK','D','AEP','EXC','SRE','PCG','ED',
    'AMT','PLD','CCI','EQIX','DLR','SPG','O','VICI','SBAC',
  ],
};

const ALL_SYMBOLS = [
  ...MASTER_UNIVERSE.etfs,
  ...MASTER_UNIVERSE.megacap,
  ...MASTER_UNIVERSE.largecap,
];

// Scoring weights
const IDEAL_PRICE_MIN = 20;
const IDEAL_PRICE_MAX = 600;
const MIN_VOLUME = 1_000_000; // avg daily volume proxy via snapshot

export async function buildScreeningUniverse(environment = 'paper') {
  const alpaca = getAlpacaClient(environment);
  const db = getDb();

  // ── 1. Get exclusion lists ────────────────────────────────────
  const noTradeSymbols = new Set(
    db.prepare(`SELECT symbol FROM no_trade_list`).all().map(r => r.symbol)
  );

  // Watchlist symbols that were reviewed in the last 3 days — skip re-screening
  const recentlyReviewed = new Set(
    db.prepare(`
      SELECT symbol FROM securities_watchlist
      WHERE status = 'active'
        AND last_screened >= date('now', '-3 days')
    `).all().map(r => r.symbol)
  );

  // Currently held symbols — agent already knows these
  const heldSymbols = new Set(
    db.prepare(`SELECT DISTINCT symbol FROM positions`).all().map(r => r.symbol)
  );

  // Symbols to screen (exclude no-trade and recently reviewed)
  const toScreen = ALL_SYMBOLS.filter(s =>
    !noTradeSymbols.has(s) &&
    !recentlyReviewed.has(s)
  );

  logger.info(`Universe screener: ${toScreen.length} candidates to screen (${noTradeSymbols.size} excluded by no-trade list, ${recentlyReviewed.size} recently reviewed)`);

  // ── 2. Fetch snapshots in batches of 20 ──────────────────────
  const BATCH_SIZE = 20;
  const snapshots = {};

  for (let i = 0; i < toScreen.length; i += BATCH_SIZE) {
    const batch = toScreen.slice(i, i + BATCH_SIZE);
    try {
      const result = await alpaca.getMultipleSnapshots(batch);
      Object.assign(snapshots, result);
      // Small delay to avoid rate limits
      if (i + BATCH_SIZE < toScreen.length) {
        await new Promise(r => setTimeout(r, 300));
      }
    } catch (err) {
      logger.warn(`Universe screener: batch ${i}-${i + BATCH_SIZE} failed — ${err.message}`);
    }
  }

  // ── 3. Score each candidate ───────────────────────────────────
  const scored = [];

  for (const symbol of toScreen) {
    const snap = snapshots[symbol];
    if (!snap) continue;

    const bar = snap.dailyBar || snap.prevDailyBar || {};
    const quote = snap.latestQuote || {};
    const trade = snap.latestTrade || {};

    const price  = trade.p || bar.c || 0;
    const volume = bar.v || 0;
    const bid    = quote.bp || 0;
    const ask    = quote.ap || 0;
    const spread = ask > 0 ? (ask - bid) / ask : 1;

    // Skip obviously bad data
    if (!price || price < IDEAL_PRICE_MIN || price > IDEAL_PRICE_MAX) continue;

    // Score components (0-1 each)
    const priceScore   = price >= 50 && price <= 400 ? 1.0 : 0.6;
    const volumeScore  = volume >= MIN_VOLUME ? Math.min(1.0, volume / 5_000_000) : 0.2;
    const spreadScore  = spread <= 0.01 ? 1.0 : spread <= 0.03 ? 0.7 : spread <= 0.05 ? 0.4 : 0.1;

    // IV proxy: high-volume days often correlate with elevated IV
    // True IV requires options chain — we'll let Claude pull the chains
    // for the top N candidates only
    const dailyChangePct = bar.o > 0 ? Math.abs((bar.c - bar.o) / bar.o) * 100 : 0;
    const volatilityProxy = dailyChangePct >= 1.5 ? 1.0 : dailyChangePct >= 0.8 ? 0.7 : 0.4;

    // Sector bonus: ETFs slightly preferred for lower single-stock risk
    const isETF = MASTER_UNIVERSE.etfs.includes(symbol);
    const sectorBonus = isETF ? 0.1 : 0;

    const totalScore = (
      priceScore    * 0.25 +
      volumeScore   * 0.30 +
      spreadScore   * 0.25 +
      volatilityProxy * 0.20
    ) + sectorBonus;

    scored.push({
      symbol,
      price,
      volume,
      bid,
      ask,
      spread: (spread * 100).toFixed(2),
      dailyChangePct: dailyChangePct.toFixed(2),
      score: parseFloat(totalScore.toFixed(3)),
      isETF,
      isHeld: heldSymbols.has(symbol),
      assetClass: isETF ? 'etf' : 'stock',
      category: MASTER_UNIVERSE.megacap.includes(symbol) ? 'megacap'
              : MASTER_UNIVERSE.largecap.includes(symbol) ? 'largecap'
              : 'etf',
    });
  }

  // ── 4. Sort by score and take top candidates ──────────────────
  scored.sort((a, b) => b.score - a.score);
  const top = scored.slice(0, 25); // Send top 25 to Claude for final selection

  // ── 5. Stamp last_screened on reviewed symbols ────────────────
  const reviewedSymbols = toScreen.filter(s => snapshots[s]);
  if (reviewedSymbols.length > 0) {
    const placeholders = reviewedSymbols.map(() => '?').join(',');
    db.prepare(`
      UPDATE securities_watchlist
      SET last_screened = date('now'),
          times_reviewed = COALESCE(times_reviewed, 0) + 1
      WHERE symbol IN (${placeholders})
    `).run(...reviewedSymbols);
  }

  logger.info(`Universe screener: scored ${scored.length} candidates, returning top ${top.length}`);

  return {
    totalScreened: scored.length,
    totalExcluded: noTradeSymbols.size,
    topCandidates: top,
    screeningSummary: `Screened ${toScreen.length} securities from a universe of ${ALL_SYMBOLS.length}. ` +
      `${noTradeSymbols.size} on no-trade list. ` +
      `Top candidate: ${top[0]?.symbol || 'none'} (score: ${top[0]?.score || 0}).`,
  };
}
