import './disable-logs';
import { createRoot } from 'react-dom/client';
import { initSentry, Sentry } from './config/sentry';
import { loader } from '@monaco-editor/react';
import * as monaco from 'monaco-editor';
// Monaco language-service workers. Vite's `?worker` suffix compiles each of
// these into a dedicated Worker constructor. Routing language processing
// (syntax, formatting, AST) off the main thread is REQUIRED for the collab
// engine — otherwise the main thread is starved by WebSocket + CRDT + React
// work, and the Yjs `sync` event never fires under load (rapid file switch).
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import JsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker';
import CssWorker from 'monaco-editor/esm/vs/language/css/css.worker?worker';
import HtmlWorker from 'monaco-editor/esm/vs/language/html/html.worker?worker';
import TsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker';
import './index.css';
import App from './App.tsx';

// Register the worker factory globally BEFORE Monaco initializes.
(self as unknown as { MonacoEnvironment?: monaco.Environment }).MonacoEnvironment = {
  getWorker(_workerId: string, label: string) {
    switch (label) {
      case 'json':
        return new JsonWorker();
      case 'css':
      case 'scss':
      case 'less':
        return new CssWorker();
      case 'html':
      case 'handlebars':
      case 'razor':
        return new HtmlWorker();
      case 'typescript':
      case 'javascript':
        return new TsWorker();
      default:
        return new EditorWorker();
    }
  },
};

// Initialize Sentry only when VITE_SENTRY_DSN is configured.
initSentry();

// Use the locally-bundled Monaco workers instead of loading from jsDelivr CDN.
// Without this, @monaco-editor/react defaults to fetching workers from a CDN,
// which fails when offline or when CDN requests are blocked/throttled.
loader.config({ monaco });

createRoot(document.getElementById('root')!).render(
  <Sentry.ErrorBoundary
    fallback={({ error, resetError }) => (
      <div className="flex min-h-screen items-center justify-center bg-[#09090b] p-6 text-zinc-100">
        <div className="w-full max-w-md rounded-2xl border border-zinc-800 bg-zinc-950 p-6 space-y-4">
          <h2 className="text-lg font-semibold text-white">Something went wrong</h2>
          <p className="text-sm text-zinc-400">
            Please reload the page to continue.
          </p>
          {import.meta.env.DEV && error instanceof Error && (
            <pre className="overflow-auto rounded-lg border border-rose-500/30 bg-rose-950/30 p-3 text-xs text-rose-300 whitespace-pre-wrap">
              {error.message}
            </pre>
          )}
          <div className="flex items-center gap-3 pt-1">
            <button
              type="button"
              onClick={() => {
                resetError();
                window.location.reload();
              }}
              className="rounded-lg bg-zinc-100 px-4 py-2 text-sm font-medium text-zinc-950 hover:bg-white cursor-pointer"
            >
              Reload
            </button>
            <button
              type="button"
              onClick={() => {
                localStorage.removeItem('nexus_ide_token');
                localStorage.removeItem('token');
                window.location.href = '/ide/login';
              }}
              className="rounded-lg border border-zinc-700 px-4 py-2 text-sm font-medium text-zinc-200 hover:bg-zinc-900 cursor-pointer"
            >
              Reset Session
            </button>
          </div>
        </div>
      </div>
    )}
  >
    <App />
  </Sentry.ErrorBoundary>
);
