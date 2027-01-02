<div align="center">

<sub><b>ENGINEERING SHOWCASE &nbsp;·&nbsp; ISSUE 03 &nbsp;·&nbsp; v3.1.0 &nbsp;·&nbsp; DEC 2026</b></sub>

# NexusIDE

### *Google Docs speed meets real Linux sandboxes, inside a single browser tab.*

A multiplayer cloud IDE built for pair debugging, technical interviews, and zero-setup coding. It combines conflict-free live editing, pre-warmed Docker terminals, pipelined persistence, and deduplicated snapshots.

<br/>

[![TypeScript](https://img.shields.io/badge/TypeScript-6.0-111827?style=flat-square&logo=typescript&logoColor=3178C6)](https://www.typescriptlang.org/)
[![React](https://img.shields.io/badge/React-19-111827?style=flat-square&logo=react&logoColor=61DAFB)](https://react.dev/)
[![Yjs](https://img.shields.io/badge/CRDT-Yjs-111827?style=flat-square)](https://github.com/yjs/yjs)
[![Docker](https://img.shields.io/badge/Docker-dockerode-111827?style=flat-square&logo=docker&logoColor=2496ED)](https://www.docker.com/)
[![Redis](https://img.shields.io/badge/Redis-7-111827?style=flat-square&logo=redis&logoColor=DC382D)](https://redis.io/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-111827?style=flat-square&logo=postgresql&logoColor=4169E1)](https://www.postgresql.org/)
[![License](https://img.shields.io/badge/License-MIT-111827?style=flat-square)](LICENSE)

[**Release `v3.1.0`**](https://github.com/AmanKashyapp07/NexusIDE/releases/tag/v3.1.0) &nbsp;·&nbsp; [**Benchmark Report**](benchmarks/BENCHMARK_REPORT.md) &nbsp;·&nbsp; [**Security Policy**](SECURITY.md) &nbsp;·&nbsp; [**Run Locally ↓**](#run-it-in-60-seconds)

</div>

---

## By the Numbers

| **0.27 ms** | **302.9×** | **29.9 ms** | **66.0×** | **61.3%** |
| :---: | :---: | :---: | :---: | :---: |
| Warm sandbox checkout *(vs `82.30 ms` cold)* | Faster pool allocation *(`n=25`)* | 10-client CRDT convergence *(200 edits)* | Faster Redis burst *(500 calls pipelined)* | Logical content dedup *(100-file Merkle DAG)* |

> *Measured locally on Apple M4 (`gitSha: 031ab00`, **Jan 2, 2027**) with live Docker, Redis, and PostgreSQL. Exact workload boundaries are listed below.*

---

## The Problem

> *"Setting up a dev environment shouldn't take longer than solving the bug."*

Browser IDEs quietly fail in **three predictable places** once more than one developer opens a workspace:

1. **Keystrokes hammer the database:** naive per-edit SQL writes saturate locks, WAL, and connection pools during fast typing bursts.
2. **Cold container boots stall the first click:** waiting for Docker to provision a fresh runtime makes opening a workspace feel sluggish.
3. **Full-copy snapshots balloon storage:** saving entire project trees on every checkpoint duplicates unchanged files over and over.

**NexusIDE was engineered to solve all three on a single port (`:4000`), without sacrificing conflict-free collaboration or honest isolation boundaries.**

---

## Four Engineering Bets

### 01 &nbsp;·&nbsp; Two-Lane Real-Time Sync *(No Echo Loops, No Locks)*
Most collaborative apps cram everything through one heavy JSON socket. NexusIDE splits port `:4000` into **two dedicated lanes**:

- **Fast lane (raw `ws`):** zero-envelope binary frames for **Yjs CRDT** edits and live terminal byte streams.
- **Control lane (Socket.IO):** workspace presence, file-tree updates, and UI events.

Every open file maintains an isolated shared CRDT document (with garbage collection disabled so tombstones remain available for history and blame). Reconnecting clients exchange compact **state vectors** to fetch only missing deltas, server-side RBAC drops write frames from read-only sockets, and remote updates arriving via Redis Pub/Sub are tagged by origin so nodes never echo, double-buffer, or double-save.

---

### 02 &nbsp;·&nbsp; Write-Behind Persistence *(Shielding PostgreSQL)*
Instead of pushing every keystroke to disk, incoming CRDT deltas pipeline into per-file **Redis Lists** and a dirty-file tracking set in **`0.225 ms`** for 500 calls, down from `14.01 ms` sequential (**`62.2×` faster**, **`98.39%` less RTT**).

Once every second, a background worker merges up to 10 dirty files into a single CRDT update, writes **one batched SQL insert** into PostgreSQL (`50 edits → 1 row`), and trims only the committed prefix using an atomic **Lua script** so edits arriving mid-flush are never lost. An adaptive debouncer scales full document checkpoints from `800 ms` to `2.5 s` (hard ceiling `5 s`).

---

### 03 &nbsp;·&nbsp; Pre-Warmed Docker Pool & Zero-Exec File Sync
A warm pool keeps fresh dev-environment containers pre-booted for **`O(1)` checkout**: **`0.2605 ms`** warm pop vs **`73.84 ms`** cold boot (**`283.5×` faster**, `90.41 ms` empty-pool fallback, `19.83 ms` end-to-end shell-ready). **Containers are never recycled across workspaces**; they are destroyed after a 5-minute disconnect grace window to prevent cross-tenant state bleed.

When container resource limits are enabled, sandboxes enforce strict Linux caps: **`1 GB RAM` · `0 swap` · `1.5 CPU` · `500 PIDs` · `256 MB /tmp` · all Linux capabilities dropped**. File sync bypasses slow container-exec and tar-streaming calls entirely in favor of path-safe host filesystem operations, symlink escape checks, and a single shared ref-counted watcher per workspace.

---

### 04 &nbsp;·&nbsp; SHA-256 Merkle CAS Snapshots
Every snapshot hashes file contents with **SHA-256** into globally deduplicated blob storage, skipping redundant S3/MinIO existence checks with a single bulk SQL lookup and falling back cleanly to PostgreSQL binary storage when MinIO is offline.

Directory state is stored as canonical sorted JSON, commits are capped at 10 per workspace, and orphaned blobs are swept by a 5-minute grace-locked garbage collector. Restore runs a single batched PostgreSQL transaction, clears Redis caches post-commit, and syncs files back to the container mount.

---

## Transparency: Where v1 Stops

Good engineering means knowing your exact edges and shipping cleanly without overselling them.

| Area | Current v1 Reality | Path to Multi-Tenant Production |
| :--- | :--- | :--- |
| **Container isolation** | Runs as `root`, parent workspace mount, default bridge net; cgroups off in lightweight demo mode | Per-workspace mounts, non-root UIDs, restricted egress, Firecracker / gVisor microVMs |
| **Pub/Sub & flush locks** | Redis Pub/Sub drops offline events (state vectors recover docs); `~1s` crash loss window; batch flush lacks per-file lock | Redis Streams (ack after PG commit) + AOF + distributed lock on batch flushes |
| **Snapshot restore** | PG update is transactional; live in-memory docs, Redis cache & host FS sync are *not* cross-store atomic | Post-commit doc reload + durable FS reconciliation queue |
| **Secrets & rate limits** | GitHub access tokens stored in plaintext; no Express rate-limiter middleware mounted | Envelope encryption at rest + Redis sliding-window API limiter |

*(Read the full breakdown in [SECURITY.md](SECURITY.md).)*

---

## Run It in 60 Seconds

```bash
docker compose up -d          # PostgreSQL 16 + Redis 7 + MinIO
cp .env.example backend/.env  # Optional; auto-created on startup
./scripts/dev.sh              # Backend (:4000) + Frontend (:5173/ide)
```

Open `http://localhost:5173/ide` in two tabs (normal + incognito) and sign in with `demo` / `test`.

```bash
./scripts/interview-preflight.sh  # Checks Docker, PG, Redis, MinIO, ports & seeds demo workspace
npm run typecheck && npm run test:all && npm run test:stress  # 314 / 314 Vitest tests (93 files)
npm run test:api                  # 52 / 52 Bruno HTTP requests (39 / 39 tests)
npm run test:load && npm run test:load:ws  # k6 HTTP (p95 12.16 ms) & WS (p95 6.62 ms)
npm run test:e2e:smoke            # Playwright smoke + a11y/layout zero-error guard
docker compose -f docker-compose.yml -f docker-compose.chaos.yml --profile chaos up -d toxiproxy  # Optional chaos proxy
./scripts/benchmark-update.sh     # Re-runs all 7 benchmarks & syncs verified snapshot
```

---

<details>
<summary><strong>Full Verified Benchmark Scorecard & Stack</strong></summary>

| Layer | Technologies |
| :--- | :--- |
| **Frontend** | React 19, TypeScript, Tailwind CSS v4, Monaco Editor, `xterm.js` (WebGL), Vite |
| **Backend** | Node.js, Express 5, raw `ws`, Socket.IO, Yjs |
| **Data & Infra** | PostgreSQL 16 (9 tables, 66 cols), Redis 7, MinIO/S3 (`BYTEA` fallback), Docker (`dockerode`) |
| **Verification** | Vitest (`314` passing, incl. raw-WS PTY security), Bruno (`52` assertions), `k6` load, Playwright (zero-error + a11y/layout + demo E2E), Toxiproxy chaos overlay |

| Subsystem | Metric | Baseline | Measured *(Jan 2, 2027)* | Gain | Scope |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Docker Pool** | Checkout (`n=25`) | `82.30 ms` cold | **`0.2717 ms`** warm | **`302.9×`** | Pop only; fallback `95.78 ms`, shell-ready `17.31 ms` (`n=5`) |
| **Terminal Buffer** | `1,000` chunk framing | `1,000` frames | **`4` frames** | **`99.6%` drop** | Live WS loopback |
| **Redis Buffer** | `500`-update burst (`n=5`) | `14.09 ms` seq | **`0.2135 ms`** pipelined | **`66.0×`** | Redis RTT only (`98.49%` lower) |
| **Redis → PG** | `50` edits coalescing | `50` INSERTs | **`1` row (`4.08 ms`)** | **`98.0%` fewer** | Live Redis + PG |
| **PostgreSQL** | `100`-row batch INSERT | `0.1043 ms`/row | **`0.00321 ms`/row** | **`311K` rows/s** | Direct SQL pool |
| **Merkle CAS** | `100`-file DAG / dedup | Full copy | **`0.0852 ms` / `61.34%`** | **`11,736` DAGs/s** | In-memory hash / logical bytes |
| **CRDT Sync** | `2 / 5 / 10` clients | N/A | **`4.92 / 14.88 / 29.95 ms`** | Bit-for-bit | Live `WSSharedDoc` (`n=3`) |
| **Cursor Codec** | `100`-user payload | `6,798 B` JSON | **`800 B`** packed | **`88.23%` smaller** | Tier D prototype *(unused; `7.28%` hash collision risk)* |

Full raw JSONs & methodology: [benchmarks/BENCHMARK_REPORT.md](benchmarks/BENCHMARK_REPORT.md) · `gitSha: 031ab00`

</details>

---

<div align="center">

**Built by Aman Kashyap** &nbsp;·&nbsp; B.Tech IT, IIIT Allahabad &nbsp;·&nbsp; [GitHub](https://github.com/AmanKashyapp07) &nbsp;·&nbsp; [Contributing](CONTRIBUTING.md)

</div>
