import { BadRequestError } from './errors.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function asRecord(input: unknown, context = 'Request body'): Record<string, unknown> {
   if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new BadRequestError(`${context} must be a JSON object`);
   }
   return input as Record<string, unknown>;
}

export function requireString(
   val: unknown,
   field: string,
   opts: { min?: number; max?: number; trim?: boolean } = {}
): string {
   if (typeof val !== 'string') {
      throw new BadRequestError(`${field} must be a string`);
   }
   const out = opts.trim ? val.trim() : val;
   if (opts.min !== undefined && out.length < opts.min) {
      throw new BadRequestError(`${field} must be at least ${opts.min} characters`);
   }
   if (opts.max !== undefined && out.length > opts.max) {
      throw new BadRequestError(`${field} must be at most ${opts.max} characters`);
   }
   return out;
}

export function optionalString(
   val: unknown,
   field: string,
   opts: { max?: number; allowNull?: boolean } = {}
): string | undefined {
   if (val === undefined || (opts.allowNull && val === null)) {
      return undefined;
   }
   if (typeof val !== 'string') {
      throw new BadRequestError(`${field} must be a string`);
   }
   if (opts.max !== undefined && val.length > opts.max) {
      throw new BadRequestError(`${field} must be at most ${opts.max} characters`);
   }
   return val;
}

export function requireUuid(val: unknown, field = 'id'): string {
   if (typeof val !== 'string' || !UUID_REGEX.test(val)) {
      throw new BadRequestError(`${field} must be a valid UUID`);
   }
   return val;
}

export function optionalBoolean(val: unknown, field: string): boolean | undefined {
   if (val === undefined) return undefined;
   if (typeof val !== 'boolean') {
      throw new BadRequestError(`${field} must be a boolean`);
   }
   return val;
}

export function requireEnum<const T extends readonly string[]>(
   val: unknown,
   allowed: T,
   field: string
): T[number] {
   if (typeof val !== 'string' || !allowed.includes(val)) {
      throw new BadRequestError(`${field} must be one of: ${allowed.join(', ')}`);
   }
   return val as T[number];
}
