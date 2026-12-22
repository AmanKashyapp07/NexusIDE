import { realpath } from 'fs/promises';
import * as path from 'path';

export function resolveTargetInsideRoot(wsRoot: string, relativePath: string): string {
   if (
      !relativePath ||
      relativePath.includes('..') ||
      relativePath.startsWith('/') ||
      relativePath.includes('\0')
   ) {
      throw new Error('Directory traversal block');
   }
   const resolvedRoot = path.resolve(wsRoot);
   const resolved = path.resolve(resolvedRoot, relativePath);
   if (!resolved.startsWith(resolvedRoot + path.sep)) {
      throw new Error('Directory traversal block');
   }
   return resolved;
}

export function resolveSafeWorkspacePath(
   workspaceId: string,
   relativePath: string,
   baseDir: string
): string {
   if (
      !workspaceId ||
      workspaceId.includes('..') ||
      workspaceId.includes('/') ||
      workspaceId.includes('\\') ||
      workspaceId.includes('\0')
   ) {
      throw new Error('Invalid workspace identifier');
   }
   const wsRoot = path.resolve(baseDir, workspaceId);
   return resolveTargetInsideRoot(wsRoot, relativePath);
}

export async function assertNoSymlinkEscape(wsRoot: string, targetPath: string): Promise<void> {
   const realRoot = await realpath(wsRoot);
   const parentDir = path.dirname(targetPath);
   try {
      const realParent = await realpath(parentDir);
      if (realParent !== realRoot && !realParent.startsWith(realRoot + path.sep)) {
         throw new Error('Directory traversal block (symlink parent)');
      }
   } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
   }
   try {
      const realTarget = await realpath(targetPath);
      if (realTarget !== realRoot && !realTarget.startsWith(realRoot + path.sep)) {
         throw new Error('Directory traversal block (symlink target)');
      }
   } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
   }
}
