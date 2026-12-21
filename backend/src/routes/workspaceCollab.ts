import { Router, Response } from 'express';
import { requireWorkspaceRole, WorkspaceAuthRequest } from '../middleware/workspaceAuth.js';
import { workspaceRepository } from '../repositories/workspace.repository.js';
import { userRepository } from '../repositories/user.repository.js';
import { asyncHandler, BadRequestError, NotFoundError } from '../utils/errors.js';
import { asRecord, requireEnum, requireString } from '../utils/validate.js';

const ROLES = ['viewer', 'editor', 'admin'] as const;
const router = Router();

router.get(
   '/:id/collaborators',
   requireWorkspaceRole('viewer'),
   asyncHandler(async (req: WorkspaceAuthRequest, res: Response) => {
      const collaborators = await workspaceRepository.getCollaborators(req.params.id as string);
      res.json(collaborators);
   })
);

router.post(
   '/:id/collaborators',
   requireWorkspaceRole('admin'),
   asyncHandler(async (req: WorkspaceAuthRequest, res: Response) => {
      const body = asRecord(req.body);
      const usernameOrEmail = requireString(body.usernameOrEmail, 'usernameOrEmail', { min: 1, max: 255, trim: true });
      const role = requireEnum(body.role, ROLES, 'role');

      const user = await userRepository.findByUsernameOrEmail(usernameOrEmail, usernameOrEmail);
      if (!user) throw new NotFoundError('User not found');

      const workspaceId = req.params.id as string;
      const ws = await workspaceRepository.findWorkspaceOwner(workspaceId);
      if (ws?.owner_id === user.id) {
         throw new BadRequestError('Creator is implicitly admin');
      }

      const collaborator = await workspaceRepository.upsertCollaborator(workspaceId, user.id, role);
      res.json(collaborator);
   })
);

router.put(
   '/:id/collaborators/:userId',
   requireWorkspaceRole('admin'),
   asyncHandler(async (req: WorkspaceAuthRequest, res: Response) => {
      const body = asRecord(req.body);
      const role = requireEnum(body.role, ROLES, 'role');
      const updated = await workspaceRepository.updateCollaboratorRole(
         req.params.id as string,
         req.params.userId as string,
         role
      );
      if (!updated) throw new NotFoundError('Collaborator not found');
      res.json(updated);
   })
);

router.delete(
   '/:id/collaborators/:userId',
   requireWorkspaceRole('admin'),
   asyncHandler(async (req: WorkspaceAuthRequest, res: Response) => {
      const success = await workspaceRepository.deleteCollaborator(
         req.params.id as string,
         req.params.userId as string
      );
      if (!success) throw new NotFoundError('Collaborator not found');
      res.json({ success: true });
   })
);

export default router;
