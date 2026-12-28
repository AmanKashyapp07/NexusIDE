<div align="center">

# NexusIDE

### Multiplayer in-browser IDE with real-time CRDT sync, pre-warmed Docker sandboxes, and Merkle DAG snapshots.

[![TypeScript](https://img.shields.io/badge/TypeScript-6.0-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![Yjs](https://img.shields.io/badge/CRDT-Yjs-FF6B6B)](https://github.com/yjs/yjs)
[![Docker](https://img.shields.io/badge/Sandbox-Docker_cgroups-2496ED?logo=docker&logoColor=white)](https://www.docker.com/)
[![Redis](https://img.shields.io/badge/Mesh-Redis_7-DC382D?logo=redis&logoColor=white)](https://redis.io/)
[![PostgreSQL](https://img.shields.io/badge/Storage-PostgreSQL_16-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org/)
[![Tests](https://img.shields.io/badge/Tests-271_Passing-6E9F18?logo=vitest&logoColor=white)](https://vitest.dev/)

[Repository](https://github.com/AmanKashyapp07/NexusIDE) · [Benchmark Report](benchmarks/BENCHMARK_REPORT.md) · [Resume Metrics](benchmarks/RESUME_METRICS.md)

</div>

---

## Why NexusIDE

Browser IDEs break down in the same three places: **keystroke writes hammer Postgres**, **on-demand Docker boots stall workspace open**, and **full-copy snapshots bloat storage**. NexusIDE solves all three on a single port (`:4000`) with real-time collaboration and isolated `/dev/pts` Linux terminals.

| Headline Result | Measured | Baseline |
| :--- | :--- | :--- |
| **Warm Sandbox Checkout** | **0.261 ms** median (**283.5× faster**) | 73.84 ms cold boot (`n=25`, fallback 90.41 ms) |
| **Redis Write-Behind Burst (500 edits)** | **0.225 ms** (**62.2× faster**) | 14.01 ms sequential |
| **10-Client CRDT Convergence** | **31.92 ms** median (bit-for-bit) | — |
| **PTY WebSocket Framing (1,000 chunks)** | **4 frames** (**99.6% fewer**) | 1,000 raw frames |
| **Merkle DAG Snapshot (100 files)** | **0.0872 ms** (**61.32% dedup**) | Naive full-tree copy |

---

## Architecture

![01 — System Overview](./assets/NexusIDE-01-System-Overview.png)

A **two-lane highway** on port `:4000`: raw `ws` carries binary Yjs CRDT frames and PTY byte streams with zero packet-wrapper overhead, while Socket.IO handles workspace presence and file-tree events.

---

## Core Engineering Bets

### 1. Lock-Free CRDT Sync Across Pods
Every edit merges deterministically via Yjs (`WSSharedDoc` with `gc: false` to keep tombstones for timelapse/blame), with state-vector delta handshakes on rejoin and an `origin === 'redis'` guard so Pub/Sub echoes never double-buffer or trigger duplicate SQL saves.

![02 — Real-Time Collaboration](./assets/NexusIDE-02-Real-Time-Collaboration.png)

### 2. Write-Behind Buffering to Batched SQL
Keystrokes push into Redis Lists via non-blocking pipelines (`< 0.3 ms`). Every second, a worker merges up to 10 dirty files with `Y.mergeUpdates()`, writes a single batched `unnest()` INSERT into PostgreSQL, and trims Redis only *after* SQL commit via Lua `LTRIM`.

![03 — Persistence Pipeline](./assets/NexusIDE-03-Persistence-Pipeline.png)

### 3. Pre-Warmed Docker Pool & Direct Bind-Mount Sync
Idle `sandbox-dev-env:latest` containers wait in a pre-warmed queue with strict cgroup caps when `enableDockerCgroups=true` (`1 GB RAM`, `0 swap`, `1.5 CPU`, `500 PIDs`, `256 MB /tmp`; off by default when `DEMO_LIGHT=true`), never recycled after exit. Workspace file reads/writes bypass `docker exec` and `tar-stream` via path-safe host `fs.promises` and a ref-counted, diff-gated watcher.

![04 — Sandbox Infrastructure](./assets/NexusIDE-04-Sandbox-Infrastructure.png)

### 4. SHA-256 Merkle DAG Snapshots + S3/MinIO Offloading
Snapshots hash file contents into globally deduplicated `git_blobs` (SQL hash check skips redundant `HeadObject` calls before offloading payloads to MinIO/S3), store sorted manifests in `git_trees`, restore via one batched `unnest()` PostgreSQL transaction (plus Yjs RAM update, cache invalidation & async host FS sync — *not* cross-store atomic), and reclaim orphans via a CTE-based, 5-minute grace-locked garbage collector.

![06 — Snapshot Storage](./assets/NexusIDE-06-Snapshot-Storage.png)

---

## Honest Trade-Offs (v1 → v2)

- **Pub/Sub is fire-and-forget:** Brief pod disconnects drop deltas (client state vectors reconcile on rejoin); v2 moves to Redis Streams with replayable consumer offsets.
- **~1s burst window on Redis crash:** Post-commit Lua `LTRIM` protects SQL commits, while an adaptive debouncer checkpoints `files.yjs_state` (`flushAllDirtyBuffers()` does not yet acquire the per-file lock); v2 adds Redis Streams `XACK` + AOF.
- **Shared host kernel in Docker:** When enabled, `CapDrop ALL` and cgroup limits isolate resource abuse, but v1 still runs as root with a parent `/workspaces` mount and default bridge networking (`github_token` is also plaintext); hostile multi-tenancy needs per-workspace mounts, non-root UIDs, encrypted tokens, and Firecracker/gVisor microVMs.

---

## Run It in 60 Seconds

```bash
docker compose up -d          # PostgreSQL 16 + Redis 7
cp .env.example backend/.env  # Optional; auto-created by npm run dev
npm run dev                   # Backend (:4000) + Frontend (:5173)
```

Open `http://localhost:5173/ide` in two tabs (normal + incognito) and sign in with `demo` / `test`.

```bash
npm run typecheck && npm run test:all   # 271 quick-suite tests across 71 files
```

<details>
<summary><strong>Full Benchmark Scorecard & Stack Details</strong></summary>

| Layer | Stack |
| :--- | :--- |
| **Frontend** | React 19, TypeScript, Tailwind CSS v4, Monaco Editor, `xterm.js` (WebGL), Vite |
| **Backend** | Node.js, Express 5, raw `ws`, Socket.IO, Yjs |
| **Storage & Infra** | PostgreSQL 16 (`BYTEA` + covering B-trees), Redis 7, MinIO/S3, Docker (`dockerode`) |
| **Testing** | Vitest, `fast-check` fuzzing, Playwright E2E, `tsx` benchmark suite |

| Subsystem | Metric | Baseline | Measured | Gain | Scope |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Docker Pool** | Allocation latency (n=25) | 73.84 ms cold | **0.2605 ms** warm | **283.5× faster** | Tier A/B (Docker 29.9.3; fallback 90.41 ms) |
| **Terminal Buffer** | 1,000 chunks framing | 1,000 frames | **4 frames** | **99.6% drop** | Tier A (WS TCP) |
| **Redis Buffer** | 500-update burst (n=5) | 14.01 ms seq | **0.225 ms** pipelined | **62.2× faster** | Tier A (Redis 8.8, RTT only) |
| **Redis → PG** | 50 edits write coalescing | 50 INSERTs | **1 row (7.74 ms)** | **98.0% fewer writes** | Tier A (Live Redis+PG) |
| **PostgreSQL** | 100-row multi-row INSERT | 0.1028 ms/row | **0.00421 ms/row** | **238K rows/s cap** | Tier B (Direct SQL) |
| **Merkle CAS** | 100-file DAG / dedup | Full copy | **0.0872 ms / 61.32%** | **11,472 DAGs/s** | Tier B (In-memory / logical bytes) |
| **CRDT Sync** | 2 / 5 / 10 clients | — | **5.12 / 14.35 / 31.92 ms** | Bit-for-bit | Tier B (Loopback WSSharedDoc) |
| **Cursor Codec** | 100-user payload (prototype) | 6,798 B JSON | **800 B** (8B packed) | **88.23% smaller** | Tier D (Unused; 7.28% hash collision risk) |

*Fresh full-suite rerun: **Dec 29, 2026** (`gitSha: 7ca841c`).*

Full methodology & raw JSON: [benchmarks/BENCHMARK_REPORT.md](benchmarks/BENCHMARK_REPORT.md) · [benchmarks/README.md](benchmarks/README.md)

</details>

---

<div align="center">

Built by **Aman Kashyap** · [GitHub](https://github.com/AmanKashyapp07) · [Report an Issue](https://github.com/AmanKashyapp07/NexusIDE/issues)

</div>
