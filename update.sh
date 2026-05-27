#!/bin/bash
# update.sh — run this on the Mac Mini to pull and deploy latest code
# Lives at ~/update.sh on the Mini
# Usage: ~/update.sh
#
# Run this after deploy.sh has pushed to GitHub, either:
#   - In person at the Mini
#   - Via VNC → open Terminal → ~/update.sh

set -e

PROJECT_DIR="/Users/Hector/Projects/alpaca-wheel-agent"
SERVICE_LABEL="com.alpaca-wheel-agent.backend"
BACKEND_DIR="$PROJECT_DIR/backend"
FRONTEND_DIR="$PROJECT_DIR/frontend"
LOG_DIR="$BACKEND_DIR/logs"

# ── Colors ────────────────────────────────────────────────────
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m'

echo ""
echo "🔄 Alpaca Wheel Agent — Update Mac Mini"
echo "─────────────────────────────────────────"
echo "Started: $(date '+%Y-%m-%d %H:%M:%S')"
echo ""

# ── Load nvm so node/npm are available ───────────────────────
export NVM_DIR="$HOME/.nvm"
[ -s "$NVM_DIR/nvm.sh" ] && \. "$NVM_DIR/nvm.sh"

# Verify node is available
if ! command -v node &> /dev/null; then
  echo -e "${RED}✗ Node not found. Make sure nvm is installed.${NC}"
  exit 1
fi
echo -e "${GREEN}· Node: $(node --version)${NC}"

# ── Pull latest from GitHub ───────────────────────────────────
echo -e "${GREEN}· Pulling latest from GitHub...${NC}"
cd "$PROJECT_DIR"
git fetch origin
git reset --hard origin/main
echo -e "${GREEN}  ✓ $(git log -1 --pretty='%h — %s (%cr)')${NC}"

# ── Install backend dependencies ──────────────────────────────
echo -e "${GREEN}· Installing backend dependencies...${NC}"
cd "$BACKEND_DIR"
npm install --production 2>&1 | grep -E "added|updated|removed|up to date" || true

# ── Build frontend ────────────────────────────────────────────
echo -e "${GREEN}· Building frontend...${NC}"
cd "$FRONTEND_DIR"
npm install 2>&1 | grep -E "added|updated|removed|up to date" || true
npm run build 2>&1 | grep -E "✓|✗|built in|error" || true
echo -e "${GREEN}  ✓ Frontend built${NC}"

# ── Ensure logs directory exists ──────────────────────────────
mkdir -p "$LOG_DIR"

# ── Restart backend service ───────────────────────────────────
echo -e "${GREEN}· Restarting backend service...${NC}"
launchctl unload ~/Library/LaunchAgents/com.alpaca-wheel-agent.backend.plist 2>/dev/null || true
sleep 2
launchctl load ~/Library/LaunchAgents/com.alpaca-wheel-agent.backend.plist
sleep 3

# ── Verify backend is healthy ─────────────────────────────────
echo -e "${GREEN}· Checking backend health...${NC}"
HEALTH=$(curl -s http://localhost:3001/api/health 2>/dev/null || echo "")
if echo "$HEALTH" | grep -q '"status":"ok"'; then
  echo -e "${GREEN}  ✓ Backend healthy${NC}"
else
  echo -e "${RED}  ✗ Backend health check failed${NC}"
  echo "  Check logs: tail -50 $LOG_DIR/launchd-error.log"
  exit 1
fi

# ── Verify nginx is serving frontend ─────────────────────────
echo -e "${GREEN}· Checking nginx...${NC}"
HTTP_STATUS=$(curl -s -o /dev/null -w "%{http_code}" http://localhost:8080 2>/dev/null || echo "000")
if [ "$HTTP_STATUS" = "200" ]; then
  echo -e "${GREEN}  ✓ Frontend serving on port 8080${NC}"
else
  echo -e "${YELLOW}  ⚠ nginx returned HTTP $HTTP_STATUS — restarting nginx${NC}"
  brew services restart nginx
  sleep 2
fi

# ── Show current service status ───────────────────────────────
echo ""
echo "─────────────────────────────────────────"
PID=$(launchctl list | grep "$SERVICE_LABEL" | awk '{print $1}')
echo -e "${GREEN}✓ Update complete${NC}"
echo "  Service PID:  $PID"
echo "  Commit:       $(git -C $PROJECT_DIR log -1 --pretty='%h — %s')"
echo "  Completed:    $(date '+%Y-%m-%d %H:%M:%S')"
echo ""
echo "  App:    http://localhost:8080"
echo "  Logs:   tail -f $LOG_DIR/launchd.log"
echo "─────────────────────────────────────────"
echo ""
