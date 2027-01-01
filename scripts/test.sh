#!/usr/bin/env bash
# =============================================================================
#  NexusIDE — Unified Test Runner
#  Usage:  bash scripts/test.sh [--quick] [--api-only] [--e2e-full] [--e2e-perf] [--all] [--help]
#
#  Default runs:
#    1. TypeScript typecheck (backend + frontend)
#    2. Backend unit tests         (parallel, no services needed)
#    3. Backend integration tests  (REQUIRE_INFRA=true: Postgres + Redis)
#    4. Frontend unit/UI tests
#    5. Backend stress/perf/chaos tests
#    6. Bruno HTTP API smoke suite (auto-boots temp :4000 / :5173 if free)
#    7. Playwright E2E smoke suite (reuses temp :4000 / :5173)
# =============================================================================

set -e

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

QUICK=false
API_ONLY=false
RUN_ALL=false
E2E_TARGET="test:e2e:smoke"

for arg in "$@"; do
  case "$arg" in
    --quick)    QUICK=true ;;
    --api-only) API_ONLY=true ;;
    --e2e-full) E2E_TARGET="test:e2e:functional" ;;
    --e2e-perf) E2E_TARGET="test:e2e:perf" ;;
    --all)      RUN_ALL=true ;;
    --help|-h)
      echo "Usage: bash scripts/test.sh [--quick] [--api-only] [--e2e-full] [--e2e-perf] [--all]"
      echo "  --quick     Skip stress, Bruno API, and Playwright E2E tests"
      echo "  --api-only  Boot temporary :4000 if free, run Bruno API suite, and exit"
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

wait_for_url() {
  local url=$1
  local label=$2
  for _ in $(seq 1 30); do
    if curl -fsSL "$url" >/dev/null 2>&1; then
      return 0
    fi
    sleep 1
  done
  echo "[test] ✗ Timed out waiting for $label ($url)" >&2
  return 1
}

if [ "$API_ONLY" = true ]; then
  if ! lsof -ti:4000 >/dev/null 2>&1; then
    STARTED_SERVERS=true
    (cd "$ROOT_DIR/backend" && DEMO_LIGHT=true NODE_ENV=development npm run start >/dev/null 2>&1) &
    B_PID=$!
    wait_for_url "http://localhost:4000/api/metrics" "backend"
  fi
  echo "[test] Running Bruno HTTP API smoke suite..."
  npm run test:api
  echo "[test] ✓ Bruno API suite passed!"
  exit 0
fi

echo "[test] 1/7 TypeScript typecheck..."
npm run typecheck

echo "[test] 2/7 Backend unit tests..."
npm run test:unit

echo "[test] 3/7 Backend integration tests (REQUIRE_INFRA=true)..."
REQUIRE_INFRA=true npm run test:integration

echo "[test] 4/7 Frontend unit/component tests..."
npm run test:frontend

if [ "$QUICK" = true ]; then
  echo "[test] ✓ Quick suite passed (skipped stress, Bruno API, and E2E)."
  exit 0
fi

echo "[test] 5/7 Backend stress/perf/chaos tests..."
npm run test:stress

if [ "$RUN_ALL" = true ]; then
  if ! lsof -ti:4000 >/dev/null 2>&1 || ! lsof -ti:5173 >/dev/null 2>&1; then
    STARTED_SERVERS=true
    lsof -ti:4000 2>/dev/null | xargs kill -9 2>/dev/null || true
    lsof -ti:5173 2>/dev/null | xargs kill -9 2>/dev/null || true

    (cd "$ROOT_DIR/frontend" && npm run build >/dev/null 2>&1)
    (cd "$ROOT_DIR/backend" && DEMO_LIGHT=true NODE_ENV=development npm run start >/dev/null 2>&1) &
    B_PID=$!
    (cd "$ROOT_DIR/frontend" && npx vite preview --host 127.0.0.1 --port 5173 --strictPort >/dev/null 2>&1) &
    F_PID=$!

    wait_for_url "http://localhost:4000/api/metrics" "backend"
    wait_for_url "http://localhost:5173/ide/" "frontend"
  fi
  echo "[test] 6/7 Bruno HTTP API smoke suite..."
  npm run test:api

  echo "[test] 7/7 ALL Playwright E2E tests (functional + isolated perf SLA)..."
  (cd "$ROOT_DIR/testing" && npx playwright test --config playwright.config.ts --project=functional && npx playwright test --config playwright.config.ts --project=perf --workers=1)
else
  if ! lsof -ti:4000 >/dev/null 2>&1 || ! lsof -ti:5173 >/dev/null 2>&1; then
    STARTED_SERVERS=true
    lsof -ti:4000 2>/dev/null | xargs kill -9 2>/dev/null || true
    lsof -ti:5173 2>/dev/null | xargs kill -9 2>/dev/null || true

    (cd "$ROOT_DIR/backend" && DEMO_LIGHT=true NODE_ENV=development npm run start >/dev/null 2>&1) &
    B_PID=$!
    (cd "$ROOT_DIR/frontend" && npm run dev -- --port 5173 >/dev/null 2>&1) &
    F_PID=$!

    wait_for_url "http://localhost:4000/api/metrics" "backend"
    wait_for_url "http://localhost:5173/ide/" "frontend"
  fi
  echo "[test] 6/7 Bruno HTTP API smoke suite..."
  npm run test:api

  echo "[test] 7/7 Playwright E2E ($E2E_TARGET)..."
  npm run "$E2E_TARGET"
fi
echo "[test] ✓ All test suites passed!"
