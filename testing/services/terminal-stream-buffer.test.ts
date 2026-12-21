import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TerminalStreamBuffer } from '../../backend/src/terminal/terminalStreamBuffer.js';

describe('TerminalStreamBuffer & Micro-Batching Engine', () => {
   let mockWs: any;
   let sentCalls: any[];

   beforeEach(() => {
      vi.useFakeTimers();
      sentCalls = [];
      mockWs = {
         readyState: 1, // WebSocket.OPEN
         bufferedAmount: 0,
         send: (payload: any) => {
            sentCalls.push(payload);
         },
      };
   });

   afterEach(() => {
      vi.useRealTimers();
   });

   it('coalesces micro-chunks into a single batch within the maxBatchMs window', () => {
      const buffer = new TerminalStreamBuffer(mockWs, { maxBatchMs: 10, maxBatchBytes: 16384 });

      buffer.push(Buffer.from('Hello '));
      buffer.push(Buffer.from('World!'));

      // Before timer fires, send has not been called yet
      expect(sentCalls.length).toBe(0);

      // Fast-forward 10ms
      vi.advanceTimersByTime(10);

      expect(sentCalls.length).toBe(1);
      expect(sentCalls[0].toString()).toBe('Hello World!');
   });

   it('flushes immediately when accumulated bytes reach maxBatchBytes threshold', () => {
      const buffer = new TerminalStreamBuffer(mockWs, { maxBatchMs: 10, maxBatchBytes: 10 });

      buffer.push(Buffer.from('012345'));
      expect(sentCalls.length).toBe(0);

      // Push 5 more bytes (total 11 >= 10 bytes) -> triggers immediate flush
      buffer.push(Buffer.from('67890'));

      expect(sentCalls.length).toBe(1);
      expect(sentCalls[0].toString()).toBe('01234567890');
   });

   it('respects socket backpressure when bufferedAmount exceeds maxBufferedAmount threshold', () => {
      mockWs.bufferedAmount = 100000; // > 64KB threshold
      const buffer = new TerminalStreamBuffer(mockWs, { maxBatchMs: 10, maxBufferedAmount: 64000 });

      buffer.push(Buffer.from('High velocity burst payload'));
      vi.advanceTimersByTime(10);

      // Backpressure prevents immediate send
      expect(sentCalls.length).toBe(0);

      // Simulate socket drain
      mockWs.bufferedAmount = 0;
      vi.advanceTimersByTime(20);

      expect(sentCalls.length).toBe(1);
      expect(sentCalls[0].toString()).toBe('High velocity burst payload');
   });

   it('clears internal buffer cleanly on socket disconnect', () => {
      const buffer = new TerminalStreamBuffer(mockWs, { maxBatchMs: 10 });

      buffer.push(Buffer.from('Pending data'));
      buffer.clear();

      vi.advanceTimersByTime(20);

      expect(sentCalls.length).toBe(0);
   });

   it('enforces high/low watermark hysteresis and triggers onPause/onResume once per transition', () => {
      let pauses = 0;
      let resumes = 0;
      mockWs.bufferedAmount = 70000; // > 64KB high watermark
      const buffer = new TerminalStreamBuffer(mockWs, {
         maxBatchMs: 10,
         maxBufferedAmount: 64000,
         lowWatermarkBytes: 16000,
         onPause: () => pauses++,
         onResume: () => resumes++,
      });

      buffer.push(Buffer.from('chunk-1'));
      vi.advanceTimersByTime(10);
      expect(sentCalls.length).toBe(0);
      expect(pauses).toBe(1);
      expect(resumes).toBe(0);

      // Still above lowWatermarkBytes (16KB) even though below highWatermark -> remains paused
      mockWs.bufferedAmount = 32000;
      vi.advanceTimersByTime(20);
      expect(sentCalls.length).toBe(0);
      expect(buffer.getStats().throttled).toBe(true);

      // Drops below lowWatermarkBytes -> resumes & flushes
      mockWs.bufferedAmount = 8000;
      vi.advanceTimersByTime(20);
      expect(sentCalls.length).toBe(1);
      expect(pauses).toBe(1);
      expect(resumes).toBe(1);
      expect(buffer.getStats().throttled).toBe(false);
   });

   it('bounds queued RAM under stalled floods by dropping oldest bytes past maxQueuedBytes', () => {
      mockWs.bufferedAmount = 100000;
      const buffer = new TerminalStreamBuffer(mockWs, {
         maxBatchMs: 10,
         maxBufferedAmount: 64000,
         maxQueuedBytes: 10,
      });

      buffer.push(Buffer.from('AAAAAA')); // 6 bytes
      buffer.push(Buffer.from('BBBBBB')); // +6 = 12 > 10 -> drops 'AAAAAA'

      const stats = buffer.getStats();
      expect(stats.queuedBytes).toBe(6);
      expect(stats.droppedBytes).toBe(6);

      mockWs.bufferedAmount = 0;
      vi.advanceTimersByTime(10);
      expect(sentCalls.length).toBe(1);
      expect(sentCalls[0].toString()).toBe('BBBBBB');
   });
});
