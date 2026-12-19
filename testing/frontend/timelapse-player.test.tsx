import { describe, it, expect } from 'vitest';
import {
  fallbackColor,
  hexToRgba,
  base64ToUint8Array,
} from '../../frontend/src/components/Editor/TimelapseReplayer';

describe('TimelapseReplayer Pure Utilities (Real Module)', () => {
  it('maps client IDs deterministically to hex palette colors', () => {
    const c1 = fallbackColor(42);
    const c2 = fallbackColor(42);
    const cNeg = fallbackColor(-42);
    expect(c1).toMatch(/^#[0-9a-f]{6}$/i);
    expect(c1).toBe(c2);
    expect(cNeg).toBe(c1);
  });

  it('converts 6-digit hex colors to rgba with requested alpha', () => {
    expect(hexToRgba('#22c55e', 0.25)).toBe('rgba(34,197,94,0.25)');
  });

  it('decodes base64 payloads into exact Uint8Array bytes', () => {
    const encoded = btoa('nexus-crdt');
    const decoded = base64ToUint8Array(encoded);
    expect(new TextDecoder().decode(decoded)).toBe('nexus-crdt');
  });
});
