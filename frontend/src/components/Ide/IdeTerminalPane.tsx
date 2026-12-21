import { Folder, Globe, RotateCcw, TerminalSquare } from 'lucide-react';
import TerminalPanel from '../Terminal/TerminalPanel';
import { apiUrl } from '../../lib/backendUrls';
import { getNexusToken } from '../../lib/tokenStorage';
import { ENABLE_WEB_PREVIEW } from '../../config/featureFlags';
import type { UserRole } from '../../context/WorkspaceContext';
import type { AppFile } from '../Sidebar/Sidebar';

interface IdeTerminalPaneProps {
  widthStyle: string;
  workspaceId: string | null;
  userRole: UserRole | null;
  terminalKey: number;
  terminalCwd: string;
  activeFile: AppFile | null;
  onCwdChange: (cwd: string) => void;
  onRestartTerminal: () => void;
}

export default function IdeTerminalPane({
  widthStyle,
  workspaceId,
  userRole,
  terminalKey,
  terminalCwd,
  activeFile,
  onCwdChange,
  onRestartTerminal,
}: IdeTerminalPaneProps) {
  const displayCwd =
    terminalCwd ||
    (activeFile
      ? activeFile.name.includes('/')
        ? activeFile.name.substring(0, activeFile.name.lastIndexOf('/')) + '/'
        : '~/'
      : '~/');

  return (
    <section
      style={{ width: widthStyle }}
      className="flex flex-col overflow-hidden rounded-2xl border border-white/[0.05] bg-[#0A0A0A]/60 shadow-[0_8px_32px_rgba(0,0,0,0.4)] backdrop-blur-2xl"
    >
      <div className="flex h-11 shrink-0 items-center justify-between border-b border-white/[0.04] bg-[#050505]/40 px-4 backdrop-blur-md">
        <div className="flex items-center gap-2.5">
          <TerminalSquare size={14} className="text-indigo-400" />
          <span className="text-xs font-semibold uppercase tracking-wider text-zinc-300">Sandbox</span>
        </div>
        <div className="flex items-center gap-2 bg-[#121214] p-1 rounded-lg border border-white/[0.04]">
          <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-white/[0.04] border border-white/[0.04] text-[11px] text-zinc-300 font-mono">
            <Folder size={12} className="text-amber-400 shrink-0" />
            <span className="max-w-[160px] truncate" title={displayCwd}>
              {displayCwd}
            </span>
          </div>
          {ENABLE_WEB_PREVIEW && workspaceId && (
            <button
              onClick={() => window.open(apiUrl(`/workspace/${workspaceId}/preview/?token=${getNexusToken()}`), '_blank')}
              className="group flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-medium text-emerald-400 bg-emerald-500/10 transition-all hover:bg-emerald-500/20"
            >
              <Globe size={12} className="transition-transform group-hover:scale-110" />
              Preview
            </button>
          )}
          {userRole !== 'viewer' && (
            <button
              onClick={onRestartTerminal}
              className="flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-medium text-zinc-400 transition-colors hover:bg-white/10 hover:text-white"
            >
              <RotateCcw size={12} />
              Restart
            </button>
          )}
        </div>
      </div>

      <div className="min-h-0 flex-1 bg-[#020202]/80">
        {workspaceId && (
          <TerminalPanel
            key={terminalKey}
            workspaceId={workspaceId}
            userRole={userRole}
            isVisible={true}
            onCwdChange={onCwdChange}
          />
        )}
      </div>
    </section>
  );
}
