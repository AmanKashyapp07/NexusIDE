#!/usr/bin/env bash
# =============================================================================
#  NexusIDE — Interview Day Anti-Fumble Preflight & Workspace Seeder
#  Usage:  bash scripts/interview-preflight.sh [--fix-ports] [--services] [--typecheck] [--start]
#
#  Verifies all services, env configs, Docker image, and DB schema, then
#  seeds the demo accounts (`demo`, `collab`) and `Distributed-Systems-Demo`
#  workspace so the live walkthrough starts with zero setup friction.
# =============================================================================

set -e

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
CYAN='\033[0;36m'
BOLD='\033[1m'
RESET='\033[0m'

info() { echo -e "${CYAN}[preflight]${RESET} $*"; }
ok()   { echo -e "${GREEN}[preflight] ✓${RESET} $*"; }
warn() { echo -e "${YELLOW}[preflight] ⚠${RESET} $*"; }
fail() { echo -e "${RED}[preflight] ✗${RESET} $*"; FAILURES=$((FAILURES + 1)); }

FIX_PORTS=false
START_SERVICES=false
RUN_TYPECHECK=false
AUTO_START=false
FAILURES=0

for arg in "$@"; do
  case "$arg" in
    --fix-ports) FIX_PORTS=true ;;
    --services)  START_SERVICES=true ;;
    --typecheck) RUN_TYPECHECK=true ;;
    --start)     AUTO_START=true ;;
    --help|-h)
      echo "Usage: bash scripts/interview-preflight.sh [--fix-ports] [--services] [--typecheck] [--start]"
      exit 0
      ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BACKEND_DIR="$SCRIPT_DIR/backend"
FRONTEND_DIR="$SCRIPT_DIR/frontend"
BACKEND_ENV="$BACKEND_DIR/.env"
FRONTEND_ENV="$FRONTEND_DIR/.env"

echo ""
echo -e "${BOLD}╔══════════════════════════════════════════════════════════════════════╗${RESET}"
echo -e "${BOLD}║             NexusIDE  ·  Interview Day Anti-Fumble Check             ║${RESET}"
echo -e "${BOLD}╚══════════════════════════════════════════════════════════════════════╝${RESET}"
echo ""

# 1. Node & Dependencies
if command -v node &>/dev/null; then
  ok "Node.js $(node -v)"
else
  fail "Node.js not found"
fi

for dir in "$BACKEND_DIR/node_modules" "$FRONTEND_DIR/node_modules"; do
  if [ -d "$dir" ]; then
    ok "Dependencies present: ${dir#"$SCRIPT_DIR/"}"
  else
    fail "Missing $dir (run: npm install inside ${dir%/node_modules})"
  fi
done

# 2. Env Files
if [ -f "$BACKEND_ENV" ]; then
  ok "backend/.env found"
  grep -q "^JWT_SECRET=" "$BACKEND_ENV" || fail "JWT_SECRET missing in backend/.env"
  DB_URL=$(grep -E '^DATABASE_URL=' "$BACKEND_ENV" | head -1 | sed 's/DATABASE_URL=//;s/"//g')
else
  fail "backend/.env missing (copy from .env.local.example)"
fi
DB_URL="${DB_URL:-postgresql://postgres@localhost:5432/sandbox}"

if [ -f "$FRONTEND_ENV" ]; then
  ok "frontend/.env found"
else
  fail "frontend/.env missing"
fi

# 3. Docker & Sandbox Image
if command -v docker &>/dev/null && docker info &>/dev/null 2>&1; then
  ok "Docker daemon running"
  if docker image inspect sandbox-dev-env:latest &>/dev/null 2>&1; then
    ok "Docker image sandbox-dev-env:latest ready"
  else
    fail "Docker image sandbox-dev-env:latest missing (terminal will cold-build on first open)"
  fi
else
  fail "Docker daemon is NOT running (start Docker Desktop for Terminal & Preview)"
fi

# 4. PostgreSQL & Schema
if command -v psql &>/dev/null && psql "$DB_URL" -c "SELECT 1;" &>/dev/null 2>&1; then
  ok "PostgreSQL connected"
  TABLE_COUNT=$(psql "$DB_URL" -tAc "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = 'public';" 2>/dev/null || echo "0")
  if [ "$TABLE_COUNT" -ge 9 ]; then
    ok "PostgreSQL schema verified ($TABLE_COUNT tables)"
  else
    fail "PostgreSQL schema incomplete ($TABLE_COUNT tables; expected >= 9). Run: psql \"$DB_URL\" -f database/schema.sql"
  fi
else
  fail "PostgreSQL not reachable at $DB_URL"
fi

# 5. Redis
REDIS_HOST_VAL=$(grep -E '^REDIS_HOST=' "$BACKEND_ENV" 2>/dev/null | head -1 | sed 's/REDIS_HOST=//;s/"//g')
REDIS_PORT_VAL=$(grep -E '^REDIS_PORT=' "$BACKEND_ENV" 2>/dev/null | head -1 | sed 's/REDIS_PORT=//;s/"//g')
REDIS_HOST_VAL="${REDIS_HOST_VAL:-localhost}"
REDIS_PORT_VAL="${REDIS_PORT_VAL:-6379}"

if command -v redis-cli &>/dev/null && redis-cli -h "$REDIS_HOST_VAL" -p "$REDIS_PORT_VAL" ping 2>/dev/null | grep -q PONG; then
  ok "Redis connected ($REDIS_HOST_VAL:$REDIS_PORT_VAL)"
else
  fail "Redis not reachable at $REDIS_HOST_VAL:$REDIS_PORT_VAL"
fi

# 5a. Optionally start local MinIO, Prometheus, and Grafana via Docker Compose
if [ "$START_SERVICES" = true ]; then
  if command -v docker &>/dev/null && docker info &>/dev/null 2>&1; then
    info "Starting MinIO, Prometheus, and Grafana containers..."
    (cd "$SCRIPT_DIR" && docker compose --profile observability up -d minio prometheus grafana >/dev/null)
    for _ in $(seq 1 20); do
      if curl -fsS --max-time 1 "http://127.0.0.1:9000/minio/health/live" >/dev/null 2>&1 \
        && curl -fsS --max-time 1 "http://127.0.0.1:9090/-/ready" >/dev/null 2>&1 \
        && curl -fsS --max-time 1 "http://127.0.0.1:3001/api/health" >/dev/null 2>&1; then
        break
      fi
      sleep 1
    done
  else
    warn "Skipping --services (Docker daemon is not running)"
  fi
fi

# 5b. MinIO / S3 Object Storage (optional; snapshots fall back to PostgreSQL BYTEA)
MINIO_URL="http://127.0.0.1:9000/minio/health/live"
if command -v curl &>/dev/null && curl -fsS --max-time 2 "$MINIO_URL" >/dev/null 2>&1; then
  ok "MinIO reachable (127.0.0.1:9000)"
else
  warn "MinIO not reachable on :9000 (snapshots fall back to PG BYTEA). Start with: docker compose up -d minio"
fi

# 5c. Observability & Error Tracking (optional)
if command -v curl &>/dev/null && curl -fsS --max-time 2 "http://127.0.0.1:9090/-/ready" >/dev/null 2>&1; then
  ok "Prometheus reachable (127.0.0.1:9090)"
else
  warn "Prometheus not running on :9090 (optional). Start with: docker compose --profile observability up -d"
fi

if command -v curl &>/dev/null && curl -fsS --max-time 2 "http://127.0.0.1:3001/api/health" >/dev/null 2>&1; then
  ok "Grafana reachable (127.0.0.1:3001)"
else
  warn "Grafana not running on :3001 (optional). Start with: docker compose --profile observability up -d"
fi

if [ -f "$BACKEND_ENV" ] && grep -qE '^SENTRY_DSN=.+' "$BACKEND_ENV"; then
  ok "Backend Sentry DSN configured"
else
  warn "Backend SENTRY_DSN not set (optional; error tracking disabled)"
fi

if [ -f "$FRONTEND_ENV" ] && grep -qE '^VITE_SENTRY_DSN=.+' "$FRONTEND_ENV"; then
  ok "Frontend Sentry DSN configured"
else
  warn "Frontend VITE_SENTRY_DSN not set (optional; error tracking disabled)"
fi

# 6. Ports 4000 & 5173
for port in 4000 5173; do
  PIDS=$(lsof -ti:"$port" 2>/dev/null || true)
  if [ -n "$PIDS" ]; then
    if [ "$FIX_PORTS" = true ]; then
      echo "$PIDS" | xargs kill -9 2>/dev/null || true
      sleep 1
      ok "Freed stale process on port $port"
    else
      warn "Port $port is already in use (PID: $PIDS). Run with --fix-ports or let dev.sh free it."
    fi
  else
    ok "Port $port is free"
  fi
done

# 7. Optional Typecheck
if [ "$RUN_TYPECHECK" = true ]; then
  info "Running TypeScript typecheck..."
  if (cd "$SCRIPT_DIR" && npm run typecheck >/dev/null 2>&1); then
    ok "TypeScript typecheck passed"
  else
    fail "TypeScript typecheck failed (run: npm run typecheck)"
  fi
fi

# 8. Seed Demo Users & Workspace (via temporary backend or existing :4000)
if [ "$FAILURES" -eq 0 ]; then
  STARTED_TEMP_BACKEND=false
  TEMP_PID=""

  if ! lsof -ti:4000 &>/dev/null; then
    info "Starting temporary backend to seed & verify demo API..."
    (cd "$BACKEND_DIR" && DEMO_LIGHT=true NODE_ENV=development npm run start >/dev/null 2>&1) &
    TEMP_PID=$!
    STARTED_TEMP_BACKEND=true
    for _ in $(seq 1 20); do
      if curl -s http://localhost:4000/api/auth/me >/dev/null 2>&1; then
        break
      fi
      sleep 0.5
    done
  fi

  DEMO_TOKEN=$(curl -s -X POST http://localhost:4000/api/auth/test-login \
    -H "Content-Type: application/json" \
    -d '{"username":"demo","password":"test"}' | node -e "try{console.log(JSON.parse(require('fs').readFileSync(0,'utf8')).token||'')}catch{}")

  COLLAB_TOKEN=$(curl -s -X POST http://localhost:4000/api/auth/test-login \
    -H "Content-Type: application/json" \
    -d '{"username":"collab","password":"test"}' | node -e "try{console.log(JSON.parse(require('fs').readFileSync(0,'utf8')).token||'')}catch{}")

  if [ -n "$DEMO_TOKEN" ] && [ -n "$COLLAB_TOKEN" ]; then
    ok "Seeded/verified demo accounts (demo/test, collab/test)"

    WS_ID=$(curl -s http://localhost:4000/api/workspace \
      -H "Authorization: Bearer $DEMO_TOKEN" | node -e "
        try {
          const data = JSON.parse(require('fs').readFileSync(0, 'utf8'));
          const list = Array.isArray(data) ? data : (data.workspaces || []);
          const found = list.find(w => w.title === 'Distributed-Systems-Demo');
          console.log(found ? found.id : '');
        } catch {}
      ")

    if [ -z "$WS_ID" ]; then
      WS_ID=$(curl -s -X POST http://localhost:4000/api/workspace \
        -H "Authorization: Bearer $DEMO_TOKEN" \
        -H "Content-Type: application/json" \
        -d '{"title":"Distributed-Systems-Demo"}' | node -e "try{console.log(JSON.parse(require('fs').readFileSync(0,'utf8')).id||'')}catch{}")
      ok "Created demo workspace: Distributed-Systems-Demo ($WS_ID)"
    else
      ok "Demo workspace ready: Distributed-Systems-Demo ($WS_ID)"
    fi
  else
    fail "Demo login API check failed on :4000"
  fi

  if [ "$STARTED_TEMP_BACKEND" = true ] && [ -n "$TEMP_PID" ]; then
    disown "$TEMP_PID" 2>/dev/null || true
    kill "$TEMP_PID" 2>/dev/null || true
    lsof -ti:4000 2>/dev/null | xargs kill -9 2>/dev/null || true
  fi
fi

echo ""
if [ "$FAILURES" -eq 0 ]; then
  echo -e "${BOLD}${GREEN}╔══════════════════════════════════════════════════════════════════════╗${RESET}"
  echo -e "${BOLD}${GREEN}║  ALL PREFLIGHT CHECKS PASSED — READY FOR INTERVIEW DEMO!             ║${RESET}"
  echo -e "${BOLD}${GREEN}╚══════════════════════════════════════════════════════════════════════╝${RESET}"
  echo ""
  echo -e "${BOLD}Anti-Fumble Checklist:${RESET}"
  echo "  1. Left Chrome Window:   http://localhost:5173/ide  (demo / test)"
  echo "  2. Right Incognito:      http://localhost:5173/ide  (collab / test) + DevTools Network tab open"
  echo "  3. Browser zoom:         125% · Do Not Disturb ON · Slack/mail closed"
  if [ "$START_SERVICES" = true ]; then
    echo "  4. MinIO Console:        http://localhost:9001  (nexus_admin / nexus_minio_password)"
    echo "  5. Prometheus:           http://localhost:9090"
    echo "  6. Grafana:              http://localhost:3001  (admin / admin)"
  fi
  echo ""
  if [ "$AUTO_START" = true ]; then
    info "Starting NexusIDE servers (backend :4000 + frontend :5173)..."
    exec bash "$SCRIPT_DIR/scripts/dev.sh" --skip-deps --skip-db
  else
    echo "  Next: run 'npm run dev:quick' (or 'npm run demo' to check + start in one step)"
    echo ""
  fi
  exit 0
else
  echo -e "${RED}${BOLD}Preflight finished with $FAILURES failure(s). Fix the items marked ✗ above before starting.${RESET}"
  exit 1
fi
