import { Router, Response } from 'express';
import type { ClientRequest, IncomingMessage } from 'http';
import { createProxyMiddleware } from 'http-proxy-middleware';
import { requireWorkspaceRole, WorkspaceAuthRequest } from '../middleware/workspaceAuth.js';
import { getRunningContainerRef, getRunningContainerRefByWorkspaceId, touchWorkspaceActivity } from '../sandbox/workspaceContainer.js';
import { PREVIEW_FALLBACK_HTML } from '../utils/previewFallback.utils.js';

interface ProxyRequestLike extends IncomingMessage {
   originalUrl?: string;
   url?: string;
   protocol?: string;
   params?: { id?: string };
   user?: { id?: string };
   headers: IncomingMessage['headers'];
}

const PREVIEW_PORTS = [3000, 5000, 8000, 5173, 8080];
const router = Router();

function extractTargetPort(reqUrl: string, referer?: string): number {
   const portMatch = reqUrl.match(/\/preview[\/:\-](port[\/:\-])?(\d{2,5})/i) || reqUrl.match(/[\?&]port=(\d{2,5})/i);
   if (portMatch) {
      return parseInt(portMatch[2] || portMatch[1] || '3000', 10);
   }
   if (referer) {
      const refPortMatch = referer.match(/\/preview[\/:\-](port[\/:\-])?(\d{2,5})/i) || referer.match(/[\?&]port=(\d{2,5})/i);
      if (refPortMatch) {
         return parseInt(refPortMatch[2] || refPortMatch[1] || '3000', 10);
      }
   }
   return 3000;
}

router.post('/:id/heartbeat', requireWorkspaceRole('viewer'), (req: WorkspaceAuthRequest, res: Response) => {
   if (req.user) touchWorkspaceActivity(req.user.id, req.params.id as string);
   res.json({ success: true });
});

router.get('/:id/preview/ports', requireWorkspaceRole('viewer'), (req: WorkspaceAuthRequest, res: Response) => {
   const wsId = req.params.id as string;
   const userId = req.user?.id;
   const ref = (userId ? getRunningContainerRef(userId, wsId) : null) || getRunningContainerRefByWorkspaceId(wsId);

   if (!ref) {
      return res.json({ ports: PREVIEW_PORTS, activePorts: [3000] });
   }

   return res.json({
      workspaceId: wsId,
      ports: PREVIEW_PORTS,
      activePorts: ref.hostPort ? PREVIEW_PORTS : [3000],
      containerIP: ref.containerIP || 'localhost'
   });
});

router.use('/:id/preview', requireWorkspaceRole('viewer'), (req, res, next) => {
   const url = new URL(req.originalUrl, `http://${req.headers.host || 'localhost'}`);
   const hasIdePrefix = url.pathname.startsWith('/ide');
   const prefix = hasIdePrefix ? '' : ((req.headers['x-forwarded-prefix'] as string) || (req.baseUrl?.startsWith('/ide') || req.headers.referer?.includes('/ide/') ? '/ide' : ''));
   if (req.query.token) {
      res.cookie('preview_token', req.query.token, { path: '/', httpOnly: true, sameSite: 'lax' });
      url.searchParams.delete('token');
      return res.redirect(`${prefix}${url.pathname}${url.search}`);
   }
   if (url.pathname.endsWith('/preview')) {
      return res.redirect(`${prefix}${url.pathname}/${url.search}`);
   }
   next();
}, createProxyMiddleware({
   target: 'http://localhost',
   changeOrigin: true,
   ws: false,
   router: (req: unknown) => {
      const proxyReq = req as ProxyRequestLike;
      const reqUrl = proxyReq.originalUrl || proxyReq.url || '';
      const wsId = reqUrl.match(/\/api\/workspace\/([^\/]+)\/preview/)?.[1] || proxyReq.params?.id;
      const userId = proxyReq.user?.id;
      const ref = (userId && wsId ? getRunningContainerRef(userId, wsId) : null) || (wsId ? getRunningContainerRefByWorkspaceId(wsId) : null);
      if (!ref) return 'http://localhost:1';

      const requestedPort = extractTargetPort(reqUrl, proxyReq.headers?.referer);
      if (requestedPort === 3000 && ref.hostPort) {
         return `http://localhost:${ref.hostPort}`;
      }
      if (ref.containerIP) {
         return `http://${ref.containerIP}:${requestedPort}`;
      }
      return ref.hostPort ? `http://localhost:${ref.hostPort}` : 'http://localhost:1';
   },
   pathRewrite: (rawPath: string, req: unknown) => {
      const proxyReq = req as ProxyRequestLike;
      const reqUrl = proxyReq.originalUrl || proxyReq.url || rawPath || '';
      const wsId = reqUrl.match(/\/api\/workspace\/([^\/]+)\/preview/)?.[1] || proxyReq.params?.id;
      const rewritten = rawPath
         .replace(new RegExp(`^.*\\/api\\/workspace\\/${wsId || '[^\\/]+'}\\/preview([\\/:-](port[\\/:-])?\\d{2,5})?`), '')
         .replace(/^[\/:-]?(port[\/:-])?\d{2,5}/i, '')
         .replace(/[\?&]port=\d{2,5}/i, '');
      return rewritten === '' ? '/' : (rewritten.startsWith('/') ? rewritten : `/${rewritten}`);
   },
   on: {
      proxyReq: (proxyReq: ClientRequest, req: unknown) => {
         const typedReq = req as ProxyRequestLike;
         const targetPort = String(extractTargetPort(typedReq.originalUrl || typedReq.url || '', typedReq.headers?.referer));
         proxyReq.setHeader('X-Forwarded-Port', targetPort);
         proxyReq.setHeader('X-Forwarded-Proto', typedReq.protocol || 'http');
         proxyReq.setHeader('X-Forwarded-Prefix', `/api/workspace/${typedReq.params?.id || 'ws'}/preview`);
      },
      error: (_err: unknown, _req: unknown, res: unknown) => {
         const httpRes = res as Response | undefined;
         if (httpRes && !httpRes.headersSent) {
            httpRes.writeHead(502, { 'Content-Type': 'text/html' });
            httpRes.end(PREVIEW_FALLBACK_HTML);
         }
      }
   }
}));

export default router;
