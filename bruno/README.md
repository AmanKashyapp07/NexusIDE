# NexusIDE Bruno API Collection

Git-tracked HTTP smoke, contract, ETag, snapshot, and RBAC matrix collection for the NexusIDE backend (`:4000`).

## Covered flows
1. `01-auth`: test-login for owner/editor/viewer/outsider, `/api/auth/me` with and without JWT.
2. `02-workspace`: create, read, list, and rename a temporary workspace.
3. `03-files-and-etag`: create directory/file, reject invalid `type: "folder"` (verifying `['file', 'directory']`), update/read content, verify `ETag` / `304 Not Modified`, inspect history, detect and resolve merge conflicts, verify post-resolve cache invalidation, and delete a temporary file (verifying `404` after delete).
4. `04-rbac-matrix`: private access denial, viewer/editor/owner permissions, collaborator removal revocation, collaborator listing, and role downgrade (`PUT`) revocation.
5. `05-snapshots`: create, edit, list, diff, restore, and verify restored content.
6. `06-preview-and-metrics`: heartbeat, preview ports, Prometheus `/api/metrics`, and workspace zip export.
7. `07-cleanup`: delete the temporary workspace created by the run.

## Note on WebSockets
Bruno CLI skips `ws-request` and `grpc-request` items. Keep Yjs CRDT and PTY WebSocket checks in Vitest/Playwright, and use the Bruno desktop app for manual WebSocket inspection.

## Run locally
With NexusIDE running on `http://localhost:4000`:

```bash
npm run test:api
```

Or run directly with `npx`:

```bash
cd bruno && npx --yes @usebruno/cli run --env Local
```

Or with Docker:

```bash
docker run --network host -v "$(pwd)/bruno:/bruno" usebruno/cli run --env Local
```
