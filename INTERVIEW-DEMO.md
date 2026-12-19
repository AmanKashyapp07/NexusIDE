# NexusIDE — Interview Demo Playbook

**Candidate:** Aman Kashyap  
**Target Role:** SDE / Distributed Systems  
**Project:** NexusIDE — Real-Time Collaborative Cloud IDE  
**Core Demo:** 8 minutes (with a 5-minute cut at the end)  
**Local URL:** `http://localhost:5173/ide`

---

## 1. Interview Day Launch (2 Minutes Before)

1. **Start Docker Desktop** (and ensure PostgreSQL 16 on `:5432` and Redis 7 on `:6379` are running).
2. **Run one command in the project root:**
   ```bash
   npm run demo
   ```
   - Runs the anti-fumble preflight (`scripts/interview-preflight.sh --fix-ports --start`), frees stale ports `4000` / `5173`, verifies `sandbox-dev-env:latest` + DB schema, seeds `demo`/`test`, `collab`/`test`, and `Distributed-Systems-Demo`, and starts both servers (`:4000` + `:5173`) in `DEMO_LIGHT=true` mode.
3. **Open two Chrome windows side-by-side** (125% zoom, Do Not Disturb ON):
   - **Left 50% (Window A — Standard):** `http://localhost:5173/ide` → log in as `demo` / `test`.
   - **Right 50% (Window B — Incognito):** `http://localhost:5173/ide` → log in as `collab` / `test` (pre-open DevTools `Cmd + Option + I` → **Network** tab for Phase 3).
   - **Background Terminal:** `npm run demo` logs visible if needed.

---

## 2. The 8-Minute Timeline

```
0:00 ───── 0:45 ───── 2:30 ───── 4:00 ───── 5:30 ───── 7:00 ───── 8:00
  Phase 1     Phase 2     Phase 3     Phase 4     Phase 5     Phase 6
  Systems     Multi-      Partition   Docker PTY  Merkle DAG  Trade-offs &
  Hook        Cursor CRDT Chaos Merge & Preview   & Timelapse Hand Over
```

---

### Phase 1: The Systems Hook (0:00 – 0:45)

**Actions**
1. In Window A (`demo` / `test`), create or open workspace `Distributed-Systems-Demo`.
2. Copy the workspace URL (`http://localhost:5173/ide/<workspace-id>`) and open it in Window B (`collab` / `test`).

**Spoken Narration**
> "Most web IDEs are a VM with a text box on top. When building NexusIDE, I focused on three hard systems problems:
>
> 1. Lock-free concurrent editing without a central server serializing every keystroke.
> 2. Running an interactive pseudo-terminal in an isolated container without multi-second cold-start penalties.
> 3. Persisting continuous keystrokes without turning PostgreSQL into an IOPS bottleneck.
>
> Over the next few minutes I will show live multi-cursor CRDT sync, a network partition merge, an isolated Docker PTY, and instant Merkle DAG rollback with keystroke timelapse."

---

### Phase 2: Multi-Cursor CRDT & Binary Optimization (0:45 – 2:30)

**Actions**
1. In Window A, create `engine.py`. Point out that it appears in Window B's file explorer immediately via Socket.IO with no refresh.
2. Open `engine.py` in both windows.
3. In Window A, type:
   ```python
   import os, sys, time

   def compute_cluster_state():
   ```
4. In Window B, move inside the function and type:
   ```python
       return {"nodes": 3, "status": "HEALTHY"}
   ```
5. Edit different lines simultaneously in both windows.

**Spoken Narration**
> "Neither client acquires a lock. The document is a Yjs CRDT: every insertion carries a client ID and logical clock, so replicas apply updates in any order.
>
> To cut awareness overhead, cursor coordinates can be bit-packed into an 8-byte binary frame (user hash, line, column, selection length) instead of ~68-byte-per-user JSON payloads—an 88.2% payload reduction at 100 collaborators in our experimental Tier D benchmark (with a documented 16-bit hash collision caveat).
>
> On the backend, an adaptive debouncer coalesces rapid typing bursts and uses Redis write-behind pipelining before flushing to PostgreSQL—cutting write amplification by 98.0% (50 buffered updates → 1 coalesced SQL row in 5.5 ms)."

---

### Phase 3: The Climax — Network Partition & Chaos Merge (2:30 – 4:00)

*(Highest-impact moment: proves eventual consistency under split-brain.)*

**Actions**
1. In Window B DevTools (**Network** tab), switch throttling from **No throttling** to **Offline**. Point out the amber `Disconnected` / `Reconnecting` status indicator.
2. **Create a split-brain:**
   - **Window A (online):** Add a new function at the bottom:
     ```python
     def verify_quorum():
         return True
     ```
   - **Window B (offline):** Edit line 4 inside `compute_cluster_state`:
     ```python
         return {"nodes": 5, "status": "QUORUM_REACHED"}
     ```
3. Say: *"In Git this can conflict; in a lock-based editor someone gets blocked. Watch what happens on reconnect."*
4. Switch Window B DevTools back to **No throttling**.
5. Both editors reconcile immediately—Window A gets the updated return dict and Window B gets `verify_quorum()` with zero lost keystrokes.

**Spoken Narration**
> "While offline, Window B kept accumulating local CRDT operations. On reconnect, client and server exchange compact state vectors and transmit only the missing binary deltas.
>
> Because Yjs operations are commutative, associative, and idempotent, both replicas converge deterministically to the exact same state regardless of arrival order."

---

### Phase 4: Isolated Docker PTY & Live Preview (4:00 – 5:30)

**Actions**
1. In Window A, click into the **Sandbox** terminal pane.
2. Show it is a real Linux pseudo-terminal, not a plain stdout pipe:
   ```bash
   whoami && uname -a && tty
   ```
3. Run the collaborative file directly inside the container:
   ```bash
   python3 engine.py
   ```
4. *(Optional wow)* Start a quick HTTP server (`python3 -m http.server 3000`) and click **Preview** in the Sandbox header to show the reverse-proxied container port.

**Spoken Narration**
> "The terminal connects over a raw WebSocket to an Alpine Docker container (`sandbox-dev-env:latest`) with a real `/dev/pts` pseudo-terminal allocated via Dockerode, so it supports VT100 control sequences, resize events, and `SIGINT`.
>
> Collaborators in the same workspace share one reference-counted container with a 5-minute disconnect grace period, cutting memory usage compared to per-user containers while giving each user an independent PTY `exec` session.
>
> In production Linux deployments (`ENABLE_DOCKER_CGROUPS=true`), the pool also pre-warms containers and enforces cgroups limits (`1.5` CPU, `1 GB` RAM, `500` PIDs) to isolate noisy neighbors and fork bombs; locally in `DEMO_LIGHT` mode, those cgroup flags are toggled off for macOS Docker Desktop compatibility."

> **Safety Note:** Do **not** run a fork bomb (`:(){ :|:& };:`) when `DEMO_LIGHT=true` (`ENABLE_DOCKER_CGROUPS=false`). Only run it on a Linux host where `ENABLE_DOCKER_CGROUPS=true` is verified.

---

### Phase 5: Merkle DAG Snapshots, Rollback & Timelapse (5:30 – 7:00)

**Actions**
1. Click **History** in the top bar → **Create Snapshot** → label it `Stable-v1`. Point out the 64-character SHA-256 root hash.
2. **Vandalize the code:** Delete half of `engine.py` and type `# Corrupted state by accidental deletion`. Show Window B also reflects the corruption.
3. Open **History**, select `Stable-v1`, and click **Restore Snapshot**. Both windows snap back simultaneously.
4. Click **Timelapse** in the editor header and scrub/play back the edit history with per-author color highlights.

**Spoken Narration**
> "Project history is modeled as an immutable SHA-256 Merkle DAG backed by Content-Addressable Storage in PostgreSQL. File contents are deduplicated with `ON CONFLICT DO NOTHING`, and directory trees sort entries canonically so unchanged files produce identical hashes.
>
> Restoring a snapshot swaps the workspace state atomically in a SQL transaction and pushes the update into the live Yjs rooms, rolling back every collaborator together. And because incremental CRDT deltas are preserved, Timelapse can replay how each author contributed over time."

---

### Phase 6: Engineering Trade-offs & Hand Over (7:00 – 8:00)

**Spoken Narration**
> "Every design choice here is a trade-off:
>
> - **CRDTs vs. OT:** We trade tombstone memory overhead for decentralized convergence and offline resilience without a central transform server.
> - **Redis Write-Behind vs. Direct SQL:** We trade a small crash window on un-flushed Redis buffers for sub-millisecond editor responsiveness and much lower DB write IOPS.
> - **Shared Workspace Container vs. Per-User VMs:** We trade shared filesystem state for ~90% memory savings and instant artifact sharing, while keeping per-user PTY isolation.
>
> Go ahead and type in Window B, toggle Offline, or edit the file—try to break it."

---

## 3. Contingency Table

| Issue | Recovery Action & Line |
|---|---|
| WebSocket slow to reconnect after Offline toggle | Refresh Window B; state-vector sync restores the full document from the server. |
| Terminal shows disconnected / Docker slow | Click **Restart** in the Sandbox header; editor & CRDT sync remain unaffected. |
| Port 4000/5173 busy before demo | `scripts/dev.sh` auto-frees stale processes on 4000 and 5173; re-run `npm run dev:quick`. |
| Interviewer asks about an unbuilt/disabled feature | *"That's gated off in `DEMO_LIGHT` mode—let me explain how it works in `featureFlags.ts`..."* |

---

## 4. 5-Minute Cut

1. **Phase 1** (30s): Open `Distributed-Systems-Demo` in both windows.
2. **Phase 2** (60s): Create `engine.py`, show live multi-cursor Yjs sync.
3. **Phase 3** (90s): Offline toggle in Window B → concurrent edit → reconnect merge.
4. **Phase 5** (90s): Snapshot `Stable-v1` → corrupt file → instant restore + 15s Timelapse scrub.
5. **Phase 6** (30s): Trade-offs + hand over keyboard.

---

## 5. Interviewer "Trap Cards"

1. **Why CRDTs over OT?**  
   OT requires a central server to transform indices against an authoritative operation log; under partitions, clients stall. CRDTs are mathematically commutative/associative, so replicas converge deterministically without central transforms.
2. **How do you prevent Redis Pub/Sub echo loops across pods?**  
   Updates carry origin tags (`origin === 'redis'`). When a node receives a Redis message, it broadcasts to local WebSocket clients tagged with `'redis'` and skips re-publishing to Redis.
3. **How do you prevent container leaks when tabs close?**  
   Workspace containers are reference-counted per active connection. When `refCount` hits 0, a 5-minute grace timer starts (surviving quick refreshes) before tearing down the container.
4. **Why content-addressable Merkle DAGs instead of full file copies per snapshot?**  
   SHA-256 content hashing deduplicates unchanged files across snapshots (`ON CONFLICT DO NOTHING`) and makes tree hashes deterministic and tamper-evident.
