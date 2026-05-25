// backend/src/agent/tradeExecutor.js
// Maps validated agent decisions to Alpaca API calls.
// Records every trade to the DB, updates tax lots, and manages wheel cycle tracking.

import AlpacaClient, { getAlpacaClient } from '../alpaca/client.js';
import getDb from '../db/schema.js';
import taxEngine from '../tax/taxEngine.js';
import pdtGuard from '../strategies/pdtGuard.js';
import { differenceInCalendarDays, parseISO } from 'date-fns';
import logger from '../utils/logger.js';

export async function executeDecisions(validatedDecisions, snapshot, environment = 'paper') {
  const alpaca = getAlpacaClient(environment);
  const db = getDb();
  const results = [];
  let tradesExecuted = 0;
  let tradesSkipped = 0;

  // Watchlist actions always execute (no trading validation needed)
  const watchlistActions = ['add_to_watchlist', 'remove_from_watchlist', 'pause_watchlist'];
  const toWatchlist = validatedDecisions.filter(d => watchlistActions.includes(d.action));
  const toExecute   = validatedDecisions.filter(d => !d.skip && d.action !== 'hold' && !watchlistActions.includes(d.action));
  const toSkip      = validatedDecisions.filter(d => (d.skip || d.action === 'hold') && !watchlistActions.includes(d.action));

  for (const d of toWatchlist) {
    await handleWatchlistAction(d, db);
    results.push({ decision: d, executed: true, reason: 'Watchlist updated' });
    tradesExecuted++;
  }

  for (const d of toSkip) {
    results.push({ decision: d, executed: false, reason: d.validation?.reason || 'Held/skipped' });
    tradesSkipped++;
  }

  for (const decision of toExecute) {
    try {
      logger.info(`Executing: ${decision.action} ${decision.symbol} qty=${decision.quantity}`);
      const result = await executeOne(decision, snapshot, alpaca, db, environment);
      results.push({ decision, executed: true, order: result });
      tradesExecuted++;
    } catch (err) {
      logger.error(`Execution failed for ${decision.action} ${decision.symbol}: ${err.message}`);
      results.push({ decision, executed: false, error: err.message });
      tradesSkipped++;
    }
  }

  logger.info(`Trade executor: ${tradesExecuted} executed, ${tradesSkipped} skipped`);
  return { results, tradesExecuted, tradesSkipped };
}

async function executeOne(decision, snapshot, alpaca, db, environment) {
  const { action, symbol, occSymbol, quantity, limitPrice, strategy, wheelStage,
          strike, expiration, expectedPremium, delta, dte, rationale, sizingRationale, taxRationale } = decision;

  let order = null;
  let tradeRecord = null;
  const today = new Date().toISOString().split('T')[0];

  switch (action) {

    // ── SELL TO OPEN PUT (CSP) ──────────────────────────────────
    case 'sell_to_open_put': {
      const optSymbol = occSymbol || AlpacaClient.buildOCCSymbol(symbol, expiration, 'P', strike);

      order = await alpaca.placeOptionOrder({
        legs: [{ symbol: optSymbol, side: 'sell' }],
        qty: quantity,
        type: 'limit',
        limitPrice: limitPrice.toFixed(2),
        timeInForce: 'day',
      });

      tradeRecord = recordTrade(db, {
        symbol: optSymbol, assetType: 'option', action: 'sell_to_open',
        quantity, price: limitPrice, optionType: 'put', strike, expiration,
        wheelStage: 'csp', rationale, sizingRationale, taxRationale,
        alpacaOrderId: order?.id,
      });

      // Record premium income for tax
      taxEngine.recordPremiumIncome({ symbol, premium: limitPrice, quantity, tradeDate: today });

      // Open option management record
      openOptionManagement(db, {
        symbol: optSymbol, underlyingSymbol: symbol, optionType: 'put',
        strike, expiration, originalCredit: limitPrice,
        wheelStage: 'csp', openingTradeId: tradeRecord, dtAtOpen: dte,
      });

      // Start or update wheel cycle
      upsertWheelCycle(db, symbol, {
        cspStrike: strike, cspPremium: limitPrice, cspOpened: today,
      });

      break;
    }

    // ── SELL TO OPEN CALL (CC or Buy-Write) ──────────────────────
    case 'sell_to_open_call': {
      const optSymbol = occSymbol || AlpacaClient.buildOCCSymbol(symbol, expiration, 'C', strike);
      const stage = wheelStage || strategy === 'buy_write' ? 'buy_write' : 'cc';

      order = await alpaca.placeOptionOrder({
        legs: [{ symbol: optSymbol, side: 'sell' }],
        qty: quantity,
        type: 'limit',
        limitPrice: limitPrice.toFixed(2),
        timeInForce: 'day',
      });

      tradeRecord = recordTrade(db, {
        symbol: optSymbol, assetType: 'option', action: 'sell_to_open',
        quantity, price: limitPrice, optionType: 'call', strike, expiration,
        wheelStage: stage, rationale, sizingRationale, taxRationale,
        alpacaOrderId: order?.id,
      });

      taxEngine.recordPremiumIncome({ symbol, premium: limitPrice, quantity, tradeDate: today });

      openOptionManagement(db, {
        symbol: optSymbol, underlyingSymbol: symbol, optionType: 'call',
        strike, expiration, originalCredit: limitPrice,
        wheelStage: stage, openingTradeId: tradeRecord, dtAtOpen: dte,
      });

      // Update wheel cycle CC leg
      upsertWheelCycle(db, symbol, {
        ccStrike: strike, ccPremium: limitPrice, ccOpened: today,
      });

      break;
    }

    // ── BUY TO CLOSE (take profit, stop loss, 21-DTE, div trap) ──
    case 'buy_to_close': {
      const closeSymbol = occSymbol || symbol;

      order = await alpaca.placeOptionOrder({
        legs: [{ symbol: closeSymbol, side: 'buy' }],
        qty: quantity,
        type: 'limit',
        limitPrice: limitPrice.toFixed(2),
        timeInForce: 'day',
      });

      // Find the opening trade to calculate P&L
      const openTrade = db.prepare(`
        SELECT * FROM trades
        WHERE symbol = ? AND action = 'sell_to_open'
        ORDER BY trade_time DESC LIMIT 1
      `).get(closeSymbol);

      const realizedPnl = openTrade
        ? (openTrade.price - limitPrice) * quantity * 100
        : null;

      tradeRecord = recordTrade(db, {
        symbol: closeSymbol, assetType: 'option', action: 'buy_to_close',
        quantity, price: limitPrice, optionType: decision.optionType,
        strike, expiration, wheelStage,
        realizedPnl, gainType: 'short_term', // options always ST
        rationale, sizingRationale, taxRationale,
        openingTradeId: openTrade?.id,
        alpacaOrderId: order?.id,
      });

      // Update option management record
      const closeReason = strategy === 'close_profit' ? 'closed_profit'
        : strategy === 'close_loss' ? 'closed_loss'
        : strategy === 'close_dte' ? 'closed_dte'
        : strategy === 'close_dividend_trap' ? 'closed_profit'
        : 'closed_profit';

      db.prepare(`
        UPDATE option_management
        SET status = ?, closed_at = datetime('now'), close_reason = ?
        WHERE symbol = ? AND status = 'open'
      `).run(closeReason, rationale?.substring(0, 200), closeSymbol);

      // PDT tracking: was this opened today?
      if (openTrade?.trade_date === today) {
        pdtGuard.recordDayTrade(symbol, openTrade.id, tradeRecord);
      }

      break;
    }

    // ── BUY STOCK ────────────────────────────────────────────────
    case 'buy_stock': {
      order = await alpaca.placeStockOrder({
        symbol, qty: quantity, side: 'buy',
        type: limitPrice ? 'limit' : 'market',
        limitPrice,
        timeInForce: 'day',
      });

      tradeRecord = recordTrade(db, {
        symbol, assetType: 'stock', action: 'buy',
        quantity, price: limitPrice || snapshot.account.portfolioValue / quantity,
        rationale, sizingRationale, taxRationale,
        alpacaOrderId: order?.id,
      });

      // Open a tax lot
      taxEngine.openLot({
        symbol, assetType: 'stock',
        quantity, costBasis: limitPrice,
        acquiredDate: today, openingTradeId: tradeRecord,
      });

      break;
    }

    // ── SELL STOCK ───────────────────────────────────────────────
    case 'sell_stock': {
      order = await alpaca.placeStockOrder({
        symbol, qty: quantity, side: 'sell',
        type: limitPrice ? 'limit' : 'market',
        limitPrice,
        timeInForce: 'day',
      });

      // FIFO lot closing and tax classification
      const closures = taxEngine.closeLots({
        symbol, assetType: 'stock',
        quantity, closePrice: limitPrice,
        closeDate: today, closingTradeId: null,
      });

      const totalPnl = closures.reduce((sum, c) => sum + c.realizedPnl, 0);

      tradeRecord = recordTrade(db, {
        symbol, assetType: 'stock', action: 'sell',
        quantity, price: limitPrice,
        realizedPnl: totalPnl,
        rationale, sizingRationale, taxRationale,
        alpacaOrderId: order?.id,
      });

      // Update closing trade ID on lots
      db.prepare(`
        UPDATE tax_lots SET closing_trade_id = ?
        WHERE symbol = ? AND closed_date = ?
      `).run(tradeRecord, symbol, today);

      // PDT check
      const openedToday = db.prepare(`
        SELECT id FROM trades WHERE symbol = ? AND action = 'buy' AND trade_date = date('now')
      `).get(symbol);
      if (openedToday) {
        pdtGuard.recordDayTrade(symbol, openedToday.id, tradeRecord);
      }

      break;
    }

    // ── BUY LEAP (PMCC long leg) ──────────────────────────────────
    case 'buy_to_open_leap': {
      const leapSymbol = occSymbol || AlpacaClient.buildOCCSymbol(symbol, expiration, 'C', strike);

      order = await alpaca.placeOptionOrder({
        legs: [{ symbol: leapSymbol, side: 'buy' }],
        qty: quantity,
        type: 'limit',
        limitPrice: limitPrice.toFixed(2),
        timeInForce: 'day',
      });

      tradeRecord = recordTrade(db, {
        symbol: leapSymbol, assetType: 'option', action: 'buy_to_open',
        quantity, price: limitPrice, optionType: 'call',
        strike, expiration, wheelStage: 'pmcc_leap',
        rationale, sizingRationale, taxRationale,
        alpacaOrderId: order?.id,
      });

      // Open a lot for the LEAP (it's a purchased option, has a cost basis)
      taxEngine.openLot({
        symbol: leapSymbol, assetType: 'option',
        quantity, costBasis: limitPrice * 100, // per contract
        acquiredDate: today, openingTradeId: tradeRecord,
      });

      break;
    }

    default:
      logger.warn(`Unknown action: ${action} for ${symbol}`);
  }

  return { order, tradeRecord };
}

// ── DB Helpers ───────────────────────────────────────────────────

function recordTrade(db, {
  symbol, assetType, action, quantity, price, optionType = null,
  strike = null, expiration = null, wheelStage = null,
  realizedPnl = null, gainType = null, rationale = '',
  sizingRationale = '', taxRationale = '', openingTradeId = null,
  alpacaOrderId = null,
}) {
  const totalValue = assetType === 'option'
    ? price * quantity * 100
    : price * quantity;

  const result = db.prepare(`
    INSERT INTO trades (
      symbol, asset_type, action, quantity, price, total_value,
      option_type, strike, expiration, wheel_stage,
      realized_pnl, gain_type,
      strategy_rationale, sizing_rationale, tax_rationale,
      opening_trade_id, alpaca_order_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    symbol, assetType, action, quantity, price, totalValue,
    optionType, strike, expiration, wheelStage,
    realizedPnl, gainType,
    rationale?.substring(0, 2000),
    sizingRationale?.substring(0, 1000),
    taxRationale?.substring(0, 1000),
    openingTradeId, alpacaOrderId,
  );

  return result.lastInsertRowid;
}

function openOptionManagement(db, {
  symbol, underlyingSymbol, optionType, strike, expiration,
  originalCredit, wheelStage, openingTradeId, dtAtOpen,
}) {
  const targetClose = originalCredit * 0.50;
  const stopPrice   = originalCredit * 2.00;

  db.prepare(`
    INSERT INTO option_management (
      symbol, underlying_symbol, option_type, strike, expiration,
      original_credit, target_close_price, stop_price,
      opened_at, opening_trade_id, dte_at_open, status, wheel_stage
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), ?, ?, 'open', ?)
  `).run(
    symbol, underlyingSymbol, optionType, strike, expiration,
    originalCredit, targetClose, stopPrice,
    openingTradeId, dtAtOpen, wheelStage,
  );
}

function upsertWheelCycle(db, symbol, updates) {
  const existing = db.prepare(`
    SELECT id FROM wheel_cycles WHERE symbol = ? AND status = 'active'
    ORDER BY cycle_start DESC LIMIT 1
  `).get(symbol);

  if (existing) {
    const setClauses = Object.keys(updates).map(k => {
      const col = k.replace(/([A-Z])/g, '_$1').toLowerCase();
      return `${col} = ?`;
    }).join(', ');
    db.prepare(`UPDATE wheel_cycles SET ${setClauses} WHERE id = ?`)
      .run(...Object.values(updates), existing.id);
  } else {
    db.prepare(`
      INSERT INTO wheel_cycles (symbol, cycle_start, status,
        csp_strike, csp_premium, csp_opened,
        cc_strike, cc_premium, cc_opened)
      VALUES (?, date('now'), 'active', ?, ?, ?, ?, ?, ?)
    `).run(
      symbol,
      updates.cspStrike || null, updates.cspPremium || null, updates.cspOpened || null,
      updates.ccStrike || null, updates.ccPremium || null, updates.ccOpened || null,
    );
  }
}

async function handleWatchlistAction(decision, db) {
  const sym = decision.symbol;
  if (decision.action === 'add_to_watchlist') {
    db.prepare(`
      INSERT INTO securities_watchlist (symbol, name, asset_class, agent_rationale, status, last_reviewed, tier, added_by)
      VALUES (?, ?, 'stock', ?, 'active', date('now'), 'agent', 'agent')
      ON CONFLICT(symbol) DO UPDATE SET
        agent_rationale = excluded.agent_rationale,
        status = 'active',
        last_reviewed = date('now'),
        last_screened = date('now')
    `).run(sym, sym, decision.rationale?.substring(0, 1000));
    logger.info(`Watchlist: added ${sym}`);
  } else if (decision.action === 'remove_from_watchlist') {
    db.prepare(`UPDATE securities_watchlist SET status = 'removed', last_reviewed = date('now') WHERE symbol = ?`).run(sym);
    logger.info(`Watchlist: removed ${sym} — ${decision.rationale?.substring(0, 80)}`);
  } else if (decision.action === 'pause_watchlist') {
    const days = decision.pauseDays || 7;
    db.prepare(`
      UPDATE securities_watchlist
      SET status = 'paused', paused_until = date('now', '+' || ? || ' days'), pause_reason = ?, last_reviewed = date('now')
      WHERE symbol = ?
    `).run(days, decision.rationale?.substring(0, 200), sym);
    logger.info(`Watchlist: paused ${sym} for ${days} days`);
  }
}
