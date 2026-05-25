// backend/src/strategies/optionRules.js
// Core option management rules:
//   1. Close at 50% of max profit
//   2. Close at 100% loss (2x original credit)
//   3. Manage at 21 DTE (roll or close)
//   4. Dividend trap prevention
//   5. New positions target 30-45 DTE, 0.25-0.30 delta

import { differenceInCalendarDays, parseISO, isAfter, isBefore, addDays } from 'date-fns';
import logger from '../utils/logger.js';

// ============================================================
// POSITION EVALUATION
// Returns an action recommendation for an open short option
// ============================================================

export function evaluateShortOption(position, currentMark) {
  const {
    original_credit,
    expiration,
    option_type,
    strike,
    wheel_stage,
    symbol,
    underlying_symbol,
    ex_div_date,
    dividend_amount,
  } = position;

  const dte = differenceInCalendarDays(parseISO(expiration), new Date());
  const credit = parseFloat(original_credit);
  const mark = parseFloat(currentMark);

  const targetClose = credit * 0.50;   // Close when worth 50% of original (profit)
  const stopLoss = credit * 2.00;      // Close when worth 200% (100% loss on credit)

  const actions = [];
  let primaryAction = null;
  const reasons = [];

  // ── 1. 50% Profit Target ───────────────────────────────────
  if (mark <= targetClose) {
    primaryAction = 'close_profit';
    reasons.push(
      `Current mark (${mark.toFixed(2)}) is at or below 50% of original credit (${credit.toFixed(2)}). ` +
      `Taking profit — locked in ${((credit - mark) / credit * 100).toFixed(0)}% of max gain.`
    );
  }

  // ── 2. 50% Loss Stop ───────────────────────────────────────
  else if (mark >= stopLoss) {
    // For CSPs on wheel securities, we're OK with assignment — only force-close calls
    if (wheel_stage === 'csp') {
      primaryAction = 'accept_assignment';
      reasons.push(
        `CSP has moved against us (mark ${mark.toFixed(2)} vs stop ${stopLoss.toFixed(2)}). ` +
        `Rather than closing at a loss, accepting potential assignment and moving to ` +
        `covered call stage of the wheel. Strike (${strike}) becomes our cost basis entry.`
      );
    } else {
      primaryAction = 'close_loss';
      reasons.push(
        `Option mark (${mark.toFixed(2)}) hit 2x original credit (${credit.toFixed(2)}). ` +
        `Closing to prevent further loss. This is a 100% loss on premium received.`
      );
    }
  }

  // ── 3. 21-DTE Management ──────────────────────────────────
  else if (dte <= 21) {
    primaryAction = 'manage_21dte';
    reasons.push(
      `${dte} DTE — inside the 21-day gamma risk window. ` +
      `Gamma accelerates rapidly here. Evaluating roll to next cycle (30-45 DTE) ` +
      `or close if remaining premium doesn't justify the risk.`
    );
  }

  // ── 4. All Clear ──────────────────────────────────────────
  else {
    primaryAction = 'hold';
    reasons.push(
      `Position healthy: ${dte} DTE, mark at ${mark.toFixed(2)} vs credit ${credit.toFixed(2)} ` +
      `(${((mark / credit) * 100).toFixed(0)}% of original value remaining). ` +
      `Profit target: ${targetClose.toFixed(2)}. Stop: ${stopLoss.toFixed(2)}.`
    );
  }

  // ── 5. Dividend Trap Check ────────────────────────────────
  const divWarning = checkDividendTrap({ expiration, ex_div_date, dividend_amount, strike, currentMark, option_type });
  if (divWarning) {
    actions.push({ type: 'dividend_warning', ...divWarning });
    if (option_type === 'call' && divWarning.severity === 'critical') {
      primaryAction = 'close_dividend_trap';
      reasons.unshift(divWarning.reason);
    }
  }

  return {
    symbol,
    underlying: underlying_symbol,
    dte,
    currentMark: mark,
    originalCredit: credit,
    profitTarget: targetClose,
    stopLoss,
    pctOfCredit: ((mark / credit) * 100).toFixed(1),
    pnlPct: (((credit - mark) / credit) * 100).toFixed(1),
    action: primaryAction,
    reason: reasons.join(' '),
    dividendWarning: divWarning,
  };
}

// ============================================================
// DIVIDEND TRAP PREVENTION
// If a short call is deep ITM with ex-div approaching, 
// the holder may exercise early to capture the dividend,
// leaving us assigned with a loss.
// ============================================================

export function checkDividendTrap({ expiration, ex_div_date, dividend_amount, strike, currentMark, option_type }) {
  if (option_type !== 'call' || !ex_div_date || !dividend_amount) return null;

  const exDiv = parseISO(ex_div_date);
  const exp = parseISO(expiration);
  const today = new Date();
  const daysToExDiv = differenceInCalendarDays(exDiv, today);

  // Only relevant if ex-div is before expiration
  if (!isBefore(exDiv, exp)) return null;

  // Trap condition: dividend > time value remaining in the call
  // Time value = mark - intrinsic value
  // Intrinsic value for call = max(0, stock_price - strike)
  // If we don't have stock price directly, use mark as proxy for near-the-money
  const timeValue = parseFloat(currentMark);
  const div = parseFloat(dividend_amount);

  if (daysToExDiv <= 5 && div > timeValue) {
    return {
      severity: 'critical',
      daysToExDiv,
      dividendAmount: div,
      timeValueRemaining: timeValue,
      reason: `DIVIDEND TRAP RISK: Ex-div in ${daysToExDiv} days ($${div.toFixed(2)} dividend). ` +
        `Time value (${timeValue.toFixed(2)}) < dividend — early exercise risk is HIGH. ` +
        `Consider closing the call before ex-div to avoid forced assignment.`,
    };
  }

  if (daysToExDiv <= 10 && div > timeValue * 0.7) {
    return {
      severity: 'warning',
      daysToExDiv,
      dividendAmount: div,
      timeValueRemaining: timeValue,
      reason: `Dividend trap monitoring: Ex-div in ${daysToExDiv} days ($${div.toFixed(2)}). ` +
        `Watch time value vs dividend ratio closely. Will reassess daily.`,
    };
  }

  return null;
}

// ============================================================
// NEW POSITION SELECTION CRITERIA
// ============================================================

export function scoreOptionForOpen({ dte, delta, bid, ask, iv, optionType, wheelStage }) {
  const scores = {};
  const issues = [];

  // DTE score: prefer 30-45 DTE
  if (dte >= 30 && dte <= 45) {
    scores.dte = 1.0;
  } else if (dte >= 25 && dte <= 50) {
    scores.dte = 0.7;
  } else if (dte < 21) {
    scores.dte = 0;
    issues.push(`DTE ${dte} is inside 21-day gamma window — do not open new positions here`);
  } else {
    scores.dte = 0.4;
  }

  // Delta score: prefer 0.25-0.30 for CSPs and CCs
  const absDelta = Math.abs(delta || 0);
  if (absDelta >= 0.25 && absDelta <= 0.30) {
    scores.delta = 1.0;
  } else if (absDelta >= 0.20 && absDelta <= 0.35) {
    scores.delta = 0.7;
  } else if (absDelta > 0.40) {
    scores.delta = 0.3;
    issues.push(`Delta ${absDelta.toFixed(2)} is high — more risk of assignment/loss`);
  } else {
    scores.delta = 0.5;
  }

  // Spread quality: prefer tight bid-ask spreads
  const spread = (ask - bid) / ask;
  if (spread < 0.05) scores.spread = 1.0;
  else if (spread < 0.10) scores.spread = 0.7;
  else if (spread < 0.20) scores.spread = 0.4;
  else {
    scores.spread = 0.1;
    issues.push(`Wide bid-ask spread (${(spread * 100).toFixed(1)}%) — poor liquidity`);
  }

  // IV: prefer selling in elevated IV environments
  if (iv >= 0.30) scores.iv = 1.0;
  else if (iv >= 0.20) scores.iv = 0.7;
  else {
    scores.iv = 0.4;
    issues.push(`IV ${(iv * 100).toFixed(0)}% is low — premium may not justify the risk`);
  }

  const totalScore = (scores.dte * 0.35 + scores.delta * 0.30 + scores.spread * 0.20 + scores.iv * 0.15);

  return {
    score: totalScore,
    scores,
    issues,
    isEligible: scores.dte > 0 && issues.filter(i => i.includes('gamma window')).length === 0,
    recommendation: totalScore >= 0.70 ? 'strong' : totalScore >= 0.50 ? 'acceptable' : 'weak',
  };
}

// ============================================================
// ROLL EVALUATION
// Determines whether to roll or close at 21 DTE
// ============================================================

export function shouldRoll({ dte, remainingCredit, originalCredit, nextExpirationDTE, nextCredit }) {
  const creditRetained = remainingCredit / originalCredit;
  
  // If we've kept most of the credit already, just close
  if (creditRetained <= 0.35) {
    return {
      action: 'close',
      reason: `Already captured ${((1 - creditRetained) * 100).toFixed(0)}% of credit. ` +
        `Closing rather than rolling — not worth the additional risk for small remaining gain.`
    };
  }

  // If next expiry doesn't offer meaningful additional credit, close
  if (nextCredit && nextCredit < originalCredit * 0.20) {
    return {
      action: 'close',
      reason: `Next expiration (${nextExpirationDTE} DTE) only offers ${nextCredit.toFixed(2)} in credit. ` +
        `Not worth rolling — will redeploy capital into a fresh position.`
    };
  }

  return {
    action: 'roll',
    reason: `${dte} DTE with ${(creditRetained * 100).toFixed(0)}% of credit remaining. ` +
      `Rolling to next cycle (${nextExpirationDTE} DTE) for additional ${nextCredit?.toFixed(2) || 'TBD'} in credit. ` +
      `Maintains position while avoiding gamma risk.`
  };
}

export default { evaluateShortOption, checkDividendTrap, scoreOptionForOpen, shouldRoll };
