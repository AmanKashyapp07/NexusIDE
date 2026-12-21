#!/usr/bin/env bash
# =============================================================================
#  NexusIDE — Run 100% of Automated Tests
#  Usage:  bash scripts/t.sh
#
#  Runs:
#    1. TypeScript typecheck (backend + frontend)
#    2. Backend unit tests         (8 files, 51 tests)
#    3. Backend integration tests  (55 files, 194 tests, REQUIRE_INFRA=true)
#    4. Frontend unit/UI tests     (5 files, 13 tests)
#    5. Backend stress/perf/chaos  (22 files, 43 tests)
#    6. ALL Playwright E2E tests   (17 files, 104 tests via --project=chromium)
# =============================================================================

set -e

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

B_PID=""
F_PID=""
STARTED_SERVERS=false

cleanup() {
  if [ "$STARTED_SERVERS" = true ]; then
    [ -n "$B_PID" ] && kill "$B_PID" 2>/dev/null || true
    [ -n "$F_PID" ] && kill "$F_PID" 2>/dev/null || true
    lsof -ti:4000 2>/dev/null | xargs kill -9 2>/dev/null || true
    lsof -ti:5173 2>/dev/null | xargs kill -9 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

echo "[t.sh] 1/6 TypeScript typecheck..."
npm run typecheck

echo "[t.sh] 2/6 Backend unit tests..."
npm run test:unit

echo "[t.sh] 3/6 Backend integration tests (REQUIRE_INFRA=true)..."
REQUIRE_INFRA=true npm run test:integration

echo "[t.sh] 4/6 Frontend unit/component tests..."
npm run test:frontend

echo "[t.sh] 5/6 Backend stress/perf/chaos tests..."
npm run test:stress

echo "[t.sh] 6/6 ALL Playwright E2E tests (functional + isolated perf SLA)..."
if ! lsof -ti:4000 >/dev/null 2>&1 || ! lsof -ti:5173 >/dev/null 2>&1; then
  STARTED_SERVERS=true
  lsof -ti:4000 2>/dev/null | xargs kill -9 2>/dev/null || true
  lsof -ti:5173 2>/dev/null | xargs kill -9 2>/dev/null || true

  (cd "$ROOT_DIR/frontend" && npm run build >/dev/null 2>&1)
  (cd "$ROOT_DIR/backend" && DEMO_LIGHT=true NODE_ENV=development npm run start >/dev/null 2>&1) &
  B_PID=$!
  (cd "$ROOT_DIR/frontend" && npx vite preview --host 127.0.0.1 --port 5173 --strictPort >/dev/null 2>&1) &
  F_PID=$!

  for _ in $(seq 1 30); do
    if curl -s http://localhost:4000/api/auth/me >/dev/null 2>&1 && curl -s http://localhost:5173/ide >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done
fi

(cd "$ROOT_DIR/testing" && npx playwright test --config playwright.config.ts --project=functional && npx playwright test --config playwright.config.ts --project=perf --workers=1)

echo "[t.sh] ✓ 100% automated test suites completed!"
