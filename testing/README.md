# NexusIDE Test Suite Architecture

This directory contains the unified test pyramid for **NexusIDE** (Vitest unit/integration/stress suites, React Testing Library component/hook suites, Playwright E2E specs, and k6 load scripts).

---

## Test Pyramid & Commands

| Layer | Command | Files | Infrastructure Required | Execution |
| :--- | :--- | :---: | :--- | :--- |
| **Backend Unit** | `npm run test:unit` | 8 | None (pure logic, property fuzzing, feature flags) | Parallel (`maxWorkers: 4`) |
| **Frontend Unit/UI** | `npm run test:frontend` | 5 | None (`jsdom` + real `frontend/src` modules) | Parallel |
| **Backend Integration** | `npm run test:integration` | 55 | PostgreSQL 16 + Redis 7 (+ Docker for container tests) | Serial (`maxWorkers: 1`) |
| **Stress / Chaos / Perf** | `npm run test:stress` | 21 | PostgreSQL 16 + Redis 7 + Docker | Serial (`maxWorkers: 1`) |
| **E2E Smoke** | `npm run test:e2e:smoke` | 3 (6 tests) | Running Backend (`:4000`) + Frontend (`:5173`) | Playwright `smoke` |
| **E2E Functional** | `npm run test:e2e:functional` | 7 | Running Backend + Frontend + Docker | Playwright `functional` |
| **E2E Perf / Chaos** | `npm run test:e2e:perf` | 10 | Running Backend + Frontend + Docker | Playwright `perf` |
| **k6 Load** | `k6 run testing/load/*.js` | 5 | Running Backend (`:4000`) | k6 CLI |

Run the default fast-to-integration suite:
```bash
npm run test:all   # runs test:unit && test:integration && test:frontend
```

To fail fast in CI or local shells if PostgreSQL/Redis are unreachable:
```bash
REQUIRE_INFRA=true npm run test:integration
```

---

## Directory Layout

- `unit/` & `property/` & core `services/`: Fast pure-logic unit tests and `fast-check` CRDT property tests.
- `frontend/`: Real React/hook/config tests importing directly from `frontend/src/`.
- `db/`, `auth/`, `collab/`, `contracts/`, `data-privacy/`, `integration/`, `quotas/`, `security/`, `services/`, `snapshot/`, `ws/`: Live integration tests exercising real PostgreSQL, Redis, Express, Socket.IO, and WebSocket handlers.
- `perf/`, `chaos/`, `crdt-stress/`, `pty-stress/`: Opt-in stress and performance suites.
- `e2e/`: Playwright end-to-end browser specs (`smoke` project: `interview-demo`, `collaboration`, `timelapse`).
- `load/`: Standalone k6 load scripts.
- `_quarantine/`: Legacy synthetic/inline-mock test files excluded from all Vitest runs.

---

## Coverage Configuration

Backend V8 coverage is configured in [backend/vitest.config.ts](../backend/vitest.config.ts) (`provider: 'v8'`, baseline thresholds: 60% lines/functions/statements, 50% branches). To generate a coverage report locally, install `@vitest/coverage-v8` in `backend/` and run:
```bash
npx --prefix backend vitest run --config backend/vitest.unit.config.ts --coverage
```
