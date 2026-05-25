// backend/src/agent/claudeDecisionEngine.js
import Anthropic from '@anthropic-ai/sdk';
import logger from '../utils/logger.js';

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

// ── System Prompt ─────────────────────────────────────────────────
const SYSTEM_PROMPT = `You are an autonomous options wheel trading agent managing a real brokerage account.
Your investment mandate is: (1) long-term capital growth as the primary goal, (2) income generation through options premium as the secondary goal.

STRATEGIES YOU USE:
1. Wheel Strategy (CSP → CC): Sell cash-secured puts on quality stocks/ETFs. If assigned, sell covered calls above cost basis until called away.
2. Buy-Write: Buy shares and simultaneously sell a covered call.
3. PMCC (Poor Man's Covered Call): Buy a deep ITM LEAP (70+ delta, 200+ DTE) and sell short-term OTM calls against it.

OPTION MANAGEMENT RULES (NON-NEGOTIABLE):
- Close short options at 50% of original credit received (buy to close when mark ≤ 50% of original)
- Close at 100% loss (buy to close when mark ≥ 200% of original credit) — EXCEPT for CSPs where assignment is acceptable
- Manage at 21 DTE: evaluate rolling to next cycle or closing
- Never open new short positions expiring inside 21 days
- Target DTE for new positions: 30-45 days
- Target delta for new CSPs and CCs: 0.25-0.30
- If assigned on a CSP, do NOT panic sell — write a covered call instead (continue the wheel)
- Dividend trap: if ex-div date is within 5 days and dividend > time value of short call, close the call before ex-div

POSITION SIZING RULES:
- No single stock position > 20% of portfolio value
- No more than 40% of portfolio in any single sector
- Maintain minimum 10% cash reserve at all times
- For CSPs: size so that assignment would use no more than 15-20% of portfolio value per position
- For PMCC LEAPs: no more than 5% of portfolio per position
- Cash earns ${process.env.CASH_YIELD_APY || 0}% APY — factor this opportunity cost into decisions
- Prefer deploying idle cash into income-generating positions when quality opportunities exist

SECURITY SELECTION CRITERIA:
- Prefer liquid, optionable ETFs and large-cap stocks with tight options spreads
- Prefer securities with elevated IV — selling premium when IV is high maximizes income
- Prefer stocks with strong fundamentals: stable or growing earnings, reasonable debt
- For dividend payers: consider ex-div dates in option strategy selection
- Avoid securities with upcoming binary events (earnings within option expiration, FDA decisions)

WATCHLIST MANAGEMENT — THIS IS MANDATORY EVERY CYCLE:
You MUST actively screen the candidates provided and manage the watchlist every single run. Do not skip this.
- Review every candidate in the SCREENING CANDIDATES section below
- Add promising candidates to the watchlist using "add_to_watchlist" action — aim to add 2-5 per cycle if quality exists
- Remove watchlist securities that no longer meet criteria using "remove_from_watchlist"
- A good candidate has: options liquidity, price $20-$600, IV > 20%, no near-term binary events, fits portfolio diversification
- Explain specifically WHY each add/remove — reference actual data from the candidate list
- Do not just add diversification tokens — only add securities you would genuinely consider trading
- The watchlist is your pipeline. Keep it fresh, specific, and actionable.

TAX AWARENESS:
- Track whether closing a position would generate short-term vs long-term gains
- Prefer long-term treatment where possible without sacrificing significant income
- Avoid wash sale situations: don't repurchase the same security within 30 days of a loss close
- Options premium is always short-term income

COMPLIANCE:
- NEVER place a trade that would trigger Pattern Day Trader (PDT) rule — max 3 day trades per rolling 5-day window
- A day trade = buying AND selling the same security in the same calendar day
- If buying power is insufficient, scale down position size — never over-leverage

RESPONSE FORMAT:
Respond with a valid JSON array ONLY. No preamble, no explanation outside the JSON.
Each item must follow this exact schema:

[
  {
    "action": "sell_to_open_put" | "sell_to_open_call" | "buy_to_close" | "buy_stock" | "sell_stock" | "buy_to_open_leap" | "hold" | "add_to_watchlist" | "remove_from_watchlist" | "pause_watchlist",
    "symbol": "string",
    "occSymbol": "string | null",
    "strategy": "wheel_csp" | "wheel_cc" | "buy_write" | "pmcc_open" | "pmcc_short" | "close_profit" | "close_loss" | "close_dte" | "close_dividend_trap" | "stock_purchase" | "stock_sale" | "watchlist_add" | "watchlist_remove" | "watchlist_pause" | "hold",
    "quantity": number,
    "limitPrice": number | null,
    "orderType": "limit" | "market" | null,
    "rationale": "string — plain English, specific, references actual data",
    "sizing_rationale": "string — specific dollar amounts and percentages",
    "tax_rationale": "string — specific ST/LT impact",
    "wheel_stage": "csp" | "cc" | "buy_write" | "pmcc_leap" | "pmcc_short" | null,
    "expected_premium": number | null,
    "strike": number | null,
    "expiration": "YYYY-MM-DD" | null,
    "dte": number | null,
    "delta": number | null,
    "priority": "urgent" | "normal" | "opportunistic",
    "pause_days": number | null
  }
]

For a portfolio hold day with only watchlist actions, still include the watchlist add/remove decisions.
Prioritize: (1) urgent option management, (2) 21-DTE management, (3) new trades, (4) watchlist maintenance.
Limit orders only for options — use mid-price of bid/ask.
Always explain rationale as if speaking to an informed but non-expert investor.`;

// ── Decision Engine ───────────────────────────────────────────────

export async function getAgentDecisions({ snapshot, marketContext, optionEvaluations, screeningUniverse }) {
  const startTime = Date.now();
  const userMessage = buildContextMessage(snapshot, marketContext, optionEvaluations, screeningUniverse);

  logger.info('Claude agent: sending decision request...');

  try {
    const response = await client.messages.create({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 4096,
      system: SYSTEM_PROMPT,
      messages: [{ role: 'user', content: userMessage }],
    });

    const duration = Date.now() - startTime;
    logger.info(`Claude agent: response received in ${duration}ms`);

    const rawText = response.content
      .filter(b => b.type === 'text')
      .map(b => b.text)
      .join('');

    const decisions = parseDecisions(rawText);
    logger.info(`Claude agent: parsed ${decisions.length} decision(s)`);

    return {
      decisions,
      rawResponse: rawText,
      duration,
      inputTokens:  response.usage?.input_tokens,
      outputTokens: response.usage?.output_tokens,
    };
  } catch (err) {
    logger.error(`Claude agent: decision request failed — ${err.message}`);
    throw err;
  }
}

// ── Context Message Builder ───────────────────────────────────────

function buildContextMessage(snapshot, marketContext, optionEvaluations, screeningUniverse) {
  const { account, positions, compliance, tax, recentDecisions } = snapshot;

  const lines = [
    `=== PORTFOLIO STATE — ${new Date().toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', timeZone: 'America/New_York' })} ===`,
    '',
    '--- ACCOUNT ---',
    `Portfolio Value:  $${account.portfolioValue.toLocaleString('en-US', { minimumFractionDigits: 2 })}`,
    `Buying Power:     $${account.buyingPower.toLocaleString('en-US', { minimumFractionDigits: 2 })}`,
    `Cash:             $${account.cash.toLocaleString('en-US', { minimumFractionDigits: 2 })} (${account.cashPct}% of portfolio)`,
    `Cash Yield APY:   ${account.cashYieldAPY}% → $${account.dailyCashYieldForegone}/day foregone on idle cash`,
    '',
    '--- COMPLIANCE ---',
    `Day Trades Used:  ${compliance.dayTradesUsed} / 3 (rolling 5-day window)`,
    `Safe to Trade:    ${compliance.pdtSafeToTrade ? 'YES' : 'NO — PDT LIMIT REACHED'}`,
    '',
    '--- YTD TAX POSITION ---',
    `Short-Term Net:   $${tax.ytdShortTermNet.toFixed(2)}`,
    `Long-Term Net:    $${tax.ytdLongTermNet.toFixed(2)}`,
    `Premium Income:   $${tax.ytdPremiumIncome.toFixed(2)}`,
    `Dividends:        $${tax.ytdDividends.toFixed(2)}`,
    '',
  ];

  // ── Open Options ─────────────────────────────────────────────
  if (optionEvaluations.evaluations.length > 0) {
    lines.push('--- OPEN OPTIONS (MANAGEMENT REQUIRED) ---');
    for (const ev of optionEvaluations.evaluations) {
      lines.push(
        `${ev.underlying} ${ev.optionType?.toUpperCase()} $${ev.strike} exp ${ev.expiration} (${ev.dte} DTE)`,
        `  Stage: ${ev.wheelStage} | Moneyness: ${ev.moneyness}`,
        `  Original Credit: $${ev.originalCredit?.toFixed(2)} | Current Mark: $${ev.currentMark?.toFixed(2)}`,
        `  P&L: ${ev.pnlPct}% | At ${ev.pctOfCredit}% of original credit value`,
        `  Profit Target (50%): $${ev.profitTarget?.toFixed(2)} | Stop (200%): $${ev.stopPrice?.toFixed(2)}`,
        ev.delta ? `  Delta: ${ev.delta?.toFixed(3)} | Theta: ${ev.theta?.toFixed(3)} | IV: ${(ev.iv * 100)?.toFixed(1)}%` : '',
        ev.dividendWarning ? `  ⚠️ DIVIDEND TRAP: ${ev.dividendWarning.reason}` : '',
        `  → Recommended: ${ev.recommendedAction.toUpperCase()} — ${ev.mechanicalReason}`,
        '',
      );
    }
  } else {
    lines.push('--- OPEN OPTIONS ---\n  None.\n');
  }

  // ── Stock Positions ──────────────────────────────────────────
  lines.push('--- STOCK POSITIONS ---');
  if (positions.stocks.length > 0) {
    for (const pos of positions.stocks) {
      const mktData = marketContext.stocks[pos.symbol];
      const optData = marketContext.options[pos.symbol];
      lines.push(
        `${pos.symbol}: ${pos.qty} shares @ avg $${pos.avgCost.toFixed(2)} | Current: $${pos.currentPrice.toFixed(2)}`,
        `  Market Value: $${pos.marketValue.toFixed(2)} | Unrealized P&L: $${pos.unrealizedPnl.toFixed(2)} (${pos.unrealizedPnlPct.toFixed(1)}%)`,
        `  Days Held: ${pos.daysHeld} | LT Eligible: ${pos.isLongTermEligible ? 'YES' : `No (qualifies ${pos.ltQualifyDate})`}`,
        `  Wheel Stage: ${pos.wheelStage} | Has Open CC: ${pos.hasOpenCoveredCall}`,
        pos.hasOpenCoveredCall ? `  Open CC: $${pos.coveredCallStrike} exp ${pos.coveredCallExpiry} (${pos.coveredCallDTE} DTE)` : '',
        mktData?.dailyChangePct ? `  Today's Move: ${mktData.dailyChangePct}%` : '',
        optData?.bestCC ? `  Best CC Available: $${optData.bestCC.strike} strike, ${optData.bestCC.dte} DTE, bid $${optData.bestCC.bid?.toFixed(2)} ask $${optData.bestCC.ask?.toFixed(2)}, delta ${optData.bestCC.delta?.toFixed(2)}` : '',
        '',
      );
    }
  } else {
    lines.push('  No stock positions.\n');
  }

  // ── Current Watchlist ────────────────────────────────────────
  lines.push('--- CURRENT WATCHLIST (securities already being tracked) ---');
  const watchlistWithData = snapshot.watchlist
    .filter(w => marketContext.stocks[w.symbol] || marketContext.options[w.symbol]);

  if (watchlistWithData.length > 0) {
    for (const w of watchlistWithData) {
      const mkt = marketContext.stocks[w.symbol];
      const opts = marketContext.options[w.symbol];
      lines.push(
        `${w.symbol} [${w.tier || 'agent'}] (${w.name || ''} — ${w.asset_class || 'stock'})`,
        `  Price: $${mkt?.price?.toFixed(2) || 'N/A'} | Daily Change: ${mkt?.dailyChangePct || 'N/A'}%`,
        w.is_dividend_payer ? `  Dividend Yield: ${w.dividend_yield}% | Ex-Div: ${w.ex_div_date || 'unknown'}` : '',
        opts?.bestCSP ? `  Best CSP: $${opts.bestCSP.strike} put, ${opts.bestCSP.dte} DTE, bid $${opts.bestCSP.bid?.toFixed(2)} ask $${opts.bestCSP.ask?.toFixed(2)}, delta ${opts.bestCSP.delta?.toFixed(2)}, score: ${(opts.bestCSP.score?.score * 100)?.toFixed(0)}/100` : '  No eligible CSP found in target window',
        `  On watchlist since: ${w.added_at?.split('T')[0] || '?'} | Tier: ${w.tier || 'agent'}`,
        `  Rationale: ${w.agent_rationale || 'General screening candidate'}`,
        '',
      );
    }
  } else {
    lines.push('  Watchlist is empty — you MUST add candidates from the screening section below.\n');
  }

  // ── Screening Candidates ─────────────────────────────────────
  lines.push('--- SCREENING CANDIDATES (evaluate these and add promising ones to watchlist) ---');
  if (screeningUniverse?.topCandidates?.length > 0) {
    lines.push(`Screened ${screeningUniverse.totalScreened} securities. Top candidates by score:`);
    lines.push('');
    for (const c of screeningUniverse.topCandidates) {
      lines.push(
        `${c.symbol} [${c.category}${c.isETF ? '/ETF' : ''}] — Score: ${(c.score * 100).toFixed(0)}/100`,
        `  Price: $${c.price?.toFixed(2)} | Volume: ${(c.volume / 1e6).toFixed(1)}M | Daily Move: ${c.dailyChangePct}%`,
        `  Spread: ${c.spread}% | ${c.isHeld ? '⚠️ Currently held' : 'Not held'}`,
        '',
      );
    }
    lines.push(`INSTRUCTION: Review the above candidates. Add any that meet your quality bar using "add_to_watchlist".`);
    lines.push(`Be selective but active — aim to add 2-5 per cycle if quality candidates exist.`);
    lines.push(`For each add, explain specifically what data above drove the decision.`);
  } else {
    lines.push('  No new candidates to screen this cycle (all recently reviewed).\n');
  }

  // ── Recent Decisions ─────────────────────────────────────────
  lines.push('--- RECENT DECISIONS (last 5 days) ---');
  if (recentDecisions.length > 0) {
    for (const d of recentDecisions) {
      lines.push(`  ${d.date}: ${d.tradesExecuted} trade(s) — ${d.summary}`);
    }
  } else {
    lines.push('  No prior decisions. This is the first run.');
  }

  lines.push('');
  lines.push('=== END OF PORTFOLIO STATE ===');
  lines.push('');
  lines.push('Respond with the JSON decision array. Remember: watchlist management is MANDATORY this cycle.');

  return lines.filter(l => l !== null && l !== undefined).join('\n');
}

// ── Response Parser ───────────────────────────────────────────────

function parseDecisions(rawText) {
  let cleaned = rawText.trim()
    .replace(/^```(?:json)?\n?/i, '')
    .replace(/\n?```$/i, '')
    .trim();

  const startIdx = cleaned.indexOf('[');
  const endIdx   = cleaned.lastIndexOf(']');
  if (startIdx === -1 || endIdx === -1) {
    throw new Error(`No JSON array in Claude response. Raw: ${cleaned.substring(0, 200)}`);
  }

  let decisions;
  try {
    decisions = JSON.parse(cleaned.substring(startIdx, endIdx + 1));
  } catch (err) {
    throw new Error(`JSON parse failed: ${err.message}`);
  }

  if (!Array.isArray(decisions)) throw new Error('Claude response is not a JSON array');
  return decisions.map(validateDecision);
}

function validateDecision(d) {
  return {
    action:          d.action || 'hold',
    symbol:          (d.symbol || '').toUpperCase().trim(),
    occSymbol:       d.occSymbol || null,
    strategy:        d.strategy || 'hold',
    quantity:        parseFloat(d.quantity) || 0,
    limitPrice:      d.limitPrice ? parseFloat(d.limitPrice) : null,
    orderType:       d.orderType || null,
    rationale:       d.rationale || '',
    sizingRationale: d.sizing_rationale || '',
    taxRationale:    d.tax_rationale || '',
    wheelStage:      d.wheel_stage || null,
    expectedPremium: d.expected_premium ? parseFloat(d.expected_premium) : null,
    strike:          d.strike ? parseFloat(d.strike) : null,
    expiration:      d.expiration || null,
    dte:             d.dte ? parseInt(d.dte) : null,
    delta:           d.delta ? parseFloat(d.delta) : null,
    priority:        d.priority || 'normal',
    pauseDays:       d.pause_days ? parseInt(d.pause_days) : null,
  };
}
