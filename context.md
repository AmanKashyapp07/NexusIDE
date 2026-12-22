# NexusIDE — Handoff Context

> Generated: 2026-12-22  
> Repo: `/Users/amankashyap/Documents/Nexus-IDE`  
> Branch / HEAD: `main` @ `4043e05` (`feat: add S3-compatible object storage service for offloading git blob payloads`)  
> Working Tree: **Uncommitted changes** (all verified with `bash scripts/test.sh --quick`, exit code `0`).  
> Note: `diagrams/` is gitignored locally.

---

## 1. Current Verification Status

Last full check: `bash scripts/test.sh --quick` → **exit code `0`**
- **TypeScript typecheck** (`backend` + `frontend`): passed
- **Backend unit tests**: `9` files, `57` tests passed
- **Backend integration tests**: `57` files, `201` tests passed
- **Frontend unit/component tests**: `5` files, `13` tests passed
- **Skipped by `--quick`**: stress + E2E suites

Running local services used during verification:
- Docker (`nexuside-minio` via `cgr.dev/chainguard/minio:latest` on `:9000` API / `:9001` console)
- Redis (`127.0.0.1:6379`)
- PostgreSQL (`localhost:5432/sandbox`)

---

## 2. Uncommitted Work Done in This Session

### A. Workflow Optimizations (#1–#5)
1. **Direct host bind-mount watcher & file reads**
   - `backend/src/terminal/terminalWatcher.ts`: replaced `docker exec find -exec stat` with host `fs.promises.readdir` + `lstat` (depth cap `5`, skips symlinks & `EXCLUDED_DIRS`, inode via `String(st.ino)`, 150 ms write-settle delay).
   - `backend/src/terminal/terminalSync.ts`: switched `readContainerFileContent`, `syncFileToTerminal`, `syncDeleteToTerminal`, and `syncFolderToTerminal` to direct host `fs.promises` (keeping `docker exec` only for `package.json` `npm install`), with bounded `filePathCache` (`MAX_PATH_CACHE_SIZE = 5000`).
2. **Skip redundant S3/MinIO `HeadObject` calls on snapshot save**
   - `backend/src/repositories/snapshot.repository.ts`: in `createCheckpoint`, runs `SELECT hash FROM git_blobs WHERE hash = ANY($1::text[])` and passes only missing hashes to `objectStorage.putBlobs(newBlobs)`.
3. **Remove hardcoded `200 ms` sleep in admin terminal boot**
   - `backend/src/terminal/terminalHandler.ts`: added `runSetupExec(container, cmd)` awaiting exec stream `end`/`error` events (`setupStream.resume()`) and replaced both `setTimeout(res, 200)` calls in `buildAdminGitEnv`.
4. **Direct host `fs.promises` initial workspace populate**
   - `backend/src/sandbox/containerLifecycle.service.ts`: replaced `tar-stream` + `docker exec tar -x` in `populateContainerWorkspace` with parallel host `mkdir` + `writeFile` (including `.run.sh` mode `0o755`), guarded against path traversal.
   - `backend/src/sandbox/workspaceContainer.ts`: updated call site to `populateContainerWorkspace(wsHostDir, filesRes.rows)`.
5. **Reuse shared Redis client in `yjsCache.ts`**
   - `backend/src/utils/yjsCache.ts`: removed its dedicated `new Redis(...)` and reused `redis` exported by `backend/src/utils/redisCache.ts`; `closeYjsCache()` is now a safe no-op.

### B. Top 4 Performance Bottlenecks Fixed
1. **Shared diff-gated terminal watcher** (`backend/src/terminal/terminalWatcher.ts`)
   - Deduplicated to one ref-counted watcher per `workspaceId` (`activeWorkspaceWatchers`).
   - Added `hasFilesystemChanges()` so idle `1.5s` ticks skip `getWorkspaceFilesMap()` completely when disk state matches `lastState`.
2. **Cross-pod CRDT write guard & removed spurious load save** (`backend/src/services/yjsSyncEngine.service.ts`)
   - Guarded `crdtWriteBehindService.bufferCrdtUpdate()` and `this.debouncer.recordEdit()` with `if (origin !== 'redis')` so receiving pods don't double-buffer or trigger duplicate SQL saves.
   - Removed unconditional `doc.debouncer.recordEdit()` after `doc.dbLoaded = true` in `getOrCreateDoc()`.
3. **Non-blocking Redis `SCAN` + `UNLINK`** (`backend/src/utils/redisCache.ts`, `backend/src/utils/yjsCache.ts`)
   - Added `scanKeys(pattern, count)` and batched `unlinkKeys(keys, batchSize)`.
   - Replaced all `redis.keys()` + `redis.del(...)` calls in `deletePattern()`, `clear()`, `getYjsCacheStats()`, and `clearYjsCache()`.
4. **Batched snapshot restore & workspace-scoped pre-flush** (`backend/src/services/workspaceSnapshot.service.ts`)
   - `createSnapshot()` saves open docs for `workspaceId` in parallel and flushes only remaining dirty `crdt:dirty_files` belonging to that workspace (not `flushAllDirtyBuffers()`).
   - `restoreSnapshot()` pre-encodes `Y.Doc` states, runs a single batched `UPDATE files ... FROM unnest(...)` and a single `DELETE FROM file_updates WHERE file_id = ANY($1::uuid[])`, and moves parallel Redis cache invalidations after `COMMIT`.

### C. Dead / Turned-Off Code Removed
1. **LSP completely removed**
   - Deleted: `backend/src/terminal/lspHandler.ts`, `frontend/src/constants/lsp.ts`, `frontend/src/hooks/useLspClient.ts`, `frontend/src/mappers/lspMapper.ts`, `frontend/src/services/MonacoLspAdapter.ts`, `frontend/src/services/LspService.ts`, empty `testing/lsp/`.
   - Cleaned: `websocketServer.service.ts` (`/ws/lsp/` + `/lsp/`), `terminal.types.ts` (`LspConnectionParams`), `pool.ts` (removed `typescript-language-server pyright`), `server.ts`, `cleanupCron.service.ts` (`lsp_` prefix), `CodeEditor.tsx` (hook + badge), `featureFlags.ts` / `featureFlags.test.ts`, `terminal-lsp.spec.ts` (removed `LSP - Language Intelligence` block; kept all terminal tests), `test-utils.ts` (`waitForLspStatus`), plus marketing copy in `AuthPage.tsx` and `DashboardPage.tsx`.
   - Verified zero `\blsp\b` matches in `backend/src`, `frontend/src`, and `diagrams/NexusIDE.excalidraw`.
2. **Removed `ConflictResolver` & `latencyTelemetry`** (previously off in default `DEMO_LIGHT` mode)
   - Deleted: `frontend/src/components/Conflict/ConflictResolver.tsx` (and empty dir), `frontend/src/utils/latencyTelemetry.ts`.
   - Cleaned: `IdePage.tsx`, `TerminalPanel.tsx`, `frontend/src/config/featureFlags.ts` (now only `isDemoLight`, `ENABLE_WEB_PREVIEW`, `ENABLE_TIMELAPSE`), `testing/frontend/featureFlags.test.ts`.

### D. Software Engineering Principles (Phase 1 & Phase 2)
- **Shared path-safety helper**: created `backend/src/utils/workspacePath.ts` (`resolveTargetInsideRoot`, `resolveSafeWorkspacePath`, `assertNoSymlinkEscape`); reused in `terminalSync.ts` and `containerLifecycle.service.ts`.
- **Centralized constants**: created `backend/src/config/constants.ts` (`TERMINAL_CONSTANTS`, `WRITE_BEHIND_CONSTANTS`, `SANDBOX_CONSTANTS`, `SNAPSHOT_CONSTANTS`) and wired into `terminalSync.ts`, `terminalWatcher.ts`, `crdtWriteBehind.service.ts`, `workspaceContainer.ts`, `casGarbageCollector.service.ts`, `snapshot.repository.ts`.
- **Zero raw `console.*` in backend**: replaced all 28 remaining `console.warn` / `console.error` calls across 10 files with `logWarn` / `logError` (only `logger.service.ts`, `disable-logs.ts`, and `cleanup.cli.ts` excluded).
- **Unified graceful shutdown**: exported `stopAllTerminalWatchers()`, `clearPendingNpmInstalls()`, `stopRedisStatsInterval()`, and `stopYjsCacheStatsInterval()`; wired into `gracefulShutdown()` in `backend/src/server.ts`.
- **Targeted DI**: optional constructor deps added to `CrdtWriteBehindService` (`CrdtWriteBehindDeps`) and `CASGarbageCollectorService` (`CasGcDeps`).
- **Repository layer consolidation (`getPool()` in `services/` + `terminal/`: `24 → 6`)**:
  - `websocketServer.service.ts` and `terminalHandler.ts` now use L2-cached `workspaceRepository.findWorkspaceAuth()`, `findCollaboratorRole()`, and `userRepository.findById()`.
  - `yjsSyncEngine.service.ts` and `terminalSync.ts` now use `fileRepository` (keeping named prepared statement `nexus-update-yjs-state` in `file.repository.ts`, and saving an extra `UPDATE` on `dbCreateFile`).
  - Only 6 `getPool()` calls remain in `services/` + `terminal/` (transaction/maintenance runners in `cleanupCron.service.ts`, `crdtCompactor.service.ts`, `workspaceFile.service.ts`, `workspaceSnapshot.service.ts`).

---

## 3. Local Diagrams Status (gitignored)

- `diagrams/NexusIDE.excalidraw`: `8` frames, `700` elements, `fonts=[8]`, `brokenArrows=0` — synced with all changes above (including Frame `07` Bullet Points Defense: L2-cached RBAC, unified graceful shutdown, shared diff-gated watcher, `origin='redis'` write/save guard, `SCAN`/`UNLINK`, SQL dedup before S3 `putBlobs`, batched `unnest` restore, zero LSP).
- `diagrams/InterviewConcepts.excalidraw`: `3` frames, `346` elements, `fonts=[8]`, `brokenArrows=0` — updated `tex_107` (`batched TX restore`).
- `diagrams/MagnusCI.excalidraw`: `4` frames, `231` elements, `fonts=[8]`, `brokenArrows=0` — no changes needed.

---

## 4. Remaining Bottlenecks / Good Next Steps

1. **Commit & push** the uncommitted working tree changes (plus decide whether to keep/ignore `context.md`).
2. **Medium-impact optimizations not yet done:**
   - `backend/src/services/casGarbageCollector.service.ts`: replace correlated `O(B × T × E)` `jsonb_array_elements` `NOT EXISTS` with a single `WITH referenced AS (...)` CTE.
   - `backend/src/services/crdtWriteBehind.service.ts`: batch per-file `INSERT INTO file_updates` inside `flushAllDirtyBuffers` using `unnest(...)`.
   - `backend/src/services/redisPresence.service.ts`: replace `HGET` → `JSON.parse` → `HSET` race in `updateActiveFile` / `updateCursor` with a Lua script or hash fields.
   - `backend/src/repositories/snapshot.repository.ts`: avoid decoding `yjs_state` via `new Y.Doc()` for every file in `createCheckpoint` when `files.content` is already up to date.
   - `backend/src/sandbox/pool.ts`: replace blocking `execSync('docker build ...')` on cold image build.
   - `backend/src/services/cleanupCron.service.ts`: replace sync `fs.readdirSync` / `statSync` / `rmSync` during daily `/tmp` sweep.
3. **Optional cleanups:**
   - Keep `DEMO_LIGHT` backend flags (`enableWarmPool`, `enableDockerCgroups`, `enableWriteBehind`, `enableMerkleCompaction`, `enableWorkerPool`, `enableMetrics`) — they are **not** dead code; they run in full/production mode.
   - Run full Playwright E2E + stress suite when ready (`bash scripts/test.sh`).
   - Rename `testing/e2e/terminal-lsp.spec.ts` → `terminal.spec.ts` (and update `testing/playwright.config.ts`) if desired.
