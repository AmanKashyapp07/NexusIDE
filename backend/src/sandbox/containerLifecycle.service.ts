import { mkdir, writeFile } from 'fs/promises';
import * as path from 'path';
import type Docker from 'dockerode';
import type { QueryResultRow } from 'pg';
import { logCatch } from '../services/logger.service.js';
import { resolveTargetInsideRoot } from '../utils/workspacePath.js';

export const RUN_SCRIPT = `#!/bin/sh
if [ -z "$1" ]; then echo "Usage: run <filename>"; exit 1; fi
file="$1"; ext="\${file##*.}"
case "$ext" in
  py) python3 "$file" ;;
  js) node "$file" ;;
  c) gcc "$file" -o /tmp/a.out && /tmp/a.out ;;
  cpp) g++ "$file" -o /tmp/a.out && /tmp/a.out ;;
  java) javac "$file" -d /tmp && java -cp /tmp "\${file%.*}" ;;
  sh) sh "$file" ;;
  *) echo "Unsupported: .$ext"; exit 1 ;;
esac`;

export interface FileRecord extends QueryResultRow {
   type: string;
   content?: string | null;
   path: string;
}

export async function populateContainerWorkspace(
   wsHostDir: string,
   files: FileRecord[]
): Promise<void> {
   const wsRoot = path.resolve(wsHostDir);
   await mkdir(wsRoot, { recursive: true });

   const dirTasks: Promise<unknown>[] = [];
   const fileRecords: FileRecord[] = [];
   const ensuredDirs = new Set<string>([wsRoot]);

   for (const file of files) {
      if (file.type === 'file') {
         fileRecords.push(file);
      } else {
         const targetDir = resolveTargetInsideRoot(wsRoot, file.path);
         if (!ensuredDirs.has(targetDir)) {
            ensuredDirs.add(targetDir);
            dirTasks.push(mkdir(targetDir, { recursive: true }));
         }
      }
   }

   for (const file of fileRecords) {
      const parentDir = path.dirname(resolveTargetInsideRoot(wsRoot, file.path));
      if (!ensuredDirs.has(parentDir)) {
         ensuredDirs.add(parentDir);
         dirTasks.push(mkdir(parentDir, { recursive: true }));
      }
   }

   if (dirTasks.length > 0) {
      await Promise.all(dirTasks);
   }

   const writeTasks: Promise<unknown>[] = fileRecords.map((file) => {
      const targetPath = resolveTargetInsideRoot(wsRoot, file.path);
      return writeFile(targetPath, file.content || '', 'utf8');
   });
   writeTasks.push(
      writeFile(path.join(wsRoot, '.run.sh'), RUN_SCRIPT, { encoding: 'utf8', mode: 0o755 })
   );

   await Promise.all(writeTasks);
}

export async function runContainerSetupScripts(
   container: Docker.Container,
   wsContainerPath: string
): Promise<void> {
   const setupExec = await container.exec({ 
      Cmd: ['sh', '-c', `cp ${wsContainerPath}/.run.sh /usr/local/bin/run && chmod +x /usr/local/bin/run && rm -f ${wsContainerPath}/.run.sh`] 
   });
   const setupStream = await setupExec.start({ hijack: true, stdin: false });
   await new Promise<void>((res) => { 
      setupStream.on('end', res); 
      setupStream.on('error', res); 
   });

   const installExec = await container.exec({ 
      Cmd: ['sh', '-c', `cd ${wsContainerPath} && if [ -f package.json ] && [ ! -d node_modules ]; then npm install; fi`] 
   });
   installExec.start({ Detach: true, hijack: false }).catch(logCatch('[ContainerLifecycle] Background npm install skipped:'));
}
