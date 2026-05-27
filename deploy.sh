#!/bin/bash
# deploy.sh — run this on your laptop to ship an update
# Usage:
#   ./deploy.sh                    → auto-generates commit message
#   ./deploy.sh "fix: watchlist"   → custom commit message
#
# After this runs, go to the Mini (in person or via VNC) and run:
#   ~/update.sh

set -e  # exit on any error

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$REPO_DIR"

# ── Colors ────────────────────────────────────────────────────
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m'

echo ""
echo "🚀 Alpaca Wheel Agent — Deploy to GitHub"
echo "─────────────────────────────────────────"

# ── Check we're in the right place ───────────────────────────
if [ ! -f "package.json" ]; then
  echo -e "${RED}✗ Not in project root. Run from ~/Projects/alpaca-wheel-agent${NC}"
  exit 1
fi

# ── Check for uncommitted changes ────────────────────────────
if git diff-index --quiet HEAD -- 2>/dev/null && [ -z "$(git status --porcelain)" ]; then
  echo -e "${YELLOW}· No uncommitted changes found${NC}"
  echo -e "${YELLOW}· Checking if we're ahead of origin...${NC}"
  
  AHEAD=$(git rev-list --count origin/main..HEAD 2>/dev/null || echo "0")
  if [ "$AHEAD" = "0" ]; then
    echo -e "${YELLOW}· Nothing to push — already up to date with GitHub${NC}"
    echo ""
    echo -e "${GREEN}If the Mini just needs to update, VNC in and run:${NC}"
    echo "  ~/update.sh"
    exit 0
  fi
else
  # ── Stage all changes ───────────────────────────────────────
  git add -A

  # ── Commit message ──────────────────────────────────────────
  if [ -n "$1" ]; then
    COMMIT_MSG="$1"
  else
    # Auto-generate from changed files
    CHANGED=$(git diff --cached --name-only | head -5 | tr '\n' ' ')
    TIMESTAMP=$(date '+%Y-%m-%d %H:%M')
    COMMIT_MSG="update: ${CHANGED}— ${TIMESTAMP}"
  fi

  echo -e "${GREEN}· Committing: ${COMMIT_MSG}${NC}"
  git commit -m "$COMMIT_MSG"
fi

# ── Push to GitHub ────────────────────────────────────────────
echo -e "${GREEN}· Pushing to GitHub...${NC}"
git push origin main

echo ""
echo -e "${GREEN}✓ Code pushed to GitHub successfully${NC}"
echo ""
echo "─────────────────────────────────────────"
echo "Next step: update the Mac Mini"
echo ""
echo "  Option A (in person or VNC):"
echo "    Open Terminal on the Mini and run:"
echo "    ~/update.sh"
echo ""
echo "  Option B (if SSH is available on your network):"
echo "    ssh Hector@<mini-ip> '~/update.sh'"
echo "─────────────────────────────────────────"
echo ""
