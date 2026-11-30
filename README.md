# 🎡 Alpaca Wheel Agent

An autonomous options wheel trading agent powered by Claude AI, with a Vue 3 dashboard.

Strategies: **Wheel (CSP → CC)**, **Buy-Write**, **PMCC**  
Options rules: **50% profit/loss close** | **21-DTE management** | **Dividend trap protection**  
Tax tracking: **FIFO lots** | **ST/LT classification** | **YTD + prior-year tallies**

---

## Architecture

```
Frontend (Vue 3 + Vuetify)  ←→  Backend (Node.js + Express)  ←→  Alpaca API
                                          ↕
                               SQLite DB (AES-256 encrypted keystore,
                               trades, positions, tax lots, agent decisions)
                                          ↕
                                   Claude AI (agent brain)
```

---

## Quick Start

### Prerequisites
- Node.js 20+
- npm 9+

### 1. Clone and install

```bash
git clone <your-repo>
cd alpaca-wheel-agent
npm install
```

### 2. Configure environment

```bash
cp .env.example .env
```

Edit `.env`:

```bash
# Generate a master key for encrypting API keys:
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"

# Set these in .env:
KEYSTORE_MASTER_KEY=<paste generated key>
ANTHROPIC_API_KEY=sk-ant-<your anthropic key>
```

> ⚠️ Never commit `.env` to git. The `.gitignore` already excludes it.

### 3. Run in development

```bash
npm run dev
```

- Backend: http://localhost:3001
- Frontend: http://localhost:5173

### 4. Add your Alpaca credentials

Open http://localhost:5173/settings → Paper Trading tab  
Enter your Alpaca paper trading Key ID and Secret Key  
Click **Save & Encrypt** → **Test Connection**

Your keys are encrypted with AES-256-GCM and stored in SQLite.  
They never appear in logs, env files, or API responses after saving.

---

## Docker (Portable Deployment)

```bash
cp .env.example .env
# Edit .env with your keys

docker-compose up -d

# App runs at http://localhost:5173
# Logs: docker-compose logs -f
# Data persists in Docker volumes: wheel_data, wheel_logs
```

---

## Options Management Rules

| Rule | Trigger | Action |
|---|---|---|
| 50% Profit Close | Mark ≤ 50% of original credit | Buy to close |
| 50% Loss Stop | Mark ≥ 200% of original credit | Buy to close (calls) or accept assignment (CSPs) |
| 21-DTE Management | DTE ≤ 21 | Roll to next cycle or close |
| No New Positions | DTE < 21 | Block opening new shorts in this window |
| Target DTE | New positions | 30–45 DTE |
| Target Delta | New CSP/CC | 0.25–0.30 delta |
| Dividend Trap | Ex-div < 5 days, dividend > time value | Close short call |

## Wheel Flow

```
① Sell CSP (30-45 DTE, 0.25δ)
      ↓ OTM at expiry / closed at 50% profit
   Collect premium → repeat

      ↓ Goes ITM / assigned
② Accept shares (cost basis = strike)
   Immediately write CC above cost basis

      ↓ OTM at expiry / closed at 50% profit
   Collect premium → write again

      ↓ ITM / shares called away
③ Log completed cycle, evaluate next security
```

---

## Safety & Compliance

- **PDT Rule**: Max 3 day trades in rolling 5-business-day window. Hard block at limit.
- **API Key Security**: AES-256-GCM encrypted, never logged, never sent to frontend.
- **No position sizing exceeds buying power**: validated before every order.
- **Scheduler window**: Agent runs between 10:15 AM – 2:45 PM ET only.

---

## Project Structure

```
backend/src/
├── agent/          # Claude AI agent brain (Phase 2)
├── alpaca/         # Alpaca REST API client
├── db/             # SQLite schema & migrations
├── keystore/       # AES-256 encrypted credential store
├── routes/         # Express API routes
├── scheduler/      # Daily cron job runner (Phase 2)
├── strategies/     # PDT guard, option rules
├── tax/            # FIFO lot tracking, gain classification
└── utils/          # Logger (with secret scrubbing)

frontend/src/
├── views/          # Dashboard, Positions, Options, TaxLog, Settings
├── components/     # Reusable UI components
└── stores/         # Pinia state management
```

---

## Phases

- ✅ **Phase 1** (this release): Scaffold, DB, keystore, Alpaca client, option rules, tax engine, Vue dashboard
- ✅ **Phase 2**: Claude agent brain, strategy execution, daily scheduler
- 🔜 **Phase 3**: Live account support, 3.3% cash yield optimization, full Positions/Options views

---

## Disclaimer

This software is for educational and personal use. It executes real trades in live mode.
The authors are not financial advisors. Past performance does not guarantee future results.
You are solely responsible for all trading activity and tax obligations.
