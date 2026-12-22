import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import {
  resolveSafeWorkspacePath,
  markFileAsWritten,
  isInWriteCooldown,
  invalidateFilePathCache,
} from '../../backend/src/terminal/terminalSync';

describe('TerminalSync Bind-Mount Optimizations', () => {
  let tmpBase: string;

  beforeEach(async () => {
    tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-sync-test-'));
  });

  afterEach(async () => {
    await fs.rm(tmpBase, { recursive: true, force: true });
  });

  it('resolves valid relative workspace paths inside WORKSPACE_DATA_DIR', () => {
    const resolved = resolveSafeWorkspacePath('ws-123', 'src/components/App.tsx', tmpBase);
    expect(resolved).toBe(path.resolve(tmpBase, 'ws-123', 'src/components/App.tsx'));
  });

  it('blocks directory traversal, absolute paths, null bytes, and invalid workspaceIds', () => {
    expect(() => resolveSafeWorkspacePath('ws-123', '../other-ws/secret.txt', tmpBase)).toThrow('Directory traversal block');
    expect(() => resolveSafeWorkspacePath('ws-123', '/etc/passwd', tmpBase)).toThrow('Directory traversal block');
    expect(() => resolveSafeWorkspacePath('ws-123', 'src/file\0.ts', tmpBase)).toThrow('Directory traversal block');
    expect(() => resolveSafeWorkspacePath('../escape', 'index.js', tmpBase)).toThrow('Invalid workspace identifier');
    expect(() => resolveSafeWorkspacePath('ws/sub', 'index.js', tmpBase)).toThrow('Invalid workspace identifier');
  });

  it('tracks write cooldown markers to avoid watcher echo loops', () => {
    markFileAsWritten('ws-cooldown', 'src/main.ts');
    expect(isInWriteCooldown('ws-cooldown', 'src/main.ts')).toBe(true);
    expect(isInWriteCooldown('ws-cooldown', 'src/other.ts')).toBe(false);
  });

  it('exposes invalidateFilePathCache without throwing for file or workspace scopes', () => {
    expect(() => invalidateFilePathCache('ws-123', 'file-1')).not.toThrow();
    expect(() => invalidateFilePathCache('ws-123')).not.toThrow();
  });
});
