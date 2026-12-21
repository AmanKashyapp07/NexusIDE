import { Router } from 'express';
import { getJwtSecret } from '../config/auth.js';
import jwt from 'jsonwebtoken';
import axios from 'axios';
import { userRepository } from '../repositories/user.repository.js';
import { asyncHandler, BadRequestError, NotFoundError, UnauthorizedError } from '../utils/errors.js';
import { asRecord, requireString } from '../utils/validate.js';
import { logError } from '../services/logger.service.js';

interface GitHubEmail {
   email: string;
   primary: boolean;
}

interface GitHubUserResponse {
   id: number;
   login: string;
   avatar_url: string;
}

const router = Router();

router.get('/github', (_req, res) => {
   const GITHUB_CLIENT_ID = process.env.GITHUB_CLIENT_ID || '';
   const redirectUri = `https://github.com/login/oauth/authorize?client_id=${GITHUB_CLIENT_ID}&scope=user:email,repo`;
   res.redirect(redirectUri);
});

router.get('/github/callback', asyncHandler(async (req, res) => {
   const GITHUB_CLIENT_ID = process.env.GITHUB_CLIENT_ID || '';
   const GITHUB_CLIENT_SECRET = process.env.GITHUB_CLIENT_SECRET || '';
   const code = req.query.code as string | undefined;
   if (!code) {
      return res.status(400).send('No code provided');
   }

   try {
      const tokenResponse = await axios.post<{ access_token?: string }>(
         'https://github.com/login/oauth/access_token',
         {
            client_id: GITHUB_CLIENT_ID,
            client_secret: GITHUB_CLIENT_SECRET,
            code
         },
         { headers: { Accept: 'application/json' } }
      );

      const accessToken = tokenResponse.data.access_token;
      if (!accessToken) {
         return res.status(400).send('Failed to fetch access token');
      }

      const userResponse = await axios.get<GitHubUserResponse>('https://api.github.com/user', {
         headers: { Authorization: `Bearer ${accessToken}` }
      });

      const emailsResponse = await axios.get<GitHubEmail[]>('https://api.github.com/user/emails', {
         headers: { Authorization: `Bearer ${accessToken}` }
      });

      const githubUser = userResponse.data;
      const primaryEmail = emailsResponse.data.find(e => e.primary)?.email || emailsResponse.data[0]?.email;

      if (!primaryEmail) {
         return res.status(400).send('GitHub email required');
      }

      const githubId = githubUser.id.toString();
      const username = githubUser.login;
      const avatarUrl = githubUser.avatar_url;

      const dbUser = await userRepository.findByGithubIdOrEmail(githubId, primaryEmail);
      let userId: string;

      if (dbUser) {
         userId = dbUser.id;
         await userRepository.updateGithubInfo(userId, githubId, avatarUrl, accessToken);
      } else {
         const newUser = await userRepository.createUser(username, primaryEmail, githubId, avatarUrl, accessToken);
         userId = newUser.id;
      }

      const token = jwt.sign({ id: userId, username }, getJwtSecret(), { expiresIn: '7d' });

      const rawFrontendUrl = (process.env.FRONTEND_URL || 'http://localhost:5173/ide').replace(/\/$/, '');
      const redirectBase = rawFrontendUrl.endsWith('/ide') ? `${rawFrontendUrl}/auth/callback` : `${rawFrontendUrl}/ide/auth/callback`;
      res.redirect(`${redirectBase}?token=${token}`);
   } catch (error: unknown) {
      const errObj = error as { response?: { data?: unknown }; message?: string };
      logError('[Auth]', 'GitHub Auth Error:', errObj.response?.data || errObj.message);
      res.status(500).send('Authentication failed');
   }
}));

router.post('/test-login', asyncHandler(async (req, res) => {
   const body = asRecord(req.body);
   if (typeof body.username !== 'string' || typeof body.password !== 'string' || !body.username || !body.password) {
      throw new BadRequestError('Username and password required');
   }
   const username = requireString(body.username, 'Username', { min: 2, max: 30 });

   const email = `${username.toLowerCase()}@test.local`;
   try {
      const dbUser = await userRepository.findByUsernameOrEmail(username, email);
      let userId: string;

      if (dbUser) {
         userId = dbUser.id;
      } else {
         const newUser = await userRepository.createUser(
            username,
            email,
            undefined,
            `https://api.dicebear.com/7.x/initials/svg?seed=${encodeURIComponent(username)}`
         );
         userId = newUser.id;
      }

      const token = jwt.sign({ id: userId, username }, getJwtSecret(), { expiresIn: '7d' });
      res.json({ token, user: { id: userId, username } });
   } catch (error: unknown) {
      const pgErr = error as { code?: string };
      if (pgErr.code === '23505') {
         const dbUser = await userRepository.findByUsername(username);
         if (dbUser) {
            const token = jwt.sign({ id: dbUser.id, username: dbUser.username }, getJwtSecret(), { expiresIn: '7d' });
            return res.json({ token, user: { id: dbUser.id, username: dbUser.username } });
         }
      }
      throw error;
   }
}));

router.get('/me', asyncHandler(async (req, res) => {
   const token = req.headers.authorization?.split(' ')[1];
   if (!token) {
      throw new UnauthorizedError('No token provided');
   }

   let decoded: { id: string };
   try {
      decoded = jwt.verify(token, getJwtSecret()) as { id: string };
   } catch {
      throw new UnauthorizedError('Invalid token');
   }

   const user = await userRepository.findById(decoded.id);
   if (!user) {
      throw new NotFoundError('User not found');
   }

   res.json({ user });
}));

export default router;
