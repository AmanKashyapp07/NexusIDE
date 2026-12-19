<div align="center">

# NexusIDE

### Collaborative In-Browser IDE & Sandboxed Development Environment

**Real-Time Yjs CRDTs** • **Pre-Warmed Docker Sandboxes** • **Interactive `/dev/pts` Terminals** • **Merkle DAG Snapshots** • **LSP Diagnostics**

[![TypeScript](https://img.shields.io/badge/TypeScript-6.0-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![Node.js](https://img.shields.io/badge/Node.js-18%2B-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Yjs](https://img.shields.io/badge/CRDT-Yjs-FF6B6B)](https://github.com/yjs/yjs)
[![Docker](https://img.shields.io/badge/Sandbox-Docker_cgroups-2496ED?logo=docker&logoColor=white)](https://www.docker.com/)
[![Redis](https://img.shields.io/badge/Cache%20%26%20Mesh-Redis_7-DC382D?logo=redis&logoColor=white)](https://redis.io/)
[![PostgreSQL](https://img.shields.io/badge/Storage-PostgreSQL_16-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org/)
[![Vitest](https://img.shields.io/badge/Tests-383_Passing-6E9F18?logo=vitest&logoColor=white)](https://vitest.dev/)

[View Repository](https://github.com/AmanKashyapp07/NexusIDE) · [Benchmark Report](./benchmarks/BENCHMARK_REPORT.md) · [Report Issue](https://github.com/AmanKashyapp07/NexusIDE/issues)

</div>

### At-a-Glance Performance Highlights

| Subsystem | Verified Metric (Tier A / B) | Baseline | Engineering Mechanism |
| :--- | :--- | :--- | :--- |
| **Warm Docker Sandbox Checkout** | **0.326 ms** median (**363× speedup**) | 118.5 ms cold boot | Pre-warmed `sandbox-dev-env:latest` queue with cgroup limits ([`pool.ts`](backend/src/sandbox/pool.ts)) |
| **Redis Write-Behind Burst Ingestion** | **0.24 ms** for 500 updates (**52× speedup**, `1.53M updates/s`) | 12.61 ms sequential | `O(1)` Redis List pipeline + 1s `Y.mergeUpdates` batch flush ([`crdtWriteBehind.service.ts`](backend/src/services/crdtWriteBehind.service.ts)) |
| **10-Client CRDT Convergence** | **37.97 ms** median (**7.85 ms** for 2 clients) | — | `WSSharedDoc` (`gc: false`) + 16ms awareness batching ([`yjsSyncEngine.service.ts`](backend/src/services/yjsSyncEngine.service.ts)) |
| **PTY Stream Multiplexing** | **99.6%** WebSocket frame reduction (1,000 → 4 frames) | 1,000 unbuffered frames | `10 ms` / `16 KB` coalescing + `64 KB` backpressure pause ([`terminalStreamBuffer.ts`](backend/src/terminal/terminalStreamBuffer.ts)) |
| **Merkle DAG CAS Snapshot** | **0.0788 ms** for 100 files (**61.4%** storage saved) | Naive full-tree copy | SHA-256 content-addressable blobs/trees + worker offload ([`cas.service.ts`](backend/src/services/cas.service.ts)) |

---

## Table of Contents

- [Core Capabilities & Tech Stack](#core-capabilities--tech-stack)
- [Quickstart (Run Locally)](#quickstart-run-locally)
- [System Architecture](#system-architecture)
- [Deep-Dive Engineering Highlights](#deep-dive-engineering-highlights)
  - [1. Decentralized CRDT Synchronization & YATA Monotonic Semilattice](#1-decentralized-crdt-synchronization--yata-monotonic-semilattice)
  - [2. Multi-Tier Persistence & Velocity-Scaled Write-Behind Buffer](#2-multi-tier-persistence--velocity-scaled-write-behind-buffer)
  - [3. Redis Cluster Mesh & Distributed Concurrency Coordination](#3-redis-cluster-mesh--distributed-concurrency-coordination)
  - [4. Warm Container Pool & Linux cgroups Sandboxing](#4-warm-container-pool--linux-cgroups-sandboxing)
  - [5. High-Throughput PTY Stream Multiplexing & Adaptive Backpressure](#5-high-throughput-pty-stream-multiplexing--adaptive-backpressure)
  - [6. Bit-Packed Binary Cursor Codec (Experimental Prototype)](#6-bit-packed-binary-cursor-codec-experimental-prototype)
  - [7. Git-Style Merkle DAG Content-Addressable Storage (CAS)](#7-git-style-merkle-dag-content-addressable-storage-cas)
  - [8. Multi-Tier Caching Architecture & Read Path Optimization](#8-multi-tier-caching-architecture--read-path-optimization)
- [Performance Benchmarks & Empirical Scorecard](#performance-benchmarks--empirical-scorecard)
- [Future Roadmap & License](#future-roadmap--license)

---

## Core Capabilities & Tech Stack

**NexusIDE** combines **Monaco Editor**, **Yjs CRDTs**, and **Docker-backed Linux terminals** into a single-port (`:4000`) collaborative workspace:
- **Multiplayer CRDT Editing & RBAC:** Deterministic conflict-free edits, live cursors, keystroke timelapse replay, visual 3-way conflict resolver, and Viewer/Editor/Owner enforcement across REST, WebSocket, and PTY layers.
- **Isolated Interactive Terminals & LSP:** Dedicated `/dev/pts` bash sessions per collaborator inside a shared workspace container, plus WebSocket LSP diagnostics for TypeScript, JavaScript, and Python.

| Layer | Technologies |
| :--- | :--- |
| **Frontend** | React 19, TypeScript, Tailwind CSS v4, Monaco Editor (`@monaco-editor/react`), `xterm.js` (WebGL), Vite |
| **Backend** | Node.js, Express 5, Raw WebSockets (`ws`), Socket.IO |
| **Real-Time Collaboration** | Yjs (CRDTs), Redis Pub/Sub Mesh, Redlock-style Distributed Mutex |
| **Storage & Caching** | PostgreSQL 16 (Binary `BYTEA` State Vectors, Covering B-Tree Indexes), Redis 7 |
| **Compute & Sandboxing** | Docker Engine API (`dockerode`), Linux PTYs (`/dev/pts`), CGroup Resource Quotas |
| **Testing & Benchmarks** | Vitest (383 tests), `fast-check` (property-based fuzzing), Playwright (E2E), `tsx` Benchmark Suite |

---

## Quickstart (Run Locally)

### Prerequisites
- **Node.js** `v18+` and **npm**
- **Docker** (for PostgreSQL/Redis via Compose and sandboxed terminals; editor & CRDT sync still run in degraded mode if Docker is stopped)
- **PostgreSQL 16** & **Redis 7** (provided via `docker-compose.yml` or local services)

### Start in Under 2 Minutes

```bash
# 1. Start PostgreSQL 16 (auto-loads database/schema.sql) and Redis 7
docker compose up -d

# 2. (Optional) Copy env template — `npm run dev` auto-creates backend/.env & frontend/.env if missing
cp .env.example backend/.env

# 3. Install dependencies, verify schema, and start Backend (:4000) + Frontend (:5173)
npm run dev
```

Open **`http://localhost:5173/ide`** in two browser windows (normal + incognito) and sign in with the local demo credentials (`demo` / `test`) to test real-time multiplayer editing and isolated terminals.

### Tests, Typecheck & Benchmarks

```bash
# Typecheck backend + frontend
npm run typecheck

# Run unit & integration test suites (128 backend + 14 frontend Vitest files)
npm run test:all

# Run individual production benchmarks (requires running Postgres, Redis, and Docker)
npm run bench:pool
npm run bench:terminal
npm run bench:redis
npm run bench:postgres
npm run bench:crdt
npm run bench:cas
```

---

## System Architecture

### 01 — High-Level System Architecture
![NexusIDE High-Level System Architecture](./assets/NexusIDE%20System%20Architecture%20Diagram.png)

### 02 — Real-Time Collaboration Flow
![NexusIDE Real-Time Collaboration Flow](./assets/NexusIDE%20Real-Time%20Collaboration%20Flow.png)

### 03 — Docker Sandbox & Terminal Architecture
![NexusIDE Docker Sandbox & Terminal Architecture](./assets/NexusIDE%20Docker%20Sandbox%20Architecture.png)

### 04 — Snapshot & Versioning Architecture
![NexusIDE Snapshot & Versioning Architecture](./assets/NexusIDE%20Merkle%20DAG%20Versioning%20Workflow.png)

---

## Deep-Dive Engineering Highlights

### 1. Decentralized CRDT Synchronization & YATA Monotonic Semilattice

```
Client A (Clock: 12) ──[State Vector A]──► Server ──[Diff A→B]──► Client B (Clock: 15)
Client B (Clock: 15) ◄──[Diff B→A]──────── Server ◄──[State Vector B]── Client B
                                    │
                         ┌──────────┴──────────┐
                         │ Deterministic Merge │ (Commutative, Associative, Idempotent)
                         └─────────────────────┘
```

- **Mathematical Convergence:** Every insertion in Yjs generates `(client_id, clock_seq)` anchored between `(left_origin, right_origin)`. Operations form a join-semilattice ($\text{State}(A \cup B) = \text{State}(B \cup A)$), guaranteeing identical document state regardless of arrival order.
- **2-Step State Vector Handshake:** Reconnecting clients send a compact state vector (`client_id → max_clock`), and the server responds only with the missing delta via `Y.encodeStateAsUpdate(doc, clientStateVector)`.
- **Tombstone Preservation (`gc: false`):** [`yjsSyncEngine.service.ts`](backend/src/services/yjsSyncEngine.service.ts) instantiates `super({ gc: false })` so deleted characters remain as immutable tombstones for keystroke timelapse and blame attribution (periodically compacted by [`crdtCompactor.service.ts`](backend/src/services/crdtCompactor.service.ts)).
- **V8 ArrayBuffer Offset Safety:** All network decoders construct typed views with explicit byte boundaries to prevent V8 shared-buffer corruption:
  ```typescript
  const binaryPayload = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  Y.applyUpdate(doc, binaryPayload);
  ```

---

### 2. Multi-Tier Persistence & Velocity-Scaled Write-Behind Buffer

```
[Keystrokes] ──► [In-Memory CRDT Doc] ──► [Redis RAM Write-Behind] (<0.3ms)
                                                  │
                                          Every 1,000ms Batch Flush
                                                  ▼
                                       [PostgreSQL file_updates]
                                                  ▲
                                      Dynamic 300ms–2,500ms Flush
                                                  │
                                  [AdaptivePersistenceDebouncer]
```

Writing every keystroke directly to PostgreSQL causes severe write amplification and connection pool starvation. NexusIDE decouples editor latency from disk persistence in two layers:

1. **Sub-Millisecond Redis Write-Behind ([`crdtWriteBehind.service.ts`](backend/src/services/crdtWriteBehind.service.ts)):** Incoming binary updates push into a Redis List (`crdt:buffer:${fileId}`) via non-blocking pipelines, then a 1,000ms background worker merges queued deltas with `Y.mergeUpdates` into a single `BYTEA` row in `file_updates`.
   ```typescript
   const pipeline = redis.pipeline();
   pipeline.rpush(bufferKey, hexPayload);
   pipeline.sadd('crdt:dirty_files', fileId);
   pipeline.expire(bufferKey, 3600);
   await pipeline.exec();
   ```
2. **Velocity-Scaled Debouncer ([`adaptiveDebouncer.service.ts`](backend/src/services/adaptiveDebouncer.service.ts)):** Schedules `files` table state-vector checkpoints dynamically—`300 ms` on idle pauses, `800 ms` during normal typing, `2,500 ms` during bursts (`>5 edits/sec`), with a **5,000 ms hard ceiling** bounding worst-case data loss.

---

### 3. Redis Cluster Mesh & Distributed Concurrency Coordination

```
[Server Node 1] ──► PUBLISH yjs:update:* ──► [Redis Pub/Sub Mesh]
      ▲                                               │
      │ (Drop: origin == self)                        │
      └───────────────────────────────────────────────┴──► [Server Node 2]
```

- **Echo-Loop Prevention:** Every cross-node CRDT broadcast tags its `POD_ID` origin (`if (origin === 'redis-cluster' || origin === POD_ID) return;`) to prevent infinite Pub/Sub storms.
- **Distributed Mutex via Redlock ([`distributedLock.service.ts`](backend/src/services/distributedLock.service.ts)):** Coordinates PostgreSQL flushes across pods using `SET lockKey POD_ID PX ttlMs NX` and an atomic Lua unlock script (`if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`). Falls back to an in-memory mutex set (`inMemoryLocks`) when Redis is unreachable.

---

### 4. Warm Container Pool & Linux cgroups Sandboxing

```
[Container Request] ──► [WarmPoolManager]
                              │
                    ┌─────────┴─────────┐
             Container Available?   Pool Empty?
                    │                   │
                 (YES)                 (NO)
                    │                   │
          Pop Pre-Warmed Container  On-Demand Provision
             (0.326 ms median)         (~111 ms fallback)
```

On-demand container creation introduces cold-start latency. [`WarmPoolManager`](backend/src/sandbox/pool.ts) pre-boots idle `sandbox-dev-env:latest` containers (auto-built from the inline Alpine 3.20 + Node/Python/C++/LSP image definition if missing) with single-flight background replenishment and strict Linux CGroup quotas:
- **Process Ceiling (`PidsLimit: 500`):** Bounds process creation inside each container to prevent fork bombs from exhausting the host PID table.
- **Memory & Swap Ceiling (`Memory: 1 GB`, `MemorySwap: 1 GB`):** Caps RAM at `1024 MB` with zero swap burst so OOM kills stay isolated to the container.
- **CPU & Ephemeral Scratch (`NanoCpus: 1.5 cores`, `Tmpfs: 256 MB`):** Caps CPU at `1.5` cores and mounts `/tmp` as `rw,exec,size=256m` tmpfs to avoid disk wear during compilation.

---

### 5. High-Throughput PTY Stream Multiplexing & Adaptive Backpressure

```
[Docker PTY Stream] ──► [TerminalStreamBuffer] ──► Batched 10ms/16KB Frames ──► [xterm.js DOM]
                             │
                      Backpressure (>64KB)?
                             │
                        (Defer Flush)
```

- **True `/dev/pts` Devices:** Supports full VT100/ANSI escape sequences (`vim`, `top`, interactive CLIs) and POSIX `SIGWINCH` window resize propagation (`container.resize({ h, w })`).
- **Frame Coalescing & Backpressure ([`TerminalStreamBuffer`](backend/src/terminal/terminalStreamBuffer.ts)):** Batches rapid micro-chunks into `10 ms` or `16 KB` WebSocket frames and defers flushing whenever `ws.bufferedAmount > 64 KB` (`65,536` bytes), preventing Node.js event-loop saturation and browser DOM freezes without dropping bytes.

---

### 6. Bit-Packed Binary Cursor Codec (Experimental Prototype)

```
Standard JSON (~64–250 Bytes):
{"user":"usr_9a4f","line":142,"column":28,"selectionLength":12}

Experimental Bit-Packed Binary Codec (8 Bytes):
┌──────────────┬──────────────┬──────────────┬──────────────────┐
│ User Hash    │ Line Number  │ Column       │ Selection Length │
│ (2 Bytes)    │ (2 Bytes)    │ (2 Bytes)    │ (2 Bytes)        │
└──────────────┴──────────────┴──────────────┴──────────────────┘
```

[`cursorCodec.service.ts`](backend/src/services/cursorCodec.service.ts) is an **experimental Tier D microbenchmark** (not yet wired into live `websocketServer.service.ts` awareness, which uses JSON). It packs `(userHash, line, column, selectionLength)` into 8 bytes (`uint16` fields), achieving **88.23% payload reduction** and **27.28× faster batch decoding** at 100 users. Benchmark analysis also identified a 7.28% 16-bit birthday-paradox collision risk at 100 users and evaluated a zero-collision `RoomIdentityTable` and a 12-byte `uint32` format (`82.35%` reduction).

---

### 7. Git-Style Merkle DAG Content-Addressable Storage (CAS)

```
[Snapshot Commit] (git_commits)
         │
         ▼
    [Root Tree] (git_trees — lexicographically sorted)
    ┌────┴───────────────────────────┐
    ▼                                ▼
[main.py] (git_blobs SHA-256)    [src/utils.py] (git_blobs SHA-256)
```

- **Content Deduplication ([`cas.service.ts`](backend/src/services/cas.service.ts)):** Files hash to `git_blobs` via SHA-256 and insert with `ON CONFLICT DO NOTHING`; directories sort entries deterministically by `name` and `path` before hashing into `git_trees`.
- **Worker Thread Offloading ([`workerPool.service.ts`](backend/src/services/workerPool.service.ts)):** Workspaces with $>3$ files offload SHA-256 Merkle DAG construction to a bounded `worker_threads` pool ([`casWorker.js`](backend/src/workers/casWorker.js)) so snapshot hashing never blocks the main event loop.

---

### 8. Multi-Tier Caching Architecture & Read Path Optimization

```
Read Request ──► [L1: In-Memory V8 Y.Doc] (0 ms)
                        │ (Miss / Cold Boot)
                        ▼
                 [L2: Redis 7 RAM Cache] (< 1 ms)
                        │ (Miss / Uncached)
                        ▼
                 [L3: PostgreSQL 16 (Covering B-Trees)] (< 5 ms)
```

| Tier | Technology | Contents | Latency | Eviction Policy |
| :--- | :--- | :--- | :--- | :--- |
| **L1** | Node.js V8 Memory | Active `WSSharedDoc` instances, WebSocket client maps | **0 ms** | 5-minute inactivity grace period after last disconnect |
| **L2** | Redis 7 RAM | Serialized Yjs state vectors, workspace trees, presence | **< 1 ms** | Explicit invalidation on mutation + 1-hour safety TTL |
| **L3** | PostgreSQL 16 | Durable `BYTEA` updates, CAS Merkle blobs, metadata | **< 5 ms** | Persistent storage with composite covering B-Tree indexes |

---

## Performance Benchmarks & Empirical Scorecard

Executed against live Docker 29.5.2, Redis 8.8.0, and PostgreSQL 14.20 on Apple M4 (`benchmarks/scripts/`). See [`benchmarks/BENCHMARK_REPORT.md`](benchmarks/BENCHMARK_REPORT.md) for full methodology, percentile distributions, and scope qualifications.

- **Tier A — Production Component Integration:** Live Docker daemon checkouts, Redis write-behind + PostgreSQL flush, and loopback WebSocket PTY coalescing.
- **Tier B — Infrastructure & Algorithm Benchmarks:** Dedicated PostgreSQL pool matching production config, multi-client `WSSharedDoc` WebSocket convergence, and `CASService` Merkle DAG operations.
- **Tier C — Emulated Interface Tests:** Socket `bufferedAmount` backpressure throttling and drain delivery.
- **Tier D — Experimental Prototypes & Microbenchmarks:** 8-byte/12-byte cursor codec and Yjs tombstone growth under `gc: false`.

### Production Performance Scorecard

| Subsystem | Metric | Baseline | Production Engine | Improvement / Speedup | Evidence Tier & Scope |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Docker Sandbox Pool** | Workspace Allocation Latency | 118.5 ms (Cold Boot Median) | **0.326 ms** (Warm Pool Pop Median) | **363× faster checkout** (~118.2ms saved) | **Tier A (Warm) / Tier B (Cold)** (Live Docker 29.5.2) |
| **Docker Sandbox Pool** | Depleted Pool Fallback | 118.5 ms (Cold Provisioning) | **111.0 ms** (On-Demand Fallback) | **Graceful non-blocking degradation** | **Tier A** (Live Docker 29.5.2) |
| **Terminal Stream Buffer** | Socket Framing (1,000 Chunks) | 1,000 individual frames | **4 coalesced frames** | **99.6% frame reduction** (+5.15ms latency delta) | **Tier A** (Real WS TCP Transport) |
| **Terminal Stream Buffer** | Socket Framing (100 Chunks) | 100 individual frames | **2 coalesced frames** | **98.0% frame reduction** (+9.89ms latency delta) | **Tier A** (Real WS TCP Transport) |
| **Terminal Stream Buffer** | Socket Throttling & Drain | Unchecked buffer bloat | Deferred transmission at 64KB threshold | **Zero byte loss, strictly ordered FIFO** | **Tier C** (Emulated Socket Interface) |
| **Redis Write-Behind Buffer** | 100-Update Ingestion Throughput | 26,519 updates/s (Single) | **1,529,637 updates/s** (Pipelined) | **57.7× throughput gain** | **Tier A** (Live Redis 8.8) |
| **Redis Write-Behind Buffer** | 500-Update Burst Ingestion | 12.61 ms (Sequential) | **0.24 ms** (Pipelined Batch) | **98.1% latency drop (52.0× speedup)** | **Tier A** (Live Redis 8.8) |
| **Redis Write-Behind Buffer** | Database Write Coalescing | 50 separate SQL INSERTs | **1 coalesced row in 4.77 ms** | **98.0% write amplification reduction** | **Tier A** (Live Redis + PostgreSQL) |
| **PostgreSQL Persistence** | 100-Update Parameterized Batch | 0.0905 ms / row (Single INSERT) | **0.00373 ms / row effective** | **267,932 rows/sec effective capacity** | **Tier B** (Direct SQL / Dedicated Pool) |
| **PostgreSQL Persistence** | Concurrent Client Writes (5 workers) | N/A | **35,357 rows/sec** (14.14 ms burst) | **Zero transaction deadlocks** | **Tier B** (Direct SQL / Dedicated Pool) |
| **Merkle DAG CAS Engine** | Snapshot Speed (100 Files) | Naive directory walk | **0.0788 ms** full DAG build | **12,685 DAGs/sec** | **Tier B** (Production Algorithm) |
| **Merkle DAG CAS Engine** | Content Deduplication | 100 physical copies | **51 unique blobs** (50% duplicate tree) | **61.4% storage bytes saved** | **Tier B** (Production Algorithm) |
| **Real-Time CRDT Sync** | Dynamic Multi-Client Convergence | N/A | **7.85 ms** (2 clients), **37.97 ms** (10 clients) | **100% bit-for-bit convergence** | **Tier B** (WSSharedDoc Harness) |
| **CRDT Tombstone Growth** | Deletion State Inflation | 520 B (Fresh doc, 500 chars) | **1,040 B** (`gc: false`, 50% deleted) | **+100.0% tombstone expansion** | **Tier D** (In-Memory Engine Microbenchmark) |
| **Binary Cursor Codec** | 100-User Payload Size | 6,798 Bytes (JSON) | **800 B** (8-Byte) / **1,200 B** (12-Byte) | **88.23% / 82.35% payload reduction** | **Tier D** (Experimental Prototype) |
| **Binary Cursor Codec** | 100-User Batch Deserialization | 110.1K batch ops/s (JSON.parse) | **3.00M ops/s** (8-Byte) / **2.40M** (12-Byte) | **27.28× / 21.78× faster batch decoding** | **Tier D** (Experimental Prototype) |

### Key Benchmark Discoveries
1. **Warm Pool vs Cold Boot:** Pre-warming containers with `1.5` CPU, `1 GB` RAM, and `500` PID limits cuts checkout from **118.5 ms** to **0.326 ms** (363× faster), with **111.0 ms** non-blocking on-demand fallback when depleted.
2. **PTY Coalescing:** Batching 1,000 × 64B bursts into 10ms windows cuts WebSocket frames by **99.6%** (`+5.15 ms` delta), staying well under the 16.7ms (60 FPS) perception threshold.
3. **Write-Behind Coalescing:** Redis pipelining absorbs **1.53M updates/sec** and merges 50 edits into 1 SQL row in **4.77 ms** (98% fewer database writes).
4. **CAS Deduplication:** Canonical SHA-256 Merkle DAGs build 100-file snapshots in **0.0788 ms** and cut storage by **61.4%** at 50% tree duplication.

- 📊 **[Comprehensive Benchmark Audit Report](benchmarks/BENCHMARK_REPORT.md)** · 🛠️ **[Benchmark Reproduction Guide](benchmarks/README.md)** · 🎯 **[Resume Metrics](benchmarks/RESUME_METRICS.md)**

---

## Future Roadmap & License

- **Roadmap:** MicroVM sandboxing (Firecracker / gVisor), client-side WASM formatters, WebRTC voice channels, and local inline code completion.
- **License:** [MIT License](LICENSE)

<div align="center">

Built and maintained by **Aman Kashyap** · [GitHub Profile](https://github.com/AmanKashyapp07)

</div>
