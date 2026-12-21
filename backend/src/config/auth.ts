/**
 * Purpose: Centralized JWT secret resolution with fail-closed production guard.
 * Fails fast in production if JWT_SECRET is not explicitly configured; falls back
 * to a deterministic dev secret only in non-production environments.
 */

const DEV_FALLBACK_SECRET = 'fallback_secret';

export function getJwtSecret(): string {
   const secret = process.env.JWT_SECRET?.trim();
   if (secret) {
      return secret;
   }
   if (process.env.NODE_ENV === 'production') {
      throw new Error('FATAL: JWT_SECRET environment variable must be set in production');
   }
   return DEV_FALLBACK_SECRET;
}
