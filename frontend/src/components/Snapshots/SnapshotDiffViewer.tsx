import { useState } from 'react';
import { Plus, Minus, Equal, ChevronDown, ChevronUp } from 'lucide-react';

export type DiffLine =
  | { type: 'unchanged'; text: string; lineA: number; lineB: number }
  | { type: 'added'; text: string; lineB: number }
  | { type: 'removed'; text: string; lineA: number };

export function computeDiff(oldText: string, newText: string): DiffLine[] {
  const oldLines = oldText.split('\n');
  const newLines = newText.split('\n');

  const m = oldLines.length;
  const n = newLines.length;

  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      if (oldLines[i - 1] === newLines[j - 1]) {
        dp[i][j] = dp[i - 1][j - 1] + 1;
      } else {
        dp[i][j] = Math.max(dp[i - 1][j], dp[i][j - 1]);
      }
    }
  }

  let i = m, j = n;
  const pending: DiffLine[] = [];

  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && oldLines[i - 1] === newLines[j - 1]) {
      pending.unshift({ type: 'unchanged', text: oldLines[i - 1], lineA: i, lineB: j });
      i--; j--;
    } else if (j > 0 && (i === 0 || dp[i][j - 1] >= dp[i - 1][j])) {
      pending.unshift({ type: 'added', text: newLines[j - 1], lineB: j });
      j--;
    } else {
      pending.unshift({ type: 'removed', text: oldLines[i - 1], lineA: i });
      i--;
    }
  }

  return pending;
}

function DiffLineRow({ line }: { line: DiffLine }) {
  if (line.type === 'added') {
    return (
      <div className="flex group">
        <span className="w-10 shrink-0 text-right pr-2 text-emerald-700 select-none border-r border-emerald-500/10 bg-emerald-500/5">
          {line.lineB}
        </span>
        <span className="w-6 shrink-0 flex items-center justify-center text-emerald-400 bg-emerald-500/10 select-none">
          <Plus size={10} />
        </span>
        <span className="flex-1 px-2 py-0 bg-emerald-500/[0.07] text-emerald-300 whitespace-pre-wrap break-all">
          {line.text}
        </span>
      </div>
    );
  }
  if (line.type === 'removed') {
    return (
      <div className="flex group">
        <span className="w-10 shrink-0 text-right pr-2 text-red-700 select-none border-r border-red-500/10 bg-red-500/5">
          {line.lineA}
        </span>
        <span className="w-6 shrink-0 flex items-center justify-center text-red-400 bg-red-500/10 select-none">
          <Minus size={10} />
        </span>
        <span className="flex-1 px-2 py-0 bg-red-500/[0.07] text-red-300 whitespace-pre-wrap break-all">
          {line.text}
        </span>
      </div>
    );
  }
  return (
    <div className="flex group">
      <span className="w-10 shrink-0 text-right pr-2 text-zinc-700 select-none border-r border-white/[0.04]">
        {line.lineA}
      </span>
      <span className="w-6 shrink-0 bg-transparent select-none" />
      <span className="flex-1 px-2 py-0 text-zinc-500 whitespace-pre-wrap break-all">
        {line.text}
      </span>
    </div>
  );
}

export function CollapsedDiff({ lines }: { lines: DiffLine[] }) {
  const CONTEXT = 3;
  const [expanded, setExpanded] = useState<Set<number>>(new Set());

  type Group = { lines: DiffLine[]; isHidden: boolean; groupIndex: number };
  const groups: Group[] = [];

  const changed = lines.map(l => l.type !== 'unchanged');
  const near = lines.map((_, idx) => {
    for (let d = -CONTEXT; d <= CONTEXT; d++) {
      if (changed[idx + d]) return true;
    }
    return false;
  });

  let current: DiffLine[] = [];
  let currentNear = near[0] ?? true;

  for (let idx = 0; idx < lines.length; idx++) {
    const isNear = near[idx];
    if (isNear !== currentNear) {
      groups.push({ lines: current, isHidden: !currentNear, groupIndex: groups.length });
      current = [];
      currentNear = isNear;
    }
    current.push(lines[idx]);
  }
  if (current.length > 0) {
    groups.push({ lines: current, isHidden: !currentNear, groupIndex: groups.length });
  }

  if (lines.length === 0 || !lines.some(l => l.type !== 'unchanged')) {
    return (
      <div className="flex items-center justify-center py-12 text-zinc-500 text-sm">
        <Equal size={16} className="mr-2" />
        Files are identical
      </div>
    );
  }

  return (
    <div className="font-mono text-xs leading-5">
      {groups.map((group) => {
        if (!group.isHidden) {
          return (
            <div key={group.groupIndex}>
              {group.lines.map((line, li) => (
                <DiffLineRow key={li} line={line} />
              ))}
            </div>
          );
        }
        const isExp = expanded.has(group.groupIndex);
        if (isExp) {
          return (
            <div key={group.groupIndex}>
              <button
                onClick={() => setExpanded(prev => { const s = new Set(prev); s.delete(group.groupIndex); return s; })}
                className="w-full flex items-center gap-1.5 px-4 py-0.5 text-[11px] text-indigo-400 hover:bg-indigo-500/10 transition-colors"
              >
                <ChevronUp size={11} /> Collapse {group.lines.length} unchanged lines
              </button>
              {group.lines.map((line, li) => (
                <DiffLineRow key={li} line={line} />
              ))}
            </div>
          );
        }
        return (
          <button
            key={group.groupIndex}
            onClick={() => setExpanded(prev => new Set(prev).add(group.groupIndex))}
            className="w-full flex items-center gap-1.5 px-4 py-0.5 text-[11px] text-zinc-500 hover:bg-white/5 border-y border-white/[0.04] transition-colors"
          >
            <ChevronDown size={11} />
            <span className="text-zinc-600">···</span>
            <span>{group.lines.length} unchanged lines</span>
            <ChevronDown size={11} />
          </button>
        );
      })}
    </div>
  );
}
