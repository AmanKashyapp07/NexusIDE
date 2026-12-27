#!/usr/bin/env bash
# =============================================================================
#  NexusIDE — Unified Test Runner
#  Usage:  bash scripts/test.sh [--quick] [--e2e-full] [--e2e-perf] [--all] [--help]
#
#  Default runs:
#    1. TypeScript typecheck (backend + frontend)
#    2. Backend unit tests         (parallel, no services needed)
#    3. Backend integration tests  (REQUIRE_INFRA=true: Postgres + Redis)
#    4. Frontend unit/UI tests
#    5. Backend stress/perf/chaos tests
#    6. Playwright E2E smoke suite (auto-boots temp :4000 / :5173 if free)
# =============================================================================

set -e

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

QUICK=false
RUN_ALL=false
E2E_TARGET="test:e2e:smoke"

for arg in "$@"; do
  case "$arg" in
    --quick)    QUICK=true ;;
    --e2e-full) E2E_TARGET="test:e2e:functional" ;;
    --e2e-perf) E2E_TARGET="test:e2e:perf" ;;
    --all)      RUN_ALL=true ;;
    --help|-h)
      echo "Usage: bash scripts/test.sh [--quick] [--e2e-full] [--e2e-perf] [--all]"
      echo "  --quick     Skip stress and Playwright E2E tests"
      echo "  --e2e-full  Run full Playwright functional suite instead of smoke"
      echo "  --e2e-perf  Run Playwright perf/chaos suite instead of smoke"
      echo "  --all       Build frontend, preview, and run functional + perf Playwright E2E"
      exit 0
      ;;
    *)
      echo "[test] Unknown flag: $arg" >&2
      exit 1
      ;;
  esac
done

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

echo "[test] 1/6 TypeScript typecheck..."
npm run typecheck

echo "[test] 2/6 Backend unit tests..."
npm run test:unit

echo "[test] 3/6 Backend integration tests (REQUIRE_INFRA=true)..."
REQUIRE_INFRA=true npm run test:integration

echo "[test] 4/6 Frontend unit/component tests..."
npm run test:frontend

if [ "$QUICK" = true ]; then
  echo "[test] ✓ Quick suite passed (skipped stress + E2E)."
  exit 0
fi

echo "[test] 5/6 Backend stress/perf/chaos tests..."
npm run test:stress

if [ "$RUN_ALL" = true ]; then
  echo "[test] 6/6 ALL Playwright E2E tests (functional + isolated perf SLA)..."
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
else
  echo "[test] 6/6 Playwright E2E ($E2E_TARGET)..."
  if ! lsof -ti:4000 >/dev/null 2>&1 || ! lsof -ti:5173 >/dev/null 2>&1; then
    STARTED_SERVERS=true
    lsof -ti:4000 2>/dev/null | xargs kill -9 2>/dev/null || true
    lsof -ti:5173 2>/dev/null | xargs kill -9 2>/dev/null || true

    (cd "$ROOT_DIR/backend" && DEMO_LIGHT=true NODE_ENV=development npm run start >/dev/null 2>&1) &
    B_PID=$!
    (cd "$ROOT_DIR/frontend" && npm run dev -- --port 5173 >/dev/null 2>&1) &
    F_PID=$!

    for _ in $(seq 1 30); do
      if curl -s http://localhost:4000/api/auth/me >/dev/null 2>&1 && curl -s http://localhost:5173/ide >/dev/null 2>&1; then
        break
      fi
      sleep 1
    done
  fi
  npm run "$E2E_TARGET"
fi
echo "[test] ✓ All test suites passed!"
