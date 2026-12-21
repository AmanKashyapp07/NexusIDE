import * as Y from 'yjs';
import type { YTextInternalNode, YTextWithInternalStart } from '../../../../shared/contracts';

export type ReplayMode = 'full' | 'legacy';

export interface AuthorInfo {
  userId: string;
  username: string;
  color: string;
}

export type AuthorMap = Record<string, AuthorInfo>;

export interface AuthorRange {
  start: number;
  end: number;
  clientId: number;
}

export interface Snapshot {
  text: string;
  authorRanges: AuthorRange[];
}

export interface BuiltTimeline {
  snapshots: Snapshot[];
  activity: number[];
  allClientIds: number[];
}

export interface TimelapseWindow extends Window {
  __timelapseGetFrame?: (idx: number) => Snapshot;
  __timelapseSnapshots?: Snapshot[];
  __timelapseSetClock?: (val: number) => void;
}

interface YTextLegacyNode extends YTextInternalNode {
  id: { client: number; clock: number };
  right: YTextLegacyNode | null;
}

const FALLBACK_COLORS = ['#ef4444', '#f97316', '#eab308', '#22c55e', '#06b6d4', '#3b82f6', '#a855f7', '#ec4899'];

export function fallbackColor(clientId: number): string {
  return FALLBACK_COLORS[Math.abs(clientId) % FALLBACK_COLORS.length];
}

export function hexToRgba(hex: string, alpha: number): string {
  const h = hex.replace('#', '');
  const r = parseInt(h.substring(0, 2), 16) || 99;
  const g = parseInt(h.substring(2, 4), 16) || 102;
  const b = parseInt(h.substring(4, 6), 16) || 241;
  return `rgba(${r},${g},${b},${alpha})`;
}

export function base64ToUint8Array(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function offsetToPosition(text: string, offset: number): { lineNumber: number; column: number } {
  const lines = text.split('\n');
  let remaining = offset;
  for (let li = 0; li < lines.length; li++) {
    const lineLen = lines[li].length + (li < lines.length - 1 ? 1 : 0);
    if (remaining <= lines[li].length) return { lineNumber: li + 1, column: remaining + 1 };
    remaining -= lineLen;
  }
  return { lineNumber: lines.length, column: (lines[lines.length - 1]?.length ?? 0) + 1 };
}

export function snapshotFromYText(ytext: Y.Text): Snapshot {
  let text = '';
  const ranges: AuthorRange[] = [];
  let runStart = 0;
  let runClient = -1;

  let node: YTextInternalNode | null = (ytext as unknown as YTextWithInternalStart)._start ?? null;
  while (node !== null) {
    if (!node.deleted) {
      const content = node.content?.getContent?.();
      const str = Array.isArray(content) ? content.join('') : (typeof content === 'string' ? content : '');
      for (let i = 0; i < str.length; i++) {
        const ch = str[i];
        const offset = text.length;
        if (ch === '\n') {
          if (runClient !== -1) { ranges.push({ start: runStart, end: offset, clientId: runClient }); runClient = -1; }
          text += ch;
          runStart = text.length;
        } else {
          if (node.id.client !== runClient) {
            if (runClient !== -1) ranges.push({ start: runStart, end: offset, clientId: runClient });
            runStart = offset;
            runClient = node.id.client;
          }
          text += ch;
        }
      }
    }
    node = node.right;
  }
  if (runClient !== -1 && text.length > runStart) ranges.push({ start: runStart, end: text.length, clientId: runClient });
  return { text, authorRanges: ranges };
}

export function downsampleActivity(activity: number[], buckets = 48): number[] {
  if (activity.length === 0) return new Array(buckets).fill(0);
  if (activity.length <= buckets) {
    const max = Math.max(1, ...activity);
    return activity.map(v => v / max);
  }
  const out = new Array(buckets).fill(0);
  const bucketSize = activity.length / buckets;
  for (let i = 0; i < activity.length; i++) {
    const b = Math.min(buckets - 1, Math.floor(i / bucketSize));
    out[b] += activity[i];
  }
  const max = Math.max(1, ...out);
  return out.map(v => v / max);
}

const KEYFRAME_INTERVAL = 25;

export function buildFullFidelityTimeline(updatesB64: string[]): BuiltTimeline {
  const rawUpdates = updatesB64.map(b64 => base64ToUint8Array(b64));
  const totalFrames = rawUpdates.length;

  const ydoc = new Y.Doc({ gc: false });
  const ytext = ydoc.getText('monaco');

  const keyframes = new Map<number, Snapshot>();
  const activity: number[] = [0];
  let prevLen = 0;

  keyframes.set(0, snapshotFromYText(ytext));

  for (let i = 0; i < rawUpdates.length; i++) {
    Y.applyUpdate(ydoc, rawUpdates[i], 'timelapse-replay');
    const frameIdx = i + 1;
    const curLen = ytext.length;
    activity.push(Math.abs(curLen - prevLen) + 1);
    prevLen = curLen;

    if (frameIdx % KEYFRAME_INTERVAL === 0 || frameIdx === totalFrames) {
      keyframes.set(frameIdx, snapshotFromYText(ytext));
    }
  }

  const allClientIds = new Set<number>();
  let node: YTextInternalNode | null = (ytext as unknown as YTextWithInternalStart)._start ?? null;
  while (node !== null) { allClientIds.add(node.id.client); node = node.right; }

  const cachedFrames = new Map<number, Snapshot>();
  keyframes.forEach((snap, idx) => cachedFrames.set(idx, snap));

  const getFrame = (frameIdx: number): Snapshot => {
    if (cachedFrames.has(frameIdx)) return cachedFrames.get(frameIdx)!;

    const tempDoc = new Y.Doc({ gc: false });
    const tempText = tempDoc.getText('monaco');

    for (let i = 0; i < frameIdx; i++) {
      Y.applyUpdate(tempDoc, rawUpdates[i], 'sparse-replay');
    }

    const snap = snapshotFromYText(tempText);
    cachedFrames.set(frameIdx, snap);
    return snap;
  };

  const snapshots: Snapshot[] = [];
  for (let i = 0; i <= totalFrames; i++) {
    snapshots.push(getFrame(i));
  }

  if (typeof window !== 'undefined') {
    const win = window as TimelapseWindow;
    win.__timelapseGetFrame = getFrame;
    win.__timelapseSnapshots = snapshots;
  }

  return { snapshots, activity, allClientIds: Array.from(allClientIds) };
}

export function buildLegacyTimeline(yjsStateB64: string): BuiltTimeline {
  const ydoc = new Y.Doc({ gc: false });
  Y.applyUpdate(ydoc, base64ToUint8Array(yjsStateB64));
  const ytext = ydoc.getText('monaco');

  interface Item {
    str: string;
    clientId: number;
    insertClock: number;
    deleted: boolean;
    deleteClock: number;
  }

  const items: Item[] = [];
  let node: YTextLegacyNode | null = ((ytext as unknown as { _start?: YTextLegacyNode | null })._start) ?? null;
  while (node !== null) {
    const content = node.content?.getContent?.();
    const str = Array.isArray(content) ? content.join('') : (typeof content === 'string' ? content : '');
    for (let i = 0; i < str.length; i++) {
      items.push({
        str: str[i],
        clientId: node.id.client,
        insertClock: node.id.clock + i,
        deleted: !!node.deleted,
        deleteClock: Infinity,
      });
    }
    node = node.right;
  }

  let i = 0;
  while (i < items.length) {
    if (items[i].deleted) {
      let j = i;
      let localMax = items[i].insertClock;
      while (j < items.length && items[j].deleted && items[j].clientId === items[i].clientId) {
        localMax = Math.max(localMax, items[j].insertClock);
        j++;
      }
      const deleteClock = localMax + 0.5;
      for (let k = i; k < j; k++) items[k].deleteClock = deleteClock;
      i = j;
    } else {
      i++;
    }
  }

  const allClocks = new Set<number>();
  for (const it of items) {
    allClocks.add(it.insertClock);
    if (it.deleteClock !== Infinity) allClocks.add(it.deleteClock);
  }
  const sorted = Array.from(allClocks).sort((a, b) => a - b);
  const seqOf = new Map<number, number>();
  sorted.forEach((c, idx) => seqOf.set(c, idx + 1));
  const maxSeq = sorted.length;

  const snapshots: Snapshot[] = new Array(maxSeq + 1);
  for (let pos = 0; pos <= maxSeq; pos++) {
    let text = '';
    const ranges: AuthorRange[] = [];
    let runStart = 0, runClient = -1;

    for (const it of items) {
      const insSeq = seqOf.get(it.insertClock) ?? Infinity;
      const delSeq = it.deleteClock !== Infinity ? (seqOf.get(it.deleteClock) ?? Infinity) : Infinity;
      if (insSeq <= pos && delSeq > pos) {
        const offset = text.length;
        if (it.str === '\n') {
          if (runClient !== -1) { ranges.push({ start: runStart, end: offset, clientId: runClient }); runClient = -1; }
          text += it.str;
          runStart = text.length;
        } else {
          if (it.clientId !== runClient) {
            if (runClient !== -1) ranges.push({ start: runStart, end: offset, clientId: runClient });
            runStart = offset;
            runClient = it.clientId;
          }
          text += it.str;
        }
      }
    }
    if (runClient !== -1 && text.length > runStart) ranges.push({ start: runStart, end: text.length, clientId: runClient });
    snapshots[pos] = { text, authorRanges: ranges };
  }

  const activity: number[] = new Array(maxSeq + 1).fill(0);
  for (let pos = 1; pos <= maxSeq; pos++) {
    activity[pos] = Math.abs(snapshots[pos].text.length - snapshots[pos - 1].text.length) + 1;
  }

  const allClientIds = Array.from(new Set(items.map(it => it.clientId)));
  return { snapshots, activity, allClientIds };
}
