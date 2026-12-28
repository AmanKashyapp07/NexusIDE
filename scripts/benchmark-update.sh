#!/usr/bin/env bash
set -euo pipefail

# NexusIDE — one-command benchmark rerun + snapshot + automatic doc/deck/HTML sync
# Usage: ./scripts/benchmark-update.sh [--quick] [--no-sync] [--skip-verify]

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SYNC_DIR="${ROOT_DIR}/oracle/interview/sync"
QUICK=false
NO_SYNC=false
SKIP_VERIFY=false

for arg in "$@"; do
  case "$arg" in
    --quick) QUICK=true ;;
    --no-sync) NO_SYNC=true ;;
    --skip-verify) SKIP_VERIFY=true ;;
    -h|--help)
      echo "Usage: ./scripts/benchmark-update.sh [--quick] [--no-sync] [--skip-verify]"
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 1
      ;;
  esac
done

echo "=== NexusIDE Benchmark Update ($(date '+%Y-%m-%d %H:%M %Z')) ==="

# 1. Preflight service checks
docker info --format '{{.ServerVersion}}' >/dev/null 2>&1 || {
  echo "ERROR: Docker daemon is not running. Start Docker Desktop first." >&2
  exit 1
}
redis-cli ping >/dev/null 2>&1 || {
  echo "ERROR: Redis (127.0.0.1:6379) is not reachable." >&2
  exit 1
}
pg_isready -h 127.0.0.1 -p 5432 >/dev/null 2>&1 || {
  echo "ERROR: PostgreSQL (127.0.0.1:5432) is not reachable." >&2
  exit 1
}
echo "Preflight OK: Docker $(docker info --format '{{.ServerVersion}}'), Redis PONG, PostgreSQL ready."

# 2. Run NexusIDE benchmarks
cd "$ROOT_DIR"
if [[ "$QUICK" == true ]]; then
  node benchmarks/scripts/run-all.mjs --quick
else
  npm run bench:all
fi

# 3. Refresh canonical snapshot (backs up previous snapshot to .prev.json)
if [[ -f "${SYNC_DIR}/extract-metrics.py" ]]; then
  echo ""
  python3 "${SYNC_DIR}/extract-metrics.py"
fi

# 4. Auto-sync README, p1.md/p1.html, INTERVIEW-DEMO-NEXUS.md, and nexus-*.excalidraw
if [[ "$NO_SYNC" == false && -f "${SYNC_DIR}/sync-docs.py" ]]; then
  echo ""
  python3 "${SYNC_DIR}/sync-docs.py" --project nexus
fi

# 5. Zero-drift verification gate
if [[ "$SKIP_VERIFY" == false && -f "${SYNC_DIR}/verify-sync.py" ]]; then
  echo ""
  python3 "${SYNC_DIR}/verify-sync.py"
fi

echo "Done."
