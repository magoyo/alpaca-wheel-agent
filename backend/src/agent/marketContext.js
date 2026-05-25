// backend/src/agent/marketContext.js
// Fetches live market data, options chains, and volatility context
// for all held securities and watchlist candidates.
// This is the "eyes" of the agent — what it sees before deciding.

import { getAlpacaClient } from '../alpaca/client.js';
import { differenceInCalendarDays, parseISO, addDays, format } from 'date-fns';
import { scoreOptionForOpen } from '../strategies/optionRules.js';
import logger from '../utils/logger.js';

// Target DTE window for new positions
const TARGET_DTE_MIN = 30;
const TARGET_DTE_MAX = 45;
const TARGET_DELTA_MIN = 0.22;
const TARGET_DELTA_MAX = 0.32;

export async function buildMarketContext(snapshot, environment = 'paper') {
  const alpaca = getAlpacaClient(environment);

  // Collect all symbols we need data for
  const heldSymbols = [
    ...snapshot.positions.stocks.map(p => p.symbol),
    ...snapshot.positions.options.map(p => p.underlying).filter(Boolean),
  ];
  const watchlistSymbols = snapshot.watchlist.map(w => w.symbol);
  const allSymbols = [...new Set([...heldSymbols, ...watchlistSymbols])];

  logger.info(`Market context: fetching data for ${allSymbols.length} symbols`);

  // ── 1. Stock Snapshots (price, daily change, IV rank proxy) ──
  const stockData = {};
  if (allSymbols.length > 0) {
    try {
      // Alpaca snapshots endpoint: prices, VWAP, daily bar
      const snapshots = await alpaca.getMultipleSnapshots(allSymbols);
      for (const [sym, snap] of Object.entries(snapshots)) {
        const dailyBar = snap.dailyBar || snap.prevDailyBar || {};
        const latestTrade = snap.latestTrade || {};
        const latestQuote = snap.latestQuote || {};

        stockData[sym] = {
          symbol: sym,
          price: latestTrade.p || dailyBar.c || null,
          bid:   latestQuote.bp || null,
          ask:   latestQuote.ap || null,
          open:  dailyBar.o || null,
          high:  dailyBar.h || null,
          low:   dailyBar.l || null,
          close: dailyBar.c || null,
          volume: dailyBar.v || null,
          vwap:  dailyBar.vw || null,
          dailyChangePct: dailyBar.o && dailyBar.c
            ? (((dailyBar.c - dailyBar.o) / dailyBar.o) * 100).toFixed(2)
            : null,
        };
      }
    } catch (err) {
      logger.warn(`Market context: snapshot fetch failed — ${err.message}`);
    }
  }

  // ── 2. Options Chains for Held + Watchlist ───────────────────
  // Find the best expiration in the 30-45 DTE target window
  const optionsData = {};

  for (const sym of allSymbols) {
    try {
      // Find target expiration dates
      const targetExpirations = await findTargetExpirations(alpaca, sym);
      if (!targetExpirations.length) continue;

      const price = stockData[sym]?.price;
      if (!price) continue;

      // Fetch put chain (for CSP) and call chain (for CC)
      const chainData = await fetchOptionsChainSummary(alpaca, sym, price, targetExpirations[0]);
      if (chainData) {
        optionsData[sym] = chainData;
      }
    } catch (err) {
      logger.warn(`Market context: options chain fetch failed for ${sym} — ${err.message}`);
    }
  }

  // ── 3. Open Option Position Marks ────────────────────────────
  // Get current marks for all open short options (for 50%/stop checks)
  const openOptionMarks = {};
  for (const opt of snapshot.positions.options) {
    if (!opt.symbol) continue;
    try {
      const snap = await alpaca.getOptionSnapshot(opt.symbol);
      const optSnap = snap?.snapshots?.[opt.symbol] || snap?.[opt.symbol];
      if (optSnap) {
        const quote = optSnap.latestQuote || {};
        const mark = quote.ap && quote.bp ? (quote.ap + quote.bp) / 2 : null;
        openOptionMarks[opt.symbol] = {
          mark,
          bid: quote.bp,
          ask: quote.ap,
          delta: optSnap.greeks?.delta || null,
          theta: optSnap.greeks?.theta || null,
          iv:    optSnap.impliedVolatility || null,
        };
      }
    } catch (err) {
      logger.warn(`Market context: option mark fetch failed for ${opt.symbol} — ${err.message}`);
    }
  }

  // ── 4. Market Clock ──────────────────────────────────────────
  let clock = null;
  try {
    clock = await alpaca.getClock();
  } catch (err) {
    logger.warn(`Market context: clock fetch failed — ${err.message}`);
  }

  return {
    timestamp: new Date().toISOString(),
    marketOpen: clock?.is_open || false,
    nextOpen: clock?.next_open || null,
    stocks: stockData,
    options: optionsData,
    openOptionMarks,
    targetDTE: { min: TARGET_DTE_MIN, max: TARGET_DTE_MAX },
    targetDelta: { min: TARGET_DELTA_MIN, max: TARGET_DELTA_MAX },
  };
}

// ── Helpers ──────────────────────────────────────────────────────

async function findTargetExpirations(alpaca, symbol) {
  try {
    const result = await alpaca.getOptionExpirations(symbol);
    const expirations = result?.expirations || result || [];
    const today = new Date();

    return expirations
      .map(exp => ({
        date: exp,
        dte: differenceInCalendarDays(parseISO(exp), today),
      }))
      .filter(e => e.dte >= TARGET_DTE_MIN && e.dte <= TARGET_DTE_MAX + 15)
      .sort((a, b) => Math.abs(a.dte - 38) - Math.abs(b.dte - 38)) // prefer ~38 DTE
      .map(e => e.date);
  } catch {
    return [];
  }
}

async function fetchOptionsChainSummary(alpaca, symbol, stockPrice, expiration) {
  try {
    const result = await alpaca.getOptionsChain(symbol, { expirationDate: expiration });
    const snapshots = result?.snapshots || {};

    const puts = [];
    const calls = [];

    for (const [occSym, snap] of Object.entries(snapshots)) {
      const { type, strike, expiration: exp } = parseOCCFromSnapshot(occSym, snap);
      const quote = snap.latestQuote || {};
      const greeks = snap.greeks || {};
      const bid = quote.bp || 0;
      const ask = quote.ap || 0;
      const mark = bid && ask ? (bid + ask) / 2 : 0;
      const delta = parseFloat(greeks.delta || 0);
      const iv = parseFloat(snap.impliedVolatility || 0);
      const dte = differenceInCalendarDays(parseISO(exp || expiration), new Date());

      const entry = { occSymbol: occSym, strike, expiration: exp || expiration, dte, bid, ask, mark, delta, iv };
      const score = scoreOptionForOpen({ dte, delta: Math.abs(delta), bid, ask, iv, optionType: type });
      entry.score = score;

      if (type === 'put' && delta >= -0.40 && delta <= -0.15) {
        puts.push(entry);
      } else if (type === 'call' && delta >= 0.15 && delta <= 0.45) {
        calls.push(entry);
      }
    }

    // Sort: puts by delta closest to -0.27 (our target), calls by delta closest to 0.27
    const bestPut = puts
      .filter(p => p.score.isEligible)
      .sort((a, b) => Math.abs(Math.abs(a.delta) - 0.27) - Math.abs(Math.abs(b.delta) - 0.27))[0] || null;

    const bestCall = calls
      .filter(c => c.score.isEligible)
      .sort((a, b) => Math.abs(a.delta - 0.27) - Math.abs(b.delta - 0.27))[0] || null;

    // OTM put for PMCC
    const pmccLongCall = calls
      .filter(c => c.delta >= 0.70 && c.dte >= 200) // Deep ITM LEAP
      .sort((a, b) => b.delta - a.delta)[0] || null;

    return {
      symbol,
      expiration,
      dte: bestPut?.dte || bestCall?.dte || null,
      stockPrice,
      bestCSP: bestPut,
      bestCC:  bestCall,
      pmccLongCall,
      putCount:  puts.length,
      callCount: calls.length,
    };
  } catch (err) {
    logger.warn(`Chain fetch failed for ${symbol} ${expiration}: ${err.message}`);
    return null;
  }
}

function parseOCCFromSnapshot(occSym, snap) {
  try {
    // OCC format: AAPL  240119C00200000
    const underlying = occSym.substring(0, 6).trim();
    const dateStr = occSym.substring(6, 12);
    const type = occSym[12] === 'C' ? 'call' : 'put';
    const strike = parseInt(occSym.substring(13)) / 1000;
    const expiration = `20${dateStr.substring(0, 2)}-${dateStr.substring(2, 4)}-${dateStr.substring(4, 6)}`;
    return { underlying, type, strike, expiration };
  } catch {
    return { underlying: '', type: 'put', strike: 0, expiration: null };
  }
}
