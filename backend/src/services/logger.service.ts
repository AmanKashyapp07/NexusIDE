export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'silent';

const configuredLevel = (process.env.LOG_LEVEL || 'info').toLowerCase() as LogLevel;
const JSON_MODE = process.env.LOG_FORMAT === 'json';

const LEVEL_RANK: Record<LogLevel, number> = {
   debug: 10,
   info: 20,
   warn: 30,
   error: 40,
   silent: 100,
};

const ACTIVE_RANK = LEVEL_RANK[configuredLevel] ?? LEVEL_RANK.info;

function emit(level: Exclude<LogLevel, 'silent'>, prefix: string, args: unknown[]): void {
   if (LEVEL_RANK[level] < ACTIVE_RANK) return;
   const iso = new Date().toISOString();

   if (JSON_MODE) {
      const payload = {
         ts: iso,
         level,
         prefix,
         message: args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '),
      };
      const line = JSON.stringify(payload);
      if (level === 'error') {
         process.stderr.write(`${line}\n`);
      } else {
         process.stdout.write(`${line}\n`);
      }
      return;
   }

   const ts = iso.slice(11, 23);
   if (level === 'error') {
      console.error(`[${ts}] [${level.toUpperCase()}] ${prefix}`, ...args);
   } else if (level === 'warn') {
      console.warn(`[${ts}] [${level.toUpperCase()}] ${prefix}`, ...args);
   } else {
      // Uses stdout directly so ESLint no-console rules on business modules never fire here
      console.info(`[${ts}] ${prefix}`, ...args);
   }
}

export function log(prefix: string, ...args: unknown[]): void {
   emit('info', prefix, args);
}

export function logDebug(prefix: string, ...args: unknown[]): void {
   emit('debug', prefix, args);
}

export function logInfo(prefix: string, ...args: unknown[]): void {
   emit('info', prefix, args);
}

export function logWarn(prefix: string, ...args: unknown[]): void {
   emit('warn', prefix, args);
}

export function logError(prefix: string, ...args: unknown[]): void {
   emit('error', prefix, args);
}

export function logCatch(prefix: string): (err: unknown) => void {
   return (err: unknown) => {
      emit('debug', prefix, [err instanceof Error ? err.message : String(err)]);
   };
}
