# Security Policy

## Reporting a Vulnerability

If you find a security issue in NexusIDE, please report it privately rather than opening a public issue. Open a GitHub Security Advisory on this repository or reach out directly via the maintainer's GitHub profile (`@AmanKashyapp07`).

## Supported Scope & Known v1 Limitations

NexusIDE v1 is built for local development and controlled demo environments — **not** untrusted public multi-tenant hosting. Current known limitations:

- **Container isolation:** Docker sandboxes share the host kernel, run as `root`, mount the parent `WORKSPACE_DATA_DIR:/workspaces` and shared `HISTORY_DIR:/history`, and use default bridge networking. Cgroup caps (`1 GB` RAM, `0` swap, `1.5` CPU, `500` PIDs, `256 MB` `/tmp`, `CapDrop: ['ALL']`) are disabled when `DEMO_LIGHT=true`.
- **Token storage:** `users.github_token` is currently stored in plaintext in PostgreSQL (no encryption at rest in v1).
- **Rate limiting:** No Express rate-limiter middleware is currently mounted on API routes.

Hardening roadmap for multi-tenant production: per-workspace bind mounts, non-root container UIDs, restricted egress, encrypted tokens at rest, API rate limiting, and microVM isolation (Firecracker / gVisor).
