import type { Page } from '@playwright/test';

const IGNORED_CONSOLE_PATTERNS = [
  /Invoking deltaDecorations recursively could lead to leaking decorations/i,
  /Permissions policy violation: unload/i,
];

export interface ZeroErrorReport {
  consoleErrors: string[];
  pageErrors: string[];
  badResponses: string[];
}

export interface ZeroErrorOptions {
  /** URL substrings allowed to return HTTP >= 400 (intentional negative tests). */
  allowHttpSubstrings?: string[];
}

/**
 * Attaches console, uncaught pageerror, and HTTP >= 400 listeners to a Playwright Page.
 * Fails cleanly on React warnings like duplicate keys or setState-during-render.
 */
export function attachZeroErrorGuard(page: Page, options: ZeroErrorOptions = {}): ZeroErrorReport {
  const report: ZeroErrorReport = {
    consoleErrors: [],
    pageErrors: [],
    badResponses: [],
  };
  const allow = options.allowHttpSubstrings ?? [];

  page.on('console', (msg) => {
    const text = msg.text();
    if (IGNORED_CONSOLE_PATTERNS.some((re) => re.test(text))) return;

    if (
      msg.type() === 'error' ||
      /Encountered two children with the same key/i.test(text) ||
      /Cannot update a component.*while rendering a different component/i.test(text)
    ) {
      report.consoleErrors.push(text.slice(0, 400));
    }
  });

  page.on('pageerror', (err) => {
    report.pageErrors.push(err.message.slice(0, 400));
  });

  page.on('response', (res) => {
    if (res.status() < 400) return;
    const url = res.url();
    if (allow.some((part) => url.includes(part))) return;
    report.badResponses.push(`${res.status()} ${url}`);
  });

  return report;
}

export function formatZeroErrorFailures(report: ZeroErrorReport): string[] {
  return [
    ...report.pageErrors.map((e) => `pageerror: ${e}`),
    ...report.consoleErrors.map((e) => `console: ${e}`),
    ...report.badResponses.map((e) => `http: ${e}`),
  ];
}
