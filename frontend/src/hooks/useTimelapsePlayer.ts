import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { fetchFileHistory } from '../api/history';
import { getNexusToken } from '../lib/tokenStorage';
import {
  buildFullFidelityTimeline,
  buildLegacyTimeline,
  downsampleActivity,
  fallbackColor,
  offsetToPosition,
  snapshotFromYText,
  type AuthorInfo,
  type AuthorMap,
  type ReplayMode,
  type Snapshot,
  type TimelapseWindow,
} from '../components/Editor/timelapseUtils';

export {
  buildFullFidelityTimeline,
  buildLegacyTimeline,
  downsampleActivity,
  fallbackColor,
  offsetToPosition,
  snapshotFromYText,
  type AuthorInfo,
  type AuthorMap,
  type ReplayMode,
  type Snapshot,
  type TimelapseWindow,
};

export interface DecorationRange {
  startPos: { lineNumber: number; column: number };
  endPos: { lineNumber: number; column: number };
  clientId: number;
}

export function useTimelapsePlayer({ workspaceId, fileId }: { workspaceId: string; fileId: string }) {
  const [mode, setMode] = useState<ReplayMode>('full');
  const [snapshots, setSnapshots] = useState<Snapshot[]>([]);
  const [activityBars, setActivityBars] = useState<number[]>([]);
  const [allClientIds, setAllClientIds] = useState<number[]>([]);
  const [maxClock, setMaxClock] = useState(0);
  const [currentClock, setCurrentClock] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [authorMap, setAuthorMap] = useState<AuthorMap>({});
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const prevTextRef = useRef<string | null>(null);

  useEffect(() => {
    const win = window as TimelapseWindow;
    win.__timelapseSetClock = (val: number) => {
      setCurrentClock(val);
      setIsPlaying(false);
    };
    return () => { delete win.__timelapseSetClock; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const loadHistory = async () => {
      setIsLoading(true);
      setError(null);
      prevTextRef.current = null;
      try {
        const token = getNexusToken();
        const json = await fetchFileHistory(token, workspaceId, fileId);
        if (cancelled) return;

        let finalSnapshots: Snapshot[] = [];
        let allClients: number[] = [];
        let resolvedMode: ReplayMode = 'full';

        if (json.steps && json.steps.length > 0) {
          finalSnapshots = json.steps.map(s => ({
            text: s.text,
            authorRanges: s.authorRanges || []
          }));
          const clientSet = new Set<number>();
          for (const s of json.steps) {
            for (const r of s.authorRanges || []) {
              if (r.clientId) clientSet.add(r.clientId);
            }
          }
          allClients = Array.from(clientSet);
          resolvedMode = 'full';
        } else if (json.yjsState) {
          try {
            const builtLegacy = buildLegacyTimeline(json.yjsState);
            finalSnapshots = builtLegacy.snapshots;
            allClients = builtLegacy.allClientIds;
            resolvedMode = 'legacy';
          } catch (legacyErr: unknown) {
            console.debug('[Timelapse] Legacy timeline decode failed:', legacyErr);
            finalSnapshots = [{ text: '', authorRanges: [] }];
          }
        } else {
          finalSnapshots = [{ text: '', authorRanges: [] }];
          allClients = [];
          resolvedMode = 'full';
        }

        const maxC = Math.max(0, finalSnapshots.length - 1);
        (window as TimelapseWindow).__timelapseSnapshots = finalSnapshots;

        const normalizedAuthors: AuthorMap = {};
        for (const [k, v] of Object.entries(json.authorMap || {})) {
          normalizedAuthors[k] = {
            userId: v.userId ?? k,
            username: v.username,
            color: v.color,
          };
        }

        setSnapshots(finalSnapshots);
        setActivityBars(downsampleActivity(new Array(finalSnapshots.length).fill(1)));
        setAllClientIds(allClients);
        setMode(resolvedMode);
        setMaxClock(maxC);
        setCurrentClock(maxC);
        setAuthorMap(normalizedAuthors);
      } catch (err: unknown) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Unknown error');
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    };
    loadHistory();
    return () => { cancelled = true; };
  }, [workspaceId, fileId]);

  useEffect(() => {
    if (!isPlaying) return;
    const stepSize = Math.max(1, Math.floor(maxClock / 100));
    const interval = setInterval(() => {
      setCurrentClock(prev => {
        const next = prev + stepSize;
        if (next >= maxClock) { setIsPlaying(false); return maxClock; }
        return next;
      });
    }, 50 / speed);
    return () => clearInterval(interval);
  }, [isPlaying, maxClock, speed]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.code === 'Space') { e.preventDefault(); setIsPlaying(p => !p); }
      else if (e.code === 'ArrowLeft') { setIsPlaying(false); setCurrentClock(c => Math.max(0, c - 1)); }
      else if (e.code === 'ArrowRight') { setIsPlaying(false); setCurrentClock(c => Math.min(maxClock, c + 1)); }
      else if (e.code === 'Home') { setIsPlaying(false); setCurrentClock(0); }
      else if (e.code === 'End') { setIsPlaying(false); setCurrentClock(maxClock); }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [maxClock]);

  const frame = useMemo(() => {
    const getFrame = (window as TimelapseWindow).__timelapseGetFrame;
    const snap = getFrame ? getFrame(currentClock) : snapshots[currentClock];
    if (!snap) return { text: '', decorationRanges: [] as DecorationRange[], authors: [] as Array<{ info: AuthorInfo; clientId: number }> };

    const text = snap.text;
    const decorationRanges: DecorationRange[] = snap.authorRanges.map((r) => ({
      startPos: offsetToPosition(text, r.start),
      endPos: offsetToPosition(text, r.end),
      clientId: r.clientId,
    }));

    const seen = new Map<string, { info: AuthorInfo; clientId: number }>();
    for (const r of snap.authorRanges) {
      const key = String(r.clientId);
      if (!seen.has(key)) {
        const info = authorMap[key] ?? {
          userId: key,
          username: `User ${r.clientId}`,
          color: fallbackColor(r.clientId),
        };
        seen.set(key, { info, clientId: r.clientId });
      }
    }
    return { text, decorationRanges, authors: Array.from(seen.values()) };
  }, [snapshots, currentClock, authorMap]);

  return {
    mode,
    snapshots,
    activityBars,
    allClientIds,
    maxClock,
    currentClock,
    isPlaying,
    speed,
    authorMap,
    isLoading,
    error,
    frame,
    prevTextRef,
    togglePlay: useCallback(() => setIsPlaying(p => !p), []),
    rewind: useCallback(() => { setCurrentClock(0); setIsPlaying(false); }, []),
    stepBack: useCallback(() => { setIsPlaying(false); setCurrentClock(c => Math.max(0, c - 1)); }, []),
    stepForward: useCallback(() => { setIsPlaying(false); setCurrentClock(c => Math.min(maxClock, c + 1)); }, [maxClock]),
    cycleSpeed: useCallback(() => setSpeed(s => (s === 4 ? 0.5 : s === 0.5 ? 1 : s === 1 ? 2 : 4)), []),
    seek: useCallback((clock: number) => { setCurrentClock(clock); setIsPlaying(false); }, []),
  };
}
