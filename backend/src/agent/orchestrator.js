// backend/src/agent/orchestrator.js
import { buildPortfolioSnapshot } from './portfolioSnapshot.js';
import { buildMarketContext } from './marketContext.js';
import { evaluateAllOpenOptions } from './optionMonitor.js';
import { buildScreeningUniverse } from './universeScreener.js';
import { getAgentDecisions } from './claudeDecisionEngine.js';
import { validateDecisions } from './decisionValidator.js';
import { executeDecisions } from './tradeExecutor.js';
import { getAlpacaClient } from '../alpaca/client.js';
import keystore from '../keystore/keystore.js';
import getDb from '../db/schema.js';
import logger from '../utils/logger.js';

export async function runAgentCycle(environment = 'paper') {
  const runStart = Date.now();
  const db = getDb();

  logger.info(`\n${'═'.repeat(60)}`);
  logger.info(`AGENT CYCLE START — ${new Date().toISOString()}`);
  logger.info(`Environment: ${environment.toUpperCase()}`);
  logger.info(`${'═'.repeat(60)}\n`);

  if (!keystore.hasCredentials(environment)) {
    const msg = `No ${environment} credentials found. Add via Settings.`;
    logger.error(msg);
    return { success: false, error: msg };
  }

  if (!process.env.ANTHROPIC_API_KEY) {
    const msg = 'ANTHROPIC_API_KEY not set.';
    logger.error(msg);
    return { success: false, error: msg };
  }

  const alpaca = getAlpacaClient(environment);
  let clockData;
  try {
    clockData = await alpaca.getClock();
    if (!clockData.is_open) {
      logger.warn(`Market is closed. Next open: ${clockData.next_open}`);
      return { success: false, error: 'Market closed', nextOpen: clockData.next_open };
    }
  } catch (err) {
    logger.error(`Clock check failed: ${err.message}`);
    return { success: false, error: err.message };
  }

  let snapshot, marketContext, optionEvaluations, screeningUniverse, agentResult, validatedDecisions, executionResult;

  try {
    logger.info('[1/7] Building portfolio snapshot...');
    snapshot = await buildPortfolioSnapshot(environment);
    logger.info(`  → $${snapshot.account.portfolioValue.toFixed(2)} | $${snapshot.account.cash.toFixed(2)} cash | ${snapshot.positions.stocks.length} stocks | ${snapshot.positions.options.length} options`);

    logger.info('[2/7] Fetching market context...');
    marketContext = await buildMarketContext(snapshot, environment);
    logger.info(`  → ${Object.keys(marketContext.stocks).length} symbols | ${Object.keys(marketContext.options).length} options chains`);

    logger.info('[3/7] Evaluating open options...');
    optionEvaluations = evaluateAllOpenOptions(snapshot, marketContext);
    logger.info(`  → ${optionEvaluations.evaluations.length} open options | ${optionEvaluations.urgentCount} urgent`);

    logger.info('[4/7] Screening universe for new candidates...');
    screeningUniverse = await buildScreeningUniverse(environment);
    logger.info(`  → Screened ${screeningUniverse.totalScreened} securities | ${screeningUniverse.topCandidates.length} top candidates`);

    logger.info('[5/7] Consulting Claude AI...');
    agentResult = await getAgentDecisions({ snapshot, marketContext, optionEvaluations, screeningUniverse });
    logger.info(`  → ${agentResult.decisions.length} decision(s) | ${agentResult.inputTokens} in / ${agentResult.outputTokens} out tokens`);
    for (const d of agentResult.decisions) {
      logger.info(`    [${d.priority?.toUpperCase()}] ${d.action} ${d.symbol} — ${d.strategy}`);
    }

    logger.info('[6/7] Validating decisions...');
    validatedDecisions = validateDecisions(agentResult.decisions, snapshot);
    const approvedCount = validatedDecisions.filter(d => !d.skip && d.action !== 'hold').length;
    const blockedCount  = validatedDecisions.filter(d => d.skip).length;
    logger.info(`  → ${approvedCount} approved | ${blockedCount} blocked`);

    logger.info('[7/7] Executing trades...');
    executionResult = await executeDecisions(validatedDecisions, snapshot, environment);
    logger.info(`  → ${executionResult.tradesExecuted} executed | ${executionResult.tradesSkipped} skipped`);

  } catch (err) {
    logger.error(`Agent cycle failed: ${err.message}\n${err.stack}`);
    db.prepare(`
      INSERT INTO agent_decisions (portfolio_value, cash_available, decisions_json, trades_executed, trades_skipped, error, duration_ms)
      VALUES (?, ?, ?, 0, 0, ?, ?)
    `).run(snapshot?.account?.portfolioValue || 0, snapshot?.account?.cash || 0, '[]', err.message, Date.now() - runStart);
    return { success: false, error: err.message };
  }

  // ── Count watchlist changes ───────────────────────────────────
  const watchlistAdds    = agentResult.decisions.filter(d => d.action === 'add_to_watchlist').length;
  const watchlistRemoves = agentResult.decisions.filter(d => d.action === 'remove_from_watchlist').length;

  // ── Log the cycle ─────────────────────────────────────────────
  const duration = Date.now() - runStart;
  const decisionsJson = JSON.stringify(agentResult.decisions.map(d => ({
    action:           d.action,
    symbol:           d.symbol,
    strategy:         d.strategy,
    quantity:         d.quantity,
    limitPrice:       d.limitPrice,
    rationale:        d.rationale,
    sizing_rationale: d.sizingRationale,
    tax_rationale:    d.taxRationale,
    strike:           d.strike,
    expiration:       d.expiration,
    dte:              d.dte,
    priority:         d.priority,
    approved:         !validatedDecisions.find(v => v.action === d.action && v.symbol === d.symbol)?.skip,
  })));

  db.prepare(`
    INSERT INTO agent_decisions (
      portfolio_value, cash_available, market_summary,
      decisions_json, trades_executed, trades_skipped,
      screening_summary, watchlist_adds, watchlist_removes, duration_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    snapshot.account.portfolioValue,
    snapshot.account.cash,
    `${Object.keys(marketContext.stocks).length} symbols. Screened ${screeningUniverse.totalScreened} candidates.`,
    decisionsJson,
    executionResult.tradesExecuted,
    executionResult.tradesSkipped,
    screeningUniverse.screeningSummary,
    watchlistAdds,
    watchlistRemoves,
    duration,
  );

  logger.info(`\n${'─'.repeat(60)}`);
  logger.info(`AGENT CYCLE COMPLETE in ${(duration / 1000).toFixed(1)}s`);
  logger.info(`Trades: ${executionResult.tradesExecuted} executed | Watchlist: +${watchlistAdds} / -${watchlistRemoves}`);
  logger.info(`${'═'.repeat(60)}\n`);

  return {
    success: true,
    duration,
    tradesExecuted:  executionResult.tradesExecuted,
    tradesSkipped:   executionResult.tradesSkipped,
    watchlistAdds,
    watchlistRemoves,
    decisions:       agentResult.decisions,
  };
}
