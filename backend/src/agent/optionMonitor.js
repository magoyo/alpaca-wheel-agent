// backend/src/agent/optionMonitor.js
// Pre-processes all open short option positions BEFORE sending to Claude.
// Applies the mechanical rules (50%/21-DTE/div-trap) and attaches
// recommended actions that Claude can override with its own reasoning.

import { evaluateShortOption, checkDividendTrap } from '../strategies/optionRules.js';
import getDb from '../db/schema.js';
import logger from '../utils/logger.js';

export function evaluateAllOpenOptions(snapshot, marketContext) {
  const db = getDb();
  const evaluations = [];

  // Pull all open option management records
  const openOptions = db.prepare(`
    SELECT * FROM option_management WHERE status = 'open'
    ORDER BY expiration ASC
  `).all();

  logger.info(`Option monitor: evaluating ${openOptions.length} open short option(s)`);

  for (const opt of openOptions) {
    // Get current mark from market context
    const marks = marketContext.openOptionMarks || {};

    // Try to find mark by OCC symbol or by position match
    let currentMark = null;
    let greeks = {};

    // Match by underlying + type + strike + expiry
    for (const [occSym, markData] of Object.entries(marks)) {
      if (markData.mark !== null) {
        const isSameUnderlying = occSym.includes(opt.underlying_symbol?.padEnd(6) || '');
        if (isSameUnderlying) {
          currentMark = markData.mark;
          greeks = {
            delta: markData.delta,
            theta: markData.theta,
            iv:    markData.iv,
          };
          break;
        }
      }
    }

    // Fall back to snapshot position P&L if no mark available
    if (currentMark === null) {
      const matchedPosition = snapshot.positions.options.find(p =>
        p.underlying === opt.underlying_symbol &&
        p.optionType === opt.option_type
      );
      if (matchedPosition) {
        // Reconstruct approximate mark from unrealized P&L
        currentMark = opt.original_credit + (matchedPosition.unrealizedPnl / 100);
        currentMark = Math.max(0.01, currentMark);
      }
    }

    if (currentMark === null) {
      logger.warn(`Option monitor: no mark available for ${opt.symbol} — skipping evaluation`);
      continue;
    }

    // Run the mechanical evaluation
    const evaluation = evaluateShortOption({
      symbol: opt.symbol,
      original_credit: opt.original_credit,
      expiration: opt.expiration,
      option_type: opt.option_type,
      strike: opt.strike,
      wheel_stage: opt.wheel_stage,
      underlying_symbol: opt.underlying_symbol,
      ex_div_date: opt.ex_div_date,
      dividend_amount: opt.dividend_amount,
    }, currentMark);

    // Get underlying stock price for context
    const stockPrice = marketContext.stocks[opt.underlying_symbol]?.price || null;

    // Check moneyness
    let moneyness = 'unknown';
    if (stockPrice && opt.strike) {
      const diff = ((stockPrice - opt.strike) / opt.strike) * 100;
      if (opt.option_type === 'put') {
        moneyness = stockPrice < opt.strike ? `ITM by ${Math.abs(diff).toFixed(1)}%` : `OTM by ${diff.toFixed(1)}%`;
      } else {
        moneyness = stockPrice > opt.strike ? `ITM by ${diff.toFixed(1)}%` : `OTM by ${Math.abs(diff).toFixed(1)}%`;
      }
    }

    evaluations.push({
      managementId: opt.id,
      occSymbol:    opt.symbol,
      underlying:   opt.underlying_symbol,
      optionType:   opt.option_type,
      strike:       opt.strike,
      expiration:   opt.expiration,
      dte:          evaluation.dte,
      wheelStage:   opt.wheel_stage,

      // P&L metrics
      originalCredit: opt.original_credit,
      currentMark,
      profitTarget:   opt.target_close_price,
      stopPrice:      opt.stop_price,
      pnlPct:         evaluation.pnlPct,
      pctOfCredit:    evaluation.pctOfCredit,
      moneyness,

      // Greeks
      ...greeks,

      // Dividend context
      exDivDate:      opt.ex_div_date,
      dividendAmount: opt.dividend_amount,
      dividendWarning: evaluation.dividendWarning,

      // Mechanical recommendation
      recommendedAction: evaluation.action,
      mechanicalReason:  evaluation.reason,

      // Urgency flag (agent should prioritize these)
      isUrgent: ['close_profit', 'close_loss', 'close_dividend_trap'].includes(evaluation.action),
      requiresManagement: evaluation.action !== 'hold',
    });
  }

  // Sort: urgent first, then by DTE ascending
  evaluations.sort((a, b) => {
    if (a.isUrgent && !b.isUrgent) return -1;
    if (!a.isUrgent && b.isUrgent) return 1;
    return (a.dte || 999) - (b.dte || 999);
  });

  const urgentCount = evaluations.filter(e => e.isUrgent).length;
  const managementCount = evaluations.filter(e => e.requiresManagement).length;

  logger.info(`Option monitor: ${urgentCount} urgent, ${managementCount} requiring management`);

  return {
    evaluations,
    urgentCount,
    managementCount,
    summary: evaluations.map(e =>
      `${e.underlying} ${e.optionType?.toUpperCase()} $${e.strike} ${e.expiration} ` +
      `(${e.dte}DTE, mark=${e.currentMark?.toFixed(2)}, ${e.pnlPct}% P&L) → ${e.recommendedAction}`
    ).join('\n'),
  };
}
