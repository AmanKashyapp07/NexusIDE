import { Router, Response } from 'express';
import { requireWorkspaceRole, WorkspaceAuthRequest } from '../middleware/workspaceAuth.js';
import {
   createSnapshot,
   listSnapshots,
   getSnapshotFilesWithDiff,
   restoreSnapshot
} from '../services/workspaceSnapshot.service.js';
import { asyncHandler, NotFoundError, UnauthorizedError } from '../utils/errors.js';
import { asRecord, optionalString } from '../utils/validate.js';

const router = Router();

router.post(
   ['/:id/snapshot', '/:id/snapshots'],
   requireWorkspaceRole('admin'),
   asyncHandler(async (req: WorkspaceAuthRequest, res: Response) => {
      const workspaceId = req.params.id as string;
      const userId = req.user?.id;
      if (!userId) throw new UnauthorizedError();

      const body = req.body ? asRecord(req.body) : {};
      const label = optionalString(body.label, 'label', { max: 120, allowNull: true });
      const snapshot = await createSnapshot(workspaceId, userId, label);
      res.status(201).json(snapshot);
   })
);

router.get(
   ['/:id/snapshot', '/:id/snapshots'],
   requireWorkspaceRole('viewer'),
   asyncHandler(async (req: WorkspaceAuthRequest, res: Response) => {
      const snapshots = await listSnapshots(req.params.id as string);
      res.json(snapshots);
   })
);

router.get(
   ['/:id/snapshot/:snapshotId/files', '/:id/snapshots/:snapshotId/files'],
   requireWorkspaceRole('viewer'),
   asyncHandler(async (req: WorkspaceAuthRequest, res: Response) => {
      const { id: workspaceId, snapshotId } = req.params as { id: string; snapshotId: string };
      try {
         const files = await getSnapshotFilesWithDiff(workspaceId, snapshotId);
         res.json(files);
      } catch (err: unknown) {
         if (err instanceof Error && err.message === 'Snapshot not found') {
            throw new NotFoundError('Snapshot not found');
         }
         throw err;
      }
   })
);

router.post(
   ['/:id/snapshot/:snapshotId/restore', '/:id/snapshots/:snapshotId/restore'],
   requireWorkspaceRole('admin'),
   asyncHandler(async (req: WorkspaceAuthRequest, res: Response) => {
      const { id: workspaceId, snapshotId } = req.params as { id: string; snapshotId: string };
      try {
         const result = await restoreSnapshot(workspaceId, snapshotId);
         res.json(result);
      } catch (err: unknown) {
         if (err instanceof Error && err.message === 'Snapshot not found') {
            throw new NotFoundError('Snapshot not found');
         }
         throw err;
      }
   })
);

export default router;
