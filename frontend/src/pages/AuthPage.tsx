import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, Code2 } from 'lucide-react';
import { apiUrl } from '../lib/backendUrls';
import { setNexusToken } from '../lib/tokenStorage';

const GithubIcon: React.FC<{ className?: string }> = ({ className = 'h-4 w-4' }) => (
  <svg className={className} fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
    <path
      fillRule="evenodd"
      d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.008.069-.008 1.008.07 1.54 1.036 1.54 1.036.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z"
      clipRule="evenodd"
    />
  </svg>
);

// Disabled for reliable offline/local interview demonstration
const ENABLE_GITHUB_OAUTH = false;

export default function AuthPage() {
  const [testUsername, setTestUsername] = useState('');
  const [testPassword, setTestPassword] = useState('');
  const [testError, setTestError] = useState('');
  const [testLoading, setTestLoading] = useState(false);

  const navigate = useNavigate();

  const handleGitHubLogin = () => {
    window.location.href = apiUrl('/auth/github');
  };

  const handleDemoLogin = async () => {
    setTestError('');
    setTestLoading(true);

    const username = testUsername.trim() || 'demo';
    const password = testPassword || 'test';

    try {
      const res = await fetch(apiUrl('/auth/test-login'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Demo login failed');
      }

      setNexusToken(data.token);
      navigate('/dashboard');
    } catch (err: unknown) {
      setTestError(err instanceof Error ? err.message : 'Demo login failed');
    } finally {
      setTestLoading(false);
    }
  };

  return (
    <div className="relative min-h-screen bg-[#09090b] text-zinc-100 font-sans antialiased selection:bg-zinc-800 selection:text-white flex flex-col">
      {/* Minimal Header */}
      <header className="mx-auto flex h-16 w-full max-w-5xl items-center justify-between px-6">
        <div className="flex items-center gap-2.5">
          <div className="flex h-7 w-7 items-center justify-center rounded-md bg-zinc-100 text-zinc-950">
            <Code2 className="h-4 w-4" />
          </div>
          <span className="font-mono text-sm font-semibold tracking-tight text-white">
            Nexus<span className="text-zinc-500">IDE</span>
          </span>
        </div>

        <a
          href="https://github.com/AmanKashyapp07/NexusIDE"
          target="_blank"
          rel="noreferrer"
          className="flex items-center gap-1.5 text-xs text-zinc-400 transition-colors hover:text-zinc-100"
        >
          <GithubIcon className="h-4 w-4" />
          <span>GitHub</span>
        </a>
      </header>

      {/* Single-Focus Centered Main Area */}
      <main className="flex flex-1 items-center justify-center px-6 pb-16">
        <div className="w-full max-w-[380px] space-y-7">
          {/* Calm Headline */}
          <div className="space-y-2 text-center">
            <h1 className="text-2xl font-semibold tracking-tight text-white sm:text-[26px]">
              Collaborative coding, without friction.
            </h1>
            <p className="text-sm text-zinc-400">
              Real-time editor, isolated terminals, and instant snapshots.
            </p>
          </div>

          {/* Focused Sign-In Card */}
          <div className="rounded-2xl border border-zinc-800/90 bg-zinc-950/80 p-6 shadow-2xl">
            {ENABLE_GITHUB_OAUTH && (
              <>
                <button
                  onClick={handleGitHubLogin}
                  className="flex w-full items-center justify-center gap-2.5 rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-2.5 text-sm font-medium text-zinc-100 transition-colors hover:border-zinc-700 hover:bg-zinc-800 cursor-pointer"
                >
                  <GithubIcon className="h-4 w-4" />
                  <span>Continue with GitHub</span>
                </button>

                <div className="my-5 flex items-center gap-3">
                  <div className="h-px flex-1 bg-zinc-800/80" />
                  <span className="text-[11px] text-zinc-500">or</span>
                  <div className="h-px flex-1 bg-zinc-800/80" />
                </div>
              </>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleDemoLogin();
              }}
              className="space-y-4"
            >
              <div>
                <label
                  htmlFor="nexus-username"
                  className="mb-1.5 block text-xs font-medium text-zinc-400"
                >
                  Username
                </label>
                <input
                  id="nexus-username"
                  type="text"
                  autoComplete="username"
                  placeholder="Username (e.g. alice, bob)"
                  value={testUsername}
                  onChange={(e) => setTestUsername(e.target.value)}
                  className="w-full rounded-lg border border-zinc-800 bg-[#09090b] px-3.5 py-2.5 text-sm text-zinc-100 placeholder-zinc-600 outline-none transition-colors focus:border-zinc-500"
                />
              </div>

              <div>
                <label
                  htmlFor="nexus-password"
                  className="mb-1.5 block text-xs font-medium text-zinc-400"
                >
                  Password
                </label>
                <input
                  id="nexus-password"
                  type="password"
                  autoComplete="current-password"
                  placeholder="Password"
                  value={testPassword}
                  onChange={(e) => setTestPassword(e.target.value)}
                  className="w-full rounded-lg border border-zinc-800 bg-[#09090b] px-3.5 py-2.5 text-sm text-zinc-100 placeholder-zinc-600 outline-none transition-colors focus:border-zinc-500"
                />
              </div>

              {testError && (
                <p className="text-xs text-rose-400" role="alert">
                  {testError}
                </p>
              )}

              <button
                type="submit"
                disabled={testLoading}
                className="group flex w-full items-center justify-center gap-2 rounded-lg bg-zinc-100 px-4 py-2.5 text-sm font-medium text-zinc-950 transition-colors hover:bg-white disabled:opacity-50 cursor-pointer"
              >
                {testLoading ? (
                  <>
                    <div className="h-4 w-4 animate-spin rounded-full border-2 border-zinc-400 border-t-zinc-950" />
                    <span>Launching workspace...</span>
                  </>
                ) : (
                  <>
                    <span>Enter Demo Workspace</span>
                    <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
                  </>
                )}
              </button>
            </form>

            <p className="mt-4 text-center text-xs text-zinc-500">
              Any username and password opens a session.
            </p>
          </div>
        </div>
      </main>

      {/* Subtle Single-Line Footer */}
      <footer className="pb-6 text-center text-xs text-zinc-600">
        MIT License · Built by{' '}
        <a
          href="https://github.com/AmanKashyapp07"
          target="_blank"
          rel="noreferrer"
          className="text-zinc-500 transition-colors hover:text-zinc-300"
        >
          Aman Kashyap
        </a>
      </footer>
    </div>
  );
}
