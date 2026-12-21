import { Router, Response } from 'express';
import * as path from 'path';
import { rmSync, existsSync } from 'fs';
import { ZipArchive } from 'archiver';
import type { AuthRequest } from '../middleware/auth.js';
import { requireWorkspaceRole, WorkspaceAuthRequest } from '../middleware/workspaceAuth.js';
import { releaseWorkspaceContainer } from '../sandbox/workspaceContainer.js';
import { WORKSPACE_DATA_DIR } from '../sandbox/pool.js';
import { cancelAndEvictWorkspaceDocs } from '../docsRegistry.js';
import { workspaceRepository } from '../repositories/workspace.repository.js';
import { fileRepository } from '../repositories/file.repository.js';
import { asyncHandler, ForbiddenError, NotFoundError, UnauthorizedError } from '../utils/errors.js';
import { asRecord, optionalString } from '../utils/validate.js';
import { logCatch } from '../services/logger.service.js';

import workspaceSnapshotsRouter from './workspaceSnapshots.js';
import workspaceCollabRouter from './workspaceCollab.js';
import workspaceFilesRouter from './workspaceFiles.js';
import workspacePreviewRouter from './workspacePreview.js';

const router = Router();

router.get('/', asyncHandler(async (req: AuthRequest, res: Response) => {
   if (!req.user?.id) throw new UnauthorizedError();
   const workspaces = await workspaceRepository.getUserWorkspaces(req.user.id);
   res.json(workspaces);
}));

router.post('/', asyncHandler(async (req: AuthRequest, res: Response) => {
   const userId = req.user?.id;
   if (!userId) throw new UnauthorizedError();

   const body = asRecord(req.body);
   const id = optionalString(body.id, 'id', { allowNull: true });
   const title = optionalString(body.title, 'title', { max: 200, allowNull: true });

   if (id) {
      const checkRes = await workspaceRepository.findWorkspaceWithUserAccess(id, userId);
      if (!checkRes) throw new NotFoundError('Workspace not found');
      if (checkRes.owner_id !== userId && checkRes.role !== 'admin') {
         throw new ForbiddenError('Forbidden');
      }
      const updated = await workspaceRepository.updateWorkspaceTitle(id, title || 'Untitled');
      return res.json(updated);
   }

   const created = await workspaceRepository.createWorkspace(userId, title || 'Untitled Project');
   res.json(created);
}));

router.get('/default', asyncHandler(async (req: AuthRequest, res: Response) => {
   if (!req.user?.id) throw new UnauthorizedError();
   let ws = await workspaceRepository.findFirstUserWorkspace(req.user.id);
   if (!ws) {
      ws = await workspaceRepository.createWorkspace(req.user.id, 'My First Sandbox');
   }
   res.json(ws);
}));

router.get('/:id', requireWorkspaceRole('viewer'), asyncHandler(async (req: WorkspaceAuthRequest, res: Response) => {
   const ws = await workspaceRepository.findWorkspaceById(req.params.id as string);
   if (!ws) throw new NotFoundError('Workspace not found');
   res.json({ ...ws, userRole: req.workspaceRole });
}));

router.get('/:id/export', requireWorkspaceRole('viewer'), asyncHandler(async (req: WorkspaceAuthRequest, res: Response) => {
   const ws = await workspaceRepository.findWorkspaceTitle(req.params.id as string);
   if (!ws) throw new NotFoundError('Workspace not found');

   const files = await fileRepository.getFlattenedFilePaths(req.params.id as string);
   const fileRows = files.filter(f => f.type === 'file');

   res.attachment(`${ws.title.replace(/[^a-z0-9]/gi, '_').toLowerCase()}.zip`);
   const archive = new ZipArchive({ zlib: { level: 9 } });
   archive.pipe(res);
   fileRows.forEach(f => archive.append(f.content || '', { name: f.path }));
   archive.finalize();
}));

router.delete('/:id', asyncHandler(async (req: AuthRequest, res: Response) => {
   if (!req.user?.id) throw new UnauthorizedError();
   const id = req.params.id as string;

   const ws = await workspaceRepository.findWorkspaceOwner(id);
   if (!ws) throw new NotFoundError('Workspace not found');
   if (ws.owner_id !== req.user.id) throw new ForbiddenError('Forbidden');

   await workspaceRepository.deleteWorkspace(id);
   await cancelAndEvictWorkspaceDocs(id).catch(logCatch('[WorkspaceDelete] Doc eviction skipped:'));
   await releaseWorkspaceContainer(req.user.id, id).catch(logCatch('[WorkspaceDelete] Container release skipped:'));

   const wsHostDir = path.join(WORKSPACE_DATA_DIR, id);
   if (existsSync(wsHostDir)) {
      rmSync(wsHostDir, { recursive: true, force: true });
   }

   res.json({ success: true });
}));

router.use('/', workspaceSnapshotsRouter);
router.use('/', workspaceCollabRouter);
router.use('/', workspaceFilesRouter);
router.use('/', workspacePreviewRouter);

export default router;
