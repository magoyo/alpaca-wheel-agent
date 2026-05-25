// backend/src/tax/taxEngine.js
// FIFO lot tracking, gain classification, and running YTD/prior-year tallies.
// 
// Rules implemented:
//   - FIFO (First In, First Out) lot matching
//   - Short-term: held < 365 days → ordinary income rates
//   - Long-term: held >= 365 days → preferential rates
//   - Options premium: always short-term (options contracts < 1 year in wheel)
//   - Wash sale detection (30-day window, flags but doesn't auto-adjust — human reviews)
//   - Assignment: cost basis = CSP strike price (for shares acquired via assignment)
//   - Dividends: tracked separately (qualified vs ordinary)

import { differenceInCalendarDays, parseISO } from 'date-fns';
import getDb from '../db/schema.js';
import logger from '../utils/logger.js';

const LONG_TERM_DAYS = 365;

export const taxEngine = {

  // ============================================================
  // OPEN A NEW LOT
  // Called when a position is opened (buy stock or buy option).
  // ============================================================
  openLot({ symbol, assetType, quantity, costBasis, acquiredDate, openingTradeId }) {
    const db = getDb();
    const result = db.prepare(`
      INSERT INTO tax_lots (symbol, asset_type, quantity, remaining_qty, cost_basis, acquired_date, opening_trade_id)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(symbol, assetType, quantity, quantity, costBasis, acquiredDate, openingTradeId);

    logger.info(`Tax: Opened lot ${symbol} — ${quantity} shares @ $${costBasis} on ${acquiredDate}`);
    return result.lastInsertRowid;
  },

  // ============================================================
  // CLOSE LOTS (FIFO)
  // Called when selling shares or closing an option position.
  // Returns array of lot closures with gain classification.
  // ============================================================
  closeLots({ symbol, assetType, quantity, closePrice, closeDate, closingTradeId }) {
    const db = getDb();

    // Get open lots for this symbol in FIFO order
    const openLots = db.prepare(`
      SELECT * FROM tax_lots
      WHERE symbol = ? AND asset_type = ? AND remaining_qty > 0
      ORDER BY acquired_date ASC, id ASC
    `).all(symbol, assetType);

    if (openLots.length === 0) {
      logger.warn(`Tax: No open lots found for ${symbol} (${assetType})`);
      return [];
    }

    let remainingToClose = quantity;
    const closures = [];
    const year = new Date(closeDate).getFullYear();

    for (const lot of openLots) {
      if (remainingToClose <= 0) break;

      const lotQty = Math.min(lot.remaining_qty, remainingToClose);
      const daysHeld = differenceInCalendarDays(parseISO(closeDate), parseISO(lot.acquired_date));
      const gainType = this._classifyGain(daysHeld, assetType);
      const pnlPerShare = closePrice - lot.cost_basis;
      const totalPnl = pnlPerShare * lotQty;

      // Check for wash sale (simplified: flag if we bought same symbol within 30 days)
      const washSaleRisk = this._checkWashSale(symbol, closeDate, totalPnl < 0);

      // Update the lot
      db.prepare(`
        UPDATE tax_lots
        SET remaining_qty = remaining_qty - ?,
            closed_date = CASE WHEN remaining_qty - ? <= 0 THEN ? ELSE closed_date END,
            close_price = CASE WHEN remaining_qty - ? <= 0 THEN ? ELSE close_price END,
            realized_pnl = CASE WHEN remaining_qty - ? <= 0 THEN ? ELSE realized_pnl END,
            gain_type = CASE WHEN remaining_qty - ? <= 0 THEN ? ELSE gain_type END,
            closing_trade_id = CASE WHEN remaining_qty - ? <= 0 THEN ? ELSE closing_trade_id END
        WHERE id = ?
      `).run(
        lotQty,
        lotQty, closeDate,
        lotQty, closePrice,
        lotQty, totalPnl,
        lotQty, washSaleRisk ? 'wash_sale' : gainType,
        lotQty, closingTradeId,
        lot.id
      );

      // Update running tax summary
      this._updateTaxSummary(year, gainType, totalPnl, washSaleRisk);

      closures.push({
        lotId: lot.id,
        symbol,
        acquiredDate: lot.acquired_date,
        closeDate,
        quantity: lotQty,
        costBasis: lot.cost_basis,
        closePrice,
        daysHeld,
        gainType: washSaleRisk ? 'wash_sale' : gainType,
        realizedPnl: totalPnl,
        washSaleRisk,
        description: this._describe(symbol, lotQty, lot.cost_basis, closePrice, daysHeld, gainType, totalPnl),
      });

      remainingToClose -= lotQty;
    }

    if (remainingToClose > 0) {
      logger.warn(`Tax: Could not match ${remainingToClose} shares of ${symbol} — insufficient lots`);
    }

    return closures;
  },

  // ============================================================
  // OPTION PREMIUM INCOME
  // When we sell to open (CSP, CC), record the premium as income.
  // Options premium is always short-term.
  // ============================================================
  recordPremiumIncome({ symbol, premium, quantity, tradeDate }) {
    const contracts = quantity; // 1 contract = 100 shares
    const totalPremium = premium * contracts * 100;
    const year = new Date(tradeDate).getFullYear();

    const db = getDb();
    db.prepare(`
      UPDATE tax_summary
      SET total_premium_income = total_premium_income + ?,
          updated_at = datetime('now')
      WHERE tax_year = ?
    `).run(totalPremium, year);

    logger.info(`Tax: Recorded premium income $${totalPremium.toFixed(2)} for ${symbol}`);
    return totalPremium;
  },

  // ============================================================
  // DIVIDEND INCOME
  // ============================================================
  recordDividend({ symbol, amount, isQualified, payDate }) {
    const year = new Date(payDate).getFullYear();
    const db = getDb();
    db.prepare(`
      UPDATE tax_summary
      SET total_dividends = total_dividends + ?,
          qualified_dividends = qualified_dividends + ?,
          updated_at = datetime('now')
      WHERE tax_year = ?
    `).run(amount, isQualified ? amount : 0, year);

    logger.info(`Tax: Recorded ${isQualified ? 'qualified' : 'ordinary'} dividend $${amount.toFixed(2)} from ${symbol}`);
  },

  // ============================================================
  // GET TAX SUMMARY
  // ============================================================
  getSummary(year = null) {
    const db = getDb();
    const currentYear = new Date().getFullYear();
    const targetYear = year || currentYear;

    const summary = db.prepare(`
      SELECT * FROM tax_summary WHERE tax_year = ?
    `).get(targetYear);

    if (!summary) return null;

    const netShortTerm = summary.short_term_gains - summary.short_term_losses;
    const netLongTerm = summary.long_term_gains - summary.long_term_losses;
    const totalIncome = summary.total_premium_income + summary.total_dividends;

    return {
      ...summary,
      netShortTerm,
      netLongTerm,
      netCapitalGains: netShortTerm + netLongTerm,
      totalPremiumAndDividends: totalIncome,
      estimatedTaxableIncome: netShortTerm + totalIncome, // LT taxed differently
      displayYear: targetYear,
      isCurrent: targetYear === currentYear,
    };
  },

  // ============================================================
  // GET BOTH YEARS (for dashboard)
  // ============================================================
  getBothYearSummaries() {
    const currentYear = new Date().getFullYear();
    return {
      current: this.getSummary(currentYear),
      prior: this.getSummary(currentYear - 1),
    };
  },

  // ============================================================
  // GET OPEN LOTS (for dashboard / unrealized P&L)
  // ============================================================
  getOpenLots(symbol = null) {
    const db = getDb();
    const query = symbol
      ? `SELECT * FROM tax_lots WHERE remaining_qty > 0 AND symbol = ? ORDER BY acquired_date ASC`
      : `SELECT * FROM tax_lots WHERE remaining_qty > 0 ORDER BY symbol, acquired_date ASC`;

    const lots = symbol ? db.prepare(query).all(symbol) : db.prepare(query).all();
    return lots;
  },

  // ============================================================
  // INTERNAL HELPERS
  // ============================================================

  _classifyGain(daysHeld, assetType) {
    // Options in the wheel are always short-term (held < 1 year by design)
    if (assetType === 'option') return 'short_term';
    return daysHeld >= LONG_TERM_DAYS ? 'long_term' : 'short_term';
  },

  _checkWashSale(symbol, saleDate, isLoss) {
    if (!isLoss) return false;

    const db = getDb();
    // Check if we bought the same security within 30 days before or after sale
    const row = db.prepare(`
      SELECT COUNT(*) as cnt FROM trades
      WHERE symbol = ? 
        AND action IN ('buy', 'buy_to_open', 'assigned')
        AND trade_date BETWEEN date(?, '-30 days') AND date(?, '+30 days')
    `).get(symbol, saleDate, saleDate);

    return row.cnt > 0;
  },

  _updateTaxSummary(year, gainType, pnl, washSale) {
    const db = getDb();

    if (washSale && pnl < 0) {
      db.prepare(`
        UPDATE tax_summary
        SET wash_sale_disallowed = wash_sale_disallowed + ?,
            updated_at = datetime('now')
        WHERE tax_year = ?
      `).run(Math.abs(pnl), year);
      return;
    }

    if (gainType === 'short_term') {
      if (pnl >= 0) {
        db.prepare(`UPDATE tax_summary SET short_term_gains = short_term_gains + ?, updated_at = datetime('now') WHERE tax_year = ?`).run(pnl, year);
      } else {
        db.prepare(`UPDATE tax_summary SET short_term_losses = short_term_losses + ?, updated_at = datetime('now') WHERE tax_year = ?`).run(Math.abs(pnl), year);
      }
    } else {
      if (pnl >= 0) {
        db.prepare(`UPDATE tax_summary SET long_term_gains = long_term_gains + ?, updated_at = datetime('now') WHERE tax_year = ?`).run(pnl, year);
      } else {
        db.prepare(`UPDATE tax_summary SET long_term_losses = long_term_losses + ?, updated_at = datetime('now') WHERE tax_year = ?`).run(Math.abs(pnl), year);
      }
    }
  },

  _describe(symbol, qty, costBasis, closePrice, daysHeld, gainType, pnl) {
    const gainLoss = pnl >= 0 ? 'gain' : 'loss';
    const termLabel = gainType === 'long_term' ? 'long-term' : 'short-term';
    return (
      `Closed ${qty} shares of ${symbol}: bought at $${costBasis.toFixed(2)}, ` +
      `sold at $${closePrice.toFixed(2)}, held ${daysHeld} days → ` +
      `${termLabel} capital ${gainLoss} of $${Math.abs(pnl).toFixed(2)}.`
    );
  },
};

export default taxEngine;
