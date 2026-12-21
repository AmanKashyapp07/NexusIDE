import { Router, Response } from 'express';
import { createHash } from 'crypto';
import { requireWorkspaceRole, WorkspaceAuthRequest } from '../middleware/workspaceAuth.js';
import {
   getWorkspaceFiles,
   createWorkspaceFile,
   getFileContent,
   getFileHistory,
   updateFileContent,
   deleteWorkspaceFile,
   getFileConflicts,
   resolveFileConflict
} from '../services/workspaceFile.service.js';
import { asyncHandler, BadRequestError, NotFoundError } from '../utils/errors.js';
import { asRecord, optionalString, requireEnum, requireString } from '../utils/validate.js';

const FILE_TYPES = ['file', 'directory'] as const;
const router = Router();

function rethrowNotFound(err: unknown): never {
   if (err instanceof Error && (err.message === 'File not found' || err.message === 'No history found for this file')) {
      throw new NotFoundError(err.message);
   }
   throw err;
}

router.get(
   '/:id/files',
   requireWorkspaceRole('viewer'),
   asyncHandler(async (req: WorkspaceAuthRequest, res: Response) => {
      const files = await getWorkspaceFiles(req.params.id as string);
      const jsonStr = JSON.stringify(files);
      const etag = `"${createHash('md5').update(jsonStr).digest('hex')}"`;
      res.setHeader('ETag', etag);

      if (req.headers['if-none-match'] === etag) {
         return res.status(304).end();
      }

      res.setHeader('Content-Type', 'application/json');
      res.send(jsonStr);
   })
);

router.post(
   '/:id/files',
   requireWorkspaceRole('editor'),
   asyncHandler(async (req: WorkspaceAuthRequest, res: Response) => {
      const body = asRecord(req.body);
      const name = requireString(body.name, 'name', { min: 1, max: 255 });
      const type = requireEnum(body.type, FILE_TYPES, 'type');
      const parentId = optionalString(body.parent_id, 'parent_id', { allowNull: true });
      const language = optionalString(body.language, 'language', { max: 64, allowNull: true });

      try {
         const newFile = await createWorkspaceFile(req.params.id as string, name, type, parentId || null, language);
         res.status(201).json(newFile);
      } catch (err: unknown) {
         const pgErr = err as { code?: string };
         if (pgErr.code === '23505') {
            throw new BadRequestError('Duplicate file name');
         }
         throw err;
      }
   })
);

router.get(
   '/:id/files/:fileId/content',
   requireWorkspaceRole('viewer'),
   asyncHandler(async (req: WorkspaceAuthRequest, res: Response) => {
      try {
         const content = await getFileContent(req.params.id as string, req.params.fileId as string);
         res.json({ content });
      } catch (err: unknown) {
         rethrowNotFound(err);
      }
   })
);

router.get(
   '/:id/files/:fileId/history',
   requireWorkspaceRole('viewer'),
   asyncHandler(async (req: WorkspaceAuthRequest, res: Response) => {
      try {
         const history = await getFileHistory(req.params.id as string, req.params.fileId as string);
         res.json(history);
      } catch (err: unknown) {
         rethrowNotFound(err);
      }
   })
);

router.put(
   '/:id/files/:fileId',
   requireWorkspaceRole('editor'),
   asyncHandler(async (req: WorkspaceAuthRequest, res: Response) => {
      const body = asRecord(req.body);
      const content = optionalString(body.content, 'content', { allowNull: true }) ?? '';
      await updateFileContent(req.params.id as string, req.params.fileId as string, content);
      res.json({ success: true });
   })
);

router.delete(
   '/:id/files/:fileId',
   requireWorkspaceRole('editor'),
   asyncHandler(async (req: WorkspaceAuthRequest, res: Response) => {
      await deleteWorkspaceFile(req.params.id as string, req.params.fileId as string);
      res.json({ success: true });
   })
);

router.get(
   '/:id/files/:fileId/conflicts',
   requireWorkspaceRole('viewer'),
   asyncHandler(async (req: WorkspaceAuthRequest, res: Response) => {
      try {
         const conflicts = await getFileConflicts(req.params.id as string, req.params.fileId as string);
         res.json(conflicts);
      } catch (err: unknown) {
         rethrowNotFound(err);
      }
   })
);

router.post(
   '/:id/files/:fileId/conflicts/resolve',
   requireWorkspaceRole('editor'),
   asyncHandler(async (req: WorkspaceAuthRequest, res: Response) => {
      const { id: workspaceId, fileId } = req.params as { id: string; fileId: string };
      const body = asRecord(req.body);
      if (typeof body.resolvedContent !== 'string') {
         throw new BadRequestError('Missing resolvedContent');
      }

      try {
         await resolveFileConflict(workspaceId, fileId, body.resolvedContent, req.user?.id);
         res.json({ success: true });
      } catch (err: unknown) {
         rethrowNotFound(err);
      }
   })
);

export default router;
