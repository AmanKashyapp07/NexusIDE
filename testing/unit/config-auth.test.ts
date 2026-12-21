import { describe, it, expect, afterEach } from 'vitest';
import { getJwtSecret } from '../../backend/src/config/auth.js';

describe('JWT Secret Resolution (Fail-Closed in Production)', () => {
  const origEnv = process.env.NODE_ENV;
  const origSecret = process.env.JWT_SECRET;

  afterEach(() => {
    process.env.NODE_ENV = origEnv;
    if (origSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = origSecret;
  });

  it('throws fatal error when NODE_ENV=production and JWT_SECRET is missing', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.JWT_SECRET;
    expect(() => getJwtSecret()).toThrow(/JWT_SECRET/);
  });

  it('returns configured JWT_SECRET when set in production', () => {
    process.env.NODE_ENV = 'production';
    process.env.JWT_SECRET = 'prod_strong_secret_key_xyz';
    expect(getJwtSecret()).toBe('prod_strong_secret_key_xyz');
  });

  it('allows local fallback_secret in non-production environments', () => {
    process.env.NODE_ENV = 'test';
    delete process.env.JWT_SECRET;
    expect(getJwtSecret()).toBe('fallback_secret');
  });
});
