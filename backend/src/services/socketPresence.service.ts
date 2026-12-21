import type { Server as SocketIOServer, Socket } from 'socket.io';
import { redisPresenceService } from './redisPresence.service.js';
import { logCatch, logDebug } from './logger.service.js';

export interface PresenceMember {
   userId: string;
   username: string;
   color: string;
   activeFileId: string | null;
}

const workspacePresence = new Map<string, Map<string, PresenceMember>>();
const PRESENCE_COLORS = ['#ef4444', '#f97316', '#eab308', '#22c55e', '#06b6d4', '#3b82f6', '#a855f7', '#ec4899'];

const getColor = (username: string): string => {
   const hash = [...username].reduce((h, c) => c.charCodeAt(0) + ((h << 5) - h), 0);
   return PRESENCE_COLORS[Math.abs(hash) % PRESENCE_COLORS.length]!;
};

export const broadcastPresence = async (io: SocketIOServer, wsId: string): Promise<void> => {
   const redisMembers = await redisPresenceService.getWorkspacePresence(wsId);
   const localMembers = Array.from(workspacePresence.get(wsId)?.values() || []);
   const memberMap = new Map<string, PresenceMember>();
   for (const m of localMembers) memberMap.set(m.userId, m);
   for (const m of redisMembers) {
      if (!memberMap.has(m.userId)) memberMap.set(m.userId, m);
   }
   const merged = Array.from(memberMap.values());
   io.to(`presence-${wsId}`).emit('workspace-presence-update', merged);
};

export function setupSocketPresenceHandlers(io: SocketIOServer, socket: Socket): void {
   socket.on('join-workspace', ({ workspaceId }: { workspaceId: string }) => {
      const user = socket.data.user as { id: string; username?: string } | undefined;
      if (!user || !workspaceId) return;
      socket.data.presenceWorkspaceId = workspaceId;
      socket.join(`presence-${workspaceId}`);
      
      const member: PresenceMember = {
         userId: user.id,
         username: user.username || 'unknown',
         color: getColor(user.username || 'unknown'),
         activeFileId: null
      };

      if (!workspacePresence.has(workspaceId)) workspacePresence.set(workspaceId, new Map());
      workspacePresence.get(workspaceId)!.set(socket.id, member);
      
      // Sync with distributed Redis presence mesh
      redisPresenceService.setUserPresence(workspaceId, socket.id, member).catch(logCatch('[Presence] setUserPresence failed:'));

      broadcastPresence(io, workspaceId);
      socket.emit('file-tree-update');
   });

   socket.on('active-file-change', ({ activeFileId }: { activeFileId: string | null }) => {
      const wsId = socket.data.presenceWorkspaceId as string | undefined;
      if (!wsId) return;
      const member = workspacePresence.get(wsId)?.get(socket.id);
      if (member) { 
         member.activeFileId = activeFileId; 
         redisPresenceService.updateActiveFile(wsId, socket.id, activeFileId).catch(logCatch('[Presence] updateActiveFile failed:'));
         broadcastPresence(io, wsId); 
      }
   });

   socket.on('broadcast-file-tree', ({ workspaceId }: { workspaceId: string }) => {
      const user = socket.data.user;
      if (!user || !workspaceId) return;
      io.to(`presence-${workspaceId}`).emit('file-tree-update');
   });

   socket.on('user-typing', ({ workspaceId }: { workspaceId: string }) => {
      const user = socket.data.user as { id: string } | undefined;
      if (!user || !workspaceId) return;
      socket.to(`presence-${workspaceId}`).emit('user-typing', { userId: user.id });
   });

   socket.on('workspace-heartbeat', ({ workspaceId }: { workspaceId: string }) => {
      const user = socket.data.user as { id: string } | undefined;
      if (!user || !workspaceId) return;
      import('../sandbox/workspaceContainer.js').then(({ touchWorkspaceActivity }) => {
         try {
            touchWorkspaceActivity(user.id, workspaceId);
         } catch (touchErr: unknown) {
            logDebug('[Presence]', 'touchWorkspaceActivity failed:', touchErr instanceof Error ? touchErr.message : String(touchErr));
         }
      }).catch(logCatch('[Presence] workspaceContainer import failed:'));
   });

   socket.on('leave-workspace', () => {
      const wsId = socket.data.presenceWorkspaceId as string | undefined;
      if (wsId) {
         socket.leave(`presence-${wsId}`);
         workspacePresence.get(wsId)?.delete(socket.id);
         if (workspacePresence.get(wsId)?.size === 0) workspacePresence.delete(wsId);
         redisPresenceService.removeUserPresence(wsId, socket.id).catch(logCatch('[Presence] removeUserPresence failed:'));
         broadcastPresence(io, wsId);
         socket.data.presenceWorkspaceId = undefined;
      }
   });

   socket.on('disconnect', () => {
      const wsId = socket.data.presenceWorkspaceId as string | undefined;
      if (wsId) {
         workspacePresence.get(wsId)?.delete(socket.id);
         if (workspacePresence.get(wsId)?.size === 0) workspacePresence.delete(wsId);
         redisPresenceService.removeUserPresence(wsId, socket.id).catch(logCatch('[Presence] removeUserPresence failed:'));
         broadcastPresence(io, wsId);
      }
   });
}
