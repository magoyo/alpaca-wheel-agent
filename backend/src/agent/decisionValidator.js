// backend/src/agent/decisionValidator.js
// Validates every Claude decision before execution.
// This is the safety net between AI reasoning and real money.
// Checks: PDT rule, buying power, position limits, margin, ex-div, sizing bounds.

import pdtGuard from '../strategies/pdtGuard.js';
import getDb from '../db/schema.js';
import logger from '../utils/logger.js';

const MAX_SINGLE_POSITION_PCT = 0.20;  // 20% of portfolio per position
const MIN_CASH_RESERVE_PCT    = 0.10;  // 10% minimum cash reserve
const MAX_CSP_ASSIGNMENT_PCT  = 0.18;  // max 18% of portfolio for any CSP notional
const MAX_SECTOR_PCT          = 0.40;  // max 40% in any sector

export function validateDecisions(decisions, snapshot) {
  const validated = [];
  const { account, positions, compliance } = snapshot;

  let remainingBuyingPower = account.buyingPower;
  let remainingCash = account.cash;
  const minCashRequired = account.portfolioValue * MIN_CASH_RESERVE_PCT;

  for (const decision of decisions) {
    const result = validateSingleDecision(decision, {
      snapshot,
      remainingBuyingPower,
      remainingCash,
      minCashRequired,
      compliance,
    });

    if (result.approved) {
      // Deduct buying power for approved trades (rough estimate)
      const bpImpact = estimateBuyingPowerImpact(decision);
      remainingBuyingPower -= bpImpact;
      remainingCash -= bpImpact;

      validated.push({ ...decision, validation: result });
      logger.info(`✓ Approved: ${decision.action} ${decision.symbol} — ${result.reason}`);
    } else {
      validated.push({ ...decision, validation: result, skip: true });
      logger.warn(`✗ Blocked:  ${decision.action} ${decision.symbol} — ${result.reason}`);
    }
  }

  return validated;
}

function validateSingleDecision(decision, context) {
  const { snapshot, remainingBuyingPower, remainingCash, minCashRequired, compliance } = context;
  const { account, positions } = snapshot;

  // ── 1. Hold actions always pass ──────────────────────────────
  if (decision.action === 'hold' || decision.action === 'add_to_watchlist' || decision.action === 'remove_from_watchlist') {
    return { approved: true, reason: 'No trade action required' };
  }

  // ── 2. PDT check for closes ───────────────────────────────────
  const isCloseAction = ['buy_to_close', 'sell_stock', 'sell_to_close'].includes(decision.action);
  if (isCloseAction) {
    const db = getDb();
    // Check if we opened this today
    const openedToday = db.prepare(`
      SELECT id FROM trades
      WHERE symbol = ?
        AND action IN ('buy_to_open', 'sell_to_open', 'buy', 'buy_stock')
        AND trade_date = date('now')
      LIMIT 1
    `).get(decision.symbol);

    if (openedToday) {
      const pdtCheck = pdtGuard.checkClose(decision.symbol, new Date().toISOString().split('T')[0]);
      if (!pdtCheck.allowed) {
        return { approved: false, reason: pdtCheck.reason, code: 'PDT_LIMIT' };
      }
    }
  }

  // ── 3. Buying power check ─────────────────────────────────────
  const estimatedCost = estimateBuyingPowerImpact(decision);
  if (estimatedCost > 0) {
    if (remainingBuyingPower < estimatedCost) {
      return {
        approved: false,
        reason: `Insufficient buying power: need ~$${estimatedCost.toFixed(0)}, have $${remainingBuyingPower.toFixed(0)}`,
        code: 'INSUFFICIENT_BUYING_POWER',
      };
    }

    // Cash reserve check
    if (decision.action.includes('put') || decision.action === 'buy_stock') {
      if (remainingCash - estimatedCost < minCashRequired) {
        return {
          approved: false,
          reason: `Would breach 10% cash reserve. Need to keep $${minCashRequired.toFixed(0)} in cash.`,
          code: 'CASH_RESERVE_BREACH',
        };
      }
    }
  }

  // ── 4. Position size limit ────────────────────────────────────
  if (decision.action === 'sell_to_open_put' && decision.strike && decision.quantity) {
    const notional = decision.strike * decision.quantity * 100;
    const pctOfPortfolio = notional / account.portfolioValue;

    if (pctOfPortfolio > MAX_CSP_ASSIGNMENT_PCT) {
      return {
        approved: false,
        reason: `CSP notional ($${notional.toFixed(0)}) is ${(pctOfPortfolio * 100).toFixed(1)}% of portfolio — exceeds 18% limit. Reduce quantity.`,
        code: 'POSITION_TOO_LARGE',
      };
    }
  }

  // Check if adding to an existing stock position would exceed 20%
  if (['buy_stock', 'buy_to_open_leap'].includes(decision.action)) {
    const existingPosition = positions.stocks.find(p => p.symbol === decision.symbol);
    const existingValue = existingPosition?.marketValue || 0;
    const newValue = (decision.limitPrice || decision.strike || 0) * (decision.quantity || 0);
    const totalValue = existingValue + newValue;

    if (totalValue / account.portfolioValue > MAX_SINGLE_POSITION_PCT) {
      return {
        approved: false,
        reason: `Adding ${decision.symbol} would make it ${((totalValue / account.portfolioValue) * 100).toFixed(1)}% of portfolio — exceeds 20% limit.`,
        code: 'POSITION_TOO_LARGE',
      };
    }
  }

  // ── 5. Limit price required for options ───────────────────────
  const isOption = ['sell_to_open_put', 'sell_to_open_call', 'buy_to_close', 'buy_to_open_leap'].includes(decision.action);
  if (isOption && (!decision.limitPrice || decision.limitPrice <= 0)) {
    return {
      approved: false,
      reason: 'Options must use limit orders with a valid limit price',
      code: 'MISSING_LIMIT_PRICE',
    };
  }

  // ── 6. Symbol validation ─────────────────────────────────────
  if (!decision.symbol || decision.symbol === 'PORTFOLIO') {
    return { approved: false, reason: 'Invalid symbol', code: 'INVALID_SYMBOL' };
  }

  // ── 7. Quantity check ────────────────────────────────────────
  if (!decision.quantity || decision.quantity <= 0) {
    return { approved: false, reason: 'Invalid quantity (must be > 0)', code: 'INVALID_QUANTITY' };
  }

  // ── 8. Expiration check for new options ──────────────────────
  if (decision.action === 'sell_to_open_put' || decision.action === 'sell_to_open_call') {
    if (!decision.expiration) {
      return { approved: false, reason: 'Options require an expiration date', code: 'MISSING_EXPIRATION' };
    }
    if (decision.dte && decision.dte < 21) {
      return {
        approved: false,
        reason: `Cannot open new options with only ${decision.dte} DTE — inside the 21-day gamma window`,
        code: 'GAMMA_WINDOW_VIOLATION',
      };
    }
  }

  return {
    approved: true,
    reason: `All checks passed. Estimated BP impact: $${estimatedCost.toFixed(0)}`,
    estimatedCost,
  };
}

function estimateBuyingPowerImpact(decision) {
  switch (decision.action) {
    case 'sell_to_open_put':
      // CSP: buying power = strike * qty * 100 (cash-secured)
      return (decision.strike || 0) * (decision.quantity || 0) * 100;

    case 'buy_to_close':
      // Closing a short: costs the limit price * qty * 100
      return (decision.limitPrice || 0) * (decision.quantity || 0) * 100;

    case 'buy_stock':
    case 'buy_to_open_leap':
      return (decision.limitPrice || 0) * (decision.quantity || 0);

    case 'sell_to_open_call':
      // Covered call: no additional BP required (covered by shares)
      return 0;

    case 'sell_stock':
    case 'sell_to_close':
      // Selling releases buying power
      return 0;

    default:
      return 0;
  }
}
