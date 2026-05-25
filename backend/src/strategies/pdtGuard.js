// backend/src/strategies/pdtGuard.js
// Pattern Day Trader (PDT) Rule Enforcement
//
// A "day trade" = opening AND closing the same security in the same trading day.
// PDT rule: if a margin account makes 4+ day trades in a rolling 5-business-day window,
// it gets flagged as a Pattern Day Trader, requiring $25k minimum equity.
//
// Our strategy: hard limit of 3 day trades per rolling 5-day window.
// The wheel strategy naturally avoids this (we open positions and hold),
// but this guard prevents accidental triggers from 50% profit closes on
// positions opened the same day.

import getDb from '../db/schema.js';
import logger from '../utils/logger.js';

const MAX_DAY_TRADES = 3;         // Trigger is 4; we stop at 3 for safety
const ROLLING_DAYS = 5;           // Business days

export const pdtGuard = {
  /**
   * Check if executing a close order would trigger a day trade.
   * Returns { allowed, reason, dayTradesRemaining }
   */
  checkClose(symbol, openedDate) {
    const today = new Date().toISOString().split('T')[0];
    const wasOpenedToday = openedDate === today;

    if (!wasOpenedToday) {
      return { allowed: true, isDayTrade: false, dayTradesRemaining: this.getRemainingDayTrades() };
    }

    // This would be a day trade — check if we have room
    const remaining = this.getRemainingDayTrades();
    if (remaining <= 0) {
      logger.warn(`PDT Guard: BLOCKED close of ${symbol} — would be day trade #${MAX_DAY_TRADES + 1}`);
      return {
        allowed: false,
        isDayTrade: true,
        dayTradesRemaining: 0,
        reason: `Closing ${symbol} today would trigger PDT rule. ` +
          `${MAX_DAY_TRADES} day trades already used in rolling 5-day window. ` +
          `Wait until tomorrow to close this position.`
      };
    }

    logger.info(`PDT Guard: ${symbol} close is a day trade (${remaining} remaining)`);
    return {
      allowed: true,
      isDayTrade: true,
      dayTradesRemaining: remaining - 1,
      reason: `This is a day trade. ${remaining - 1} day trades remaining in window.`
    };
  },

  /**
   * Record a completed day trade.
   */
  recordDayTrade(symbol, openTradeId, closeTradeId) {
    const db = getDb();
    db.prepare(`
      INSERT INTO day_trade_tracker (trade_date, symbol, open_id, close_id, is_day_trade)
      VALUES (date('now'), ?, ?, ?, 1)
    `).run(symbol, openTradeId, closeTradeId);
    logger.info(`PDT Guard: Recorded day trade for ${symbol}`);
  },

  /**
   * Count day trades in the rolling 5-business-day window.
   */
  getDayTradeCount() {
    const db = getDb();
    // Business days only (Mon–Fri), last 5
    const row = db.prepare(`
      SELECT COUNT(*) as cnt FROM day_trade_tracker
      WHERE is_day_trade = 1
        AND trade_date >= date('now', '-7 days')
        AND strftime('%w', trade_date) NOT IN ('0', '6')
    `).get();
    return row.cnt;
  },

  getRemainingDayTrades() {
    return Math.max(0, MAX_DAY_TRADES - this.getDayTradeCount());
  },

  getStatus() {
    const used = this.getDayTradeCount();
    const remaining = Math.max(0, MAX_DAY_TRADES - used);
    return {
      dayTradesUsed: used,
      dayTradesRemaining: remaining,
      maxAllowed: MAX_DAY_TRADES,
      atRisk: remaining === 0,
    };
  }
};

export default pdtGuard;
