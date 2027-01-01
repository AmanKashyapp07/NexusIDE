# Contributing

Thanks for checking out this repository!

## Local Setup
1. Start local prerequisites (`Docker`, `Redis`, `PostgreSQL`; optional `MinIO`).
2. Run preflight: `bash scripts/interview-preflight.sh`
3. Start the stack: `bash scripts/dev.sh`

## Running Tests & Checks
- **NexusIDE:** `npm run typecheck && npm run test:all` *(smoke E2E: `npm run test:e2e:smoke`, HTTP API smoke: `npm run test:api` with backend on `:4000`)*
- **Benchmarks:** `./scripts/benchmark-update.sh`

## Pull Requests
1. Create a focused branch from `main`.
2. Keep diffs minimal and follow `kebab-case.test.*` naming for new tests.
3. Paste exact test output in the PR template and ensure no secrets or `.env` files are committed.
