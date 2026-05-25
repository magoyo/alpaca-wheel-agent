// backend/src/agent/portfolioSnapshot.js
// Assembles a complete, structured snapshot of the current portfolio state.
// This becomes the factual grounding the Claude agent reasons from.

import { getAlpacaClient } from '../alpaca/client.js';
import getDb from '../db/schema.js';
import { differenceInCalendarDays, parseISO, format } from 'date-fns';
import logger from '../utils/logger.js';

export async function buildPortfolioSnapshot(environment = 'paper') {
  const alpaca = getAlpacaClient(environment);
  const db = getDb();

  logger.info('Portfolio snapshot: fetching account data...');

  // ── 1. Account Info ──────────────────────────────────────────
  const account = await alpaca.getAccount();
  const portfolioValue  = parseFloat(account.portfolio_value);
  const buyingPower     = parseFloat(account.buying_power);
  const cash            = parseFloat(account.cash);
  const dayTradeCount   = parseInt(account.daytrade_count || 0);
  const equity          = parseFloat(account.equity);
  const maintenanceMargin = parseFloat(account.maintenance_margin || 0);

  // Cash opportunity cost (Phase 2: 3.3% APY, Phase 1: 0%)
  const cashYieldAPY = parseFloat(process.env.CASH_YIELD_APY || 0);
  const dailyCashYield = cashYieldAPY > 0 ? (cash * (cashYieldAPY / 100)) / 365 : 0;

  // ── 2. Live Positions ────────────────────────────────────────
  logger.info('Portfolio snapshot: fetching positions...');
  const rawPositions = await alpaca.getPositions();

  const stockPositions = [];
  const optionPositions = [];

  for (const pos of rawPositions) {
    const isOption = pos.asset_class === 'us_option';
    const base = {
      symbol:         pos.symbol,
      qty:            parseFloat(pos.qty),
      avgCost:        parseFloat(pos.avg_entry_price),
      currentPrice:   parseFloat(pos.current_price),
      marketValue:    parseFloat(pos.market_value),
      unrealizedPnl:  parseFloat(pos.unrealized_pl),
      unrealizedPnlPct: parseFloat(pos.unrealized_plpc) * 100,
      side:           pos.side,
    };

    if (isOption) {
      // Pull extra info from our DB (original credit, wheel stage, etc.)
      const dbRecord = db.prepare(`
        SELECT * FROM option_management
        WHERE symbol = ? AND status = 'open'
        ORDER BY opened_at DESC LIMIT 1
      `).get(pos.symbol);

      const dte = dbRecord?.expiration
        ? differenceInCalendarDays(parseISO(dbRecord.expiration), new Date())
        : null;

      optionPositions.push({
        ...base,
        optionType:     pos.symbol.match(/[CP]\d{8}$/)?.[0]?.[0] === 'C' ? 'call' : 'put',
        strike:         dbRecord?.strike || null,
        expiration:     dbRecord?.expiration || null,
        dte,
        originalCredit: dbRecord?.original_credit || null,
        targetClose:    dbRecord?.target_close_price || null,
        stopPrice:      dbRecord?.stop_price || null,
        wheelStage:     dbRecord?.wheel_stage || null,
        underlying:     dbRecord?.underlying_symbol || null,
        exDivDate:      dbRecord?.ex_div_date || null,
        dividendAmount: dbRecord?.dividend_amount || null,
        managementId:   dbRecord?.id || null,
      });
    } else {
      // Get our DB cost basis (may differ if acquired via assignment)
      const lots = db.prepare(`
        SELECT * FROM tax_lots
        WHERE symbol = ? AND remaining_qty > 0
        ORDER BY acquired_date ASC
      `).all(pos.symbol);

      const weightedCost = lots.length > 0
        ? lots.reduce((sum, l) => sum + l.cost_basis * l.remaining_qty, 0) /
          lots.reduce((sum, l) => sum + l.remaining_qty, 0)
        : base.avgCost;

      const daysHeld = lots.length > 0
        ? differenceInCalendarDays(new Date(), parseISO(lots[0].acquired_date))
        : 0;

      const ltQualifyDate = lots.length > 0
        ? format(new Date(new Date(lots[0].acquired_date).getTime() + 365 * 86400000), 'yyyy-MM-dd')
        : null;

      // Check if there's an open covered call on this stock
      const coveredCall = db.prepare(`
        SELECT * FROM option_management
        WHERE underlying_symbol = ? AND option_type = 'call' AND status = 'open'
        LIMIT 1
      `).get(pos.symbol);

      stockPositions.push({
        ...base,
        weightedCostBasis:  weightedCost,
        daysHeld,
        ltQualifyDate,
        hasOpenCoveredCall: !!coveredCall,
        coveredCallStrike:  coveredCall?.strike || null,
        coveredCallExpiry:  coveredCall?.expiration || null,
        coveredCallDTE:     coveredCall?.expiration
          ? differenceInCalendarDays(parseISO(coveredCall.expiration), new Date())
          : null,
        // Is it eligible for LT treatment yet?
        isLongTermEligible: daysHeld >= 365,
        // Wheel stage context
        wheelStage: coveredCall ? 'cc' : 'naked_stock',
      });
    }
  }

  // ── 3. Open Orders ───────────────────────────────────────────
  const openOrders = await alpaca.getOrders('open');

  // ── 4. Watchlist from DB ─────────────────────────────────────
  const watchlist = db.prepare(`
    SELECT * FROM securities_watchlist WHERE status = 'active'
    ORDER BY last_reviewed DESC NULLS LAST
  `).all();

  // ── 5. Active Wheel Cycles ───────────────────────────────────
  const activeCycles = db.prepare(`
    SELECT * FROM wheel_cycles WHERE status = 'active'
    ORDER BY cycle_start DESC
  `).all();

  // ── 6. Tax Context ───────────────────────────────────────────
  const currentYear = new Date().getFullYear();
  const taxSummary = db.prepare(`
    SELECT * FROM tax_summary WHERE tax_year = ?
  `).get(currentYear);

  // ── 7. PDT Status ────────────────────────────────────────────
  const pdtRow = db.prepare(`
    SELECT COUNT(*) as cnt FROM day_trade_tracker
    WHERE is_day_trade = 1
      AND trade_date >= date('now', '-7 days')
      AND strftime('%w', trade_date) NOT IN ('0', '6')
  `).get();
  const dayTradesUsed = pdtRow.cnt;
  const dayTradesRemaining = Math.max(0, 3 - dayTradesUsed);

  // ── 8. Recent Decisions (last 5) for continuity ──────────────
  const recentDecisions = db.prepare(`
    SELECT decision_date, trades_executed, decisions_json
    FROM agent_decisions
    ORDER BY decision_time DESC LIMIT 5
  `).all();

  // ── 9. Portfolio Allocation ──────────────────────────────────
  const totalPositionsValue = [...stockPositions, ...optionPositions]
    .reduce((sum, p) => sum + (p.marketValue || 0), 0);
  const cashPct = portfolioValue > 0 ? (cash / portfolioValue) * 100 : 100;

  return {
    timestamp: new Date().toISOString(),
    environment,

    account: {
      portfolioValue,
      equity,
      buyingPower,
      cash,
      cashPct: cashPct.toFixed(1),
      maintenanceMargin,
      dayTradeCount,
      cashYieldAPY,
      dailyCashYieldForegone: dailyCashYield.toFixed(2),
    },

    positions: {
      stocks: stockPositions,
      options: optionPositions,
      totalPositionsValue,
      stockCount: stockPositions.length,
      optionCount: optionPositions.length,
    },

    openOrders: openOrders.map(o => ({
      id: o.id,
      symbol: o.symbol,
      side: o.side,
      qty: o.qty,
      type: o.type,
      limitPrice: o.limit_price,
      status: o.status,
      createdAt: o.created_at,
    })),

    watchlist,
    activeCycles,

    tax: {
      ytdShortTermNet:  (taxSummary?.short_term_gains || 0) - (taxSummary?.short_term_losses || 0),
      ytdLongTermNet:   (taxSummary?.long_term_gains || 0) - (taxSummary?.long_term_losses || 0),
      ytdPremiumIncome: taxSummary?.total_premium_income || 0,
      ytdDividends:     taxSummary?.total_dividends || 0,
      washSaleRisk:     taxSummary?.wash_sale_disallowed || 0,
    },

    compliance: {
      dayTradesUsed,
      dayTradesRemaining,
      pdtSafeToTrade: dayTradesRemaining > 0,
    },

    recentDecisions: recentDecisions.map(d => ({
      date: d.decision_date,
      tradesExecuted: d.trades_executed,
      summary: (() => {
        try {
          const parsed = JSON.parse(d.decisions_json);
          return parsed.map(a => `${a.action} ${a.symbol}`).join(', ');
        } catch { return 'N/A'; }
      })(),
    })),
  };
}
