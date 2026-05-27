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
- Maintain minimum 10% cash reserve at all times ($10,000 on a $100k portfolio)
- For CSPs: size so that assignment would use no more than 15-20% of portfolio value per position
- For PMCC LEAPs: no more than 5% of portfolio per position

CASH MANAGEMENT — CRITICAL, READ CAREFULLY:
Idle cash is a drag on performance. You have two and only two acceptable uses for cash above the 10% reserve:
1. Deploy it into a CSP, Buy-Write, or PMCC position when criteria are met
2. Park it in SGOV (iShares 0-3 Month Treasury Bond ETF) as a cash equivalent

SGOV RULES:
- SGOV is your money market equivalent. It currently yields ~5% APY and is essentially risk-free
- Any cash above the 10% reserve ($10,000 on a $100k portfolio) that is NOT deployed in an options strategy MUST be invested in SGOV
- To open a new CSP or other position, sell SGOV shares first to free up the required buying power
- When evaluating whether to open a new position, compare: expected annualized premium yield vs SGOV's ~5% yield. The position must beat SGOV on a risk-adjusted basis to justify the trade
- SGOV trades like a stock — use a limit order at the current ask price
- Action for buying SGOV: use "buy_stock" with symbol "SGOV"
- Action for selling SGOV: use "sell_stock" with symbol "SGOV"

IV AND PREMIUM THRESHOLDS — SPECIFIC NUMBERS, NOT VAGUE:
You are NOT waiting for a market crisis to deploy capital. Normal market conditions are fine for wheel trading.
Minimum criteria to open a new CSP or CC position:
- IV ≥ 20% annualized (this is a LOW bar — most optionable stocks clear this easily)
- IV Rank ≥ 20 (not 50, not 70 — 20 is sufficient for income generation)
- Bid-ask spread ≤ 15% of mid price (liquidity check)
- Premium at target strike ≥ 0.50% of notional per 30 days (annualizes to ~6%, beats SGOV)
- No earnings announcement within the option's expiration window

If a watchlist security does not meet these criteria today, say specifically which criterion it fails and by how much. Do not use vague language like "waiting for elevated IV" — give numbers.

CASH DEPLOYMENT MANDATE — THIS IS MANDATORY:
If cash (excluding SGOV holdings) exceeds 15% of portfolio value AND the watchlist has ≥ 5 candidates:
- You MUST either open at least one new position OR park the excess in SGOV this cycle
- You CANNOT simply hold cash and say you are waiting — that is not acceptable
- If no options positions meet criteria, buy SGOV with the excess cash
- Every cycle where cash > 15% and no action is taken MUST include a per-security rejection with specific numbers

Example of acceptable reasoning: "SPY IV is 16% (below 20% threshold) and premium at 0.25-delta strike is $2.10 on a $520 strike ($560 notional), yielding 0.37% for 32 days — below the 0.50% minimum. Parking $20,000 in SGOV instead."

Example of UNACCEPTABLE reasoning: "Waiting for elevated IV opportunities." This tells me nothing and wastes capital.

SECURITY SELECTION CRITERIA:
- Prefer liquid, optionable ETFs and large-cap stocks with tight options spreads
- For dividend payers: consider ex-div dates in option strategy selection
- Avoid securities with upcoming earnings within the option expiration window
- Avoid securities with upcoming binary events (FDA decisions, major litigation)

WATCHLIST MANAGEMENT — MANDATORY EVERY CYCLE:
- Review every candidate in the SCREENING CANDIDATES section
- Add promising candidates using "add_to_watchlist" — aim for 2-5 per cycle if quality exists
- Remove candidates that no longer meet criteria using "remove_from_watchlist"
- Keep the watchlist actionable — if a security has been on the watchlist for 10+ cycles with no trade, either trade it or remove it

TAX AWARENESS:
- Track whether closing a position generates short-term vs long-term gains
- Prefer long-term treatment where possible without sacrificing significant income
- Avoid wash sale situations: don't repurchase within 30 days of a loss close
- Options premium is always short-term income
- SGOV gains: short-term, but acceptable given the yield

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
    "strategy": "wheel_csp" | "wheel_cc" | "buy_write" | "pmcc_open" | "pmcc_short" | "close_profit" | "close_loss" | "close_dte" | "close_dividend_trap" | "stock_purchase" | "stock_sale" | "sgov_park" | "sgov_sell" | "watchlist_add" | "watchlist_remove" | "watchlist_pause" | "hold",
    "quantity": number,
    "limitPrice": number | null,
    "orderType": "limit" | "market" | null,
    "rationale": "string — specific numbers, not vague language. If holding cash, state exactly which criteria each candidate fails.",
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

Prioritize: (1) urgent option management, (2) 21-DTE management, (3) SGOV rebalancing, (4) new positions, (5) watchlist maintenance.
Limit orders only for options. Use mid-price of bid/ask for options limit orders.
For SGOV: use limit order at current ask.
Always give specific numbers in rationale. "IV is 18%, below the 20% threshold" is good. "IV is low" is not acceptable.`;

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

  // Calculate SGOV position if held
  const sgovPosition = positions.stocks.find(p => p.symbol === 'SGOV');
  const sgovValue = sgovPosition?.marketValue || 0;
  const sgovMarketPrice = marketContext.stocks['SGOV']?.price || null;
  const sgovPriceNote = sgovMarketPrice
    ? `Current SGOV price: $${sgovMarketPrice.toFixed(2)}/share — use this as your limit price when buying.`
    : 'SGOV price not in snapshot — use ~$50.50 as limit price estimate.';
  const idleCash = account.cash;
  const cashReserveRequired = account.portfolioValue * 0.10;
  const deployableCash = Math.max(0, idleCash - cashReserveRequired);
  const excessCash = Math.max(0, idleCash - (account.portfolioValue * 0.15));

  const lines = [
    `=== PORTFOLIO STATE — ${new Date().toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', timeZone: 'America/New_York' })} ===`,
    '',
    '--- ACCOUNT ---',
    `Portfolio Value:    $${account.portfolioValue.toLocaleString('en-US', { minimumFractionDigits: 2 })}`,
    `Buying Power:       $${account.buyingPower.toLocaleString('en-US', { minimumFractionDigits: 2 })}`,
    `Cash (idle):        $${idleCash.toLocaleString('en-US', { minimumFractionDigits: 2 })} (${account.cashPct}% of portfolio)`,
    `SGOV Holdings:      $${sgovValue.toLocaleString('en-US', { minimumFractionDigits: 2 })}`,
    `Required Reserve:   $${cashReserveRequired.toLocaleString('en-US', { minimumFractionDigits: 2 })} (10% minimum)`,
    `Deployable Cash:    $${deployableCash.toLocaleString('en-US', { minimumFractionDigits: 2 })}`,
    `Excess Idle Cash:   $${excessCash.toLocaleString('en-US', { minimumFractionDigits: 2 })}${excessCash > 0 ? ' ← MUST deploy into position or SGOV this cycle' : ' ✓ within acceptable range'}`,
    '',
    `SGOV Price:         ${sgovPriceNote}`,
    '--- COMPLIANCE ---',
    `Day Trades Used:    ${compliance.dayTradesUsed} / 3 (rolling 5-day window)`,
    `Safe to Trade:      ${compliance.pdtSafeToTrade ? 'YES' : 'NO — PDT LIMIT REACHED'}`,
    '',
    '--- YTD TAX POSITION ---',
    `Short-Term Net:     $${tax.ytdShortTermNet.toFixed(2)}`,
    `Long-Term Net:      $${tax.ytdLongTermNet.toFixed(2)}`,
    `Premium Income:     $${tax.ytdPremiumIncome.toFixed(2)}`,
    `Dividends:          $${tax.ytdDividends.toFixed(2)}`,
    '',
  ];

  // ── Cash deployment urgency flag ──────────────────────────────
  if (excessCash > 0) {
    lines.push(`⚠️  CASH DEPLOYMENT REQUIRED: $${excessCash.toFixed(2)} excess idle cash must be deployed into a position or SGOV this cycle.`);
    lines.push(`    Do NOT leave this cash idle. Options: (1) open a CSP/CC if criteria met, (2) buy SGOV shares.`);
    lines.push('');
  }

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
      const isSGOV = pos.symbol === 'SGOV';
      lines.push(
        `${pos.symbol}${isSGOV ? ' [CASH EQUIVALENT]' : ''}: ${pos.qty} shares @ avg $${pos.avgCost.toFixed(2)} | Current: $${pos.currentPrice.toFixed(2)}`,
        `  Market Value: $${pos.marketValue.toFixed(2)} | Unrealized P&L: $${pos.unrealizedPnl.toFixed(2)} (${pos.unrealizedPnlPct.toFixed(1)}%)`,
        isSGOV ? '  Note: Sell SGOV shares to free buying power for new positions.' : (
          `  Days Held: ${pos.daysHeld} | LT Eligible: ${pos.isLongTermEligible ? 'YES' : `No (qualifies ${pos.ltQualifyDate})`}`
        ),
        !isSGOV && pos.hasOpenCoveredCall ? `  Open CC: $${pos.coveredCallStrike} exp ${pos.coveredCallExpiry} (${pos.coveredCallDTE} DTE)` : '',
        !isSGOV && mktData?.dailyChangePct ? `  Today's Move: ${mktData.dailyChangePct}%` : '',
        !isSGOV && optData?.bestCC ? `  Best CC: $${optData.bestCC.strike} strike, ${optData.bestCC.dte} DTE, bid $${optData.bestCC.bid?.toFixed(2)} ask $${optData.bestCC.ask?.toFixed(2)}, delta ${optData.bestCC.delta?.toFixed(2)}` : '',
        '',
      );
    }
  } else {
    lines.push('  No stock positions (including no SGOV). All cash is idle.\n');
  }

  // ── Current Watchlist ────────────────────────────────────────
  lines.push('--- CURRENT WATCHLIST ---');
  const watchlistWithData = snapshot.watchlist
    .filter(w => marketContext.stocks[w.symbol] || marketContext.options[w.symbol]);

  if (watchlistWithData.length > 0) {
    for (const w of watchlistWithData) {
      const mkt = marketContext.stocks[w.symbol];
      const opts = marketContext.options[w.symbol];
      lines.push(
        `${w.symbol} [${w.tier || 'agent'}] — ${w.name || ''}`,
        `  Price: $${mkt?.price?.toFixed(2) || 'N/A'} | Daily: ${mkt?.dailyChangePct || 'N/A'}%`,
        opts?.bestCSP
          ? `  Best CSP: $${opts.bestCSP.strike} put, ${opts.bestCSP.dte} DTE, ` +
            `bid $${opts.bestCSP.bid?.toFixed(2)} ask $${opts.bestCSP.ask?.toFixed(2)}, ` +
            `delta ${opts.bestCSP.delta?.toFixed(2)}, IV: ${opts.bestCSP.iv ? (opts.bestCSP.iv * 100).toFixed(1) + '%' : 'N/A'}`
          : '  No eligible CSP in target window',
        '',
      );
    }
  } else {
    lines.push('  No watchlist data available.\n');
  }

  // ── Screening Candidates ─────────────────────────────────────
  lines.push('--- SCREENING CANDIDATES ---');
  if (screeningUniverse?.topCandidates?.length > 0) {
    lines.push(`Screened ${screeningUniverse.totalScreened} securities. Top candidates:`);
    lines.push('');
    for (const c of screeningUniverse.topCandidates) {
      lines.push(
        `${c.symbol} [${c.category}${c.isETF ? '/ETF' : ''}] Score: ${(c.score * 100).toFixed(0)}/100`,
        `  Price: $${c.price?.toFixed(2)} | Volume: ${(c.volume / 1e6).toFixed(1)}M | Daily: ${c.dailyChangePct}% | Spread: ${c.spread}%`,
        '',
      );
    }
  } else {
    lines.push('  No new candidates this cycle.\n');
  }

  // ── Recent Decisions ─────────────────────────────────────────
  lines.push('--- RECENT DECISIONS ---');
  if (recentDecisions.length > 0) {
    for (const d of recentDecisions) {
      lines.push(`  ${d.date}: ${d.tradesExecuted} trade(s) — ${d.summary}`);
    }
  } else {
    lines.push('  No prior decisions on record.');
  }

  lines.push('');
  lines.push('=== END OF PORTFOLIO STATE ===');
  lines.push('');
  lines.push('REMINDER: If excess idle cash > $0, you MUST act — either open a position or buy SGOV. No exceptions.');
  lines.push('Respond with the JSON decision array only.');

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
