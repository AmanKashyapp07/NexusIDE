import { performance } from 'perf_hooks';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocketServer, WebSocket } from 'ws';

// Direct production import
import { TerminalStreamBuffer } from '../../backend/src/terminal/terminalStreamBuffer.js';

import { Statistics } from '../common/statistics.mjs';
import { Assertions } from '../common/assertions.mjs';
import { BenchmarkLogger } from '../common/logger.mjs';
import { detectEnvironment } from '../common/environment.mjs';
import { writeResultEnvelope } from '../common/envelope.mjs';
import { benchmarkConfig, getBenchMode } from '../config/benchmark.config.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WS_PORT = benchmarkConfig.ports.terminalWsBenchmark;

function setupRealWsPair(): Promise<{ wss: WebSocketServer; serverWs: WebSocket; clientWs: WebSocket }> {
  return new Promise((resolve, reject) => {
    const wss = new WebSocketServer({ port: WS_PORT });
    let serverWs: WebSocket | null = null;
    let clientWs: WebSocket | null = null;

    wss.on('connection', ws => {
      serverWs = ws;
      if (clientWs && serverWs) resolve({ wss, serverWs, clientWs });
    });

    clientWs = new WebSocket(`ws://127.0.0.1:${WS_PORT}`);
    clientWs.on('open', () => {
      if (clientWs && serverWs) resolve({ wss, serverWs, clientWs });
    });

    clientWs.on('error', reject);
    wss.on('error', reject);
  });
}

async function closeWsPair(wss: WebSocketServer, serverWs: WebSocket, clientWs: WebSocket): Promise<void> {
  return new Promise(resolve => {
    clientWs.close();
    serverWs.close();
    wss.close(() => resolve());
  });
}

async function run() {
  BenchmarkLogger.header('Benchmark 3: Terminal PTY Stream Buffer (Real WS & Backpressure Audit)');
  const env = await detectEnvironment();

  const { wss, serverWs, clientWs } = await setupRealWsPair();
  BenchmarkLogger.success(`Real loopback WebSocket server active on ws://127.0.0.1:${WS_PORT}`);

  const results: any = {};

  // Helper to run workload over real WS
  async function runWorkload(
    chunks: Buffer[],
    isBuffered: boolean
  ): Promise<{
    framesReceived: number;
    totalBytes: number;
    deliveryDurationMs: number;
    integrityVerified: boolean;
  }> {
    return new Promise(resolve => {
      let receivedBytes = 0;
      let framesCount = 0;
      const receivedChunks: Buffer[] = [];
      const totalExpectedBytes = chunks.reduce((a, b) => a + b.length, 0);

      const t0 = performance.now();

      const onMessage = (data: Buffer) => {
        framesCount++;
        receivedBytes += data.length;
        receivedChunks.push(Buffer.from(data));

        if (receivedBytes >= totalExpectedBytes) {
          const elapsed = performance.now() - t0;
          clientWs.off('message', onMessage);

          const fullInput = Buffer.concat(chunks);
          const fullReceived = Buffer.concat(receivedChunks);
          const integrityVerified = fullInput.equals(fullReceived);

          resolve({
            framesReceived: framesCount,
            totalBytes: receivedBytes,
            deliveryDurationMs: elapsed,
            integrityVerified
          });
        }
      };

      clientWs.on('message', onMessage);

      if (isBuffered) {
        const streamBuffer = new TerminalStreamBuffer(serverWs, {
          maxBatchMs: 10,
          maxBatchBytes: 16384,
          maxBufferedAmount: 65536
        });
        for (const chunk of chunks) {
          streamBuffer.push(chunk);
        }
      } else {
        for (const chunk of chunks) {
          serverWs.send(chunk);
        }
      }
    });
  }

  const scenarioTrials = getBenchMode() === 'quick' ? 2 : 5;

  async function runScenarioTrials(chunks: Buffer[]) {
    const directDur: number[] = [];
    const bufferedDur: number[] = [];
    const directFrames: number[] = [];
    const bufferedFrames: number[] = [];
    for (let t = 0; t < scenarioTrials; t++) {
      const d = await runWorkload(chunks, false);
      const b = await runWorkload(chunks, true);
      Assertions.assert(b.integrityVerified, 'Data corruption detected in buffered terminal delivery');
      directDur.push(d.deliveryDurationMs);
      bufferedDur.push(b.deliveryDurationMs);
      directFrames.push(d.framesReceived);
      bufferedFrames.push(b.framesReceived);
    }
    const dStats = Statistics.summarize(directDur);
    const bStats = Statistics.summarize(bufferedDur);
    const dFrameMed = Statistics.summarize(directFrames).median;
    const bFrameMed = Statistics.summarize(bufferedFrames).median;
    const reductionPct = Number(((1 - (bFrameMed / dFrameMed)) * 100).toFixed(2));
    const latencyDeltaMs = Number((bStats.median - dStats.median).toFixed(2));
    return {
      trials: scenarioTrials,
      directFrames: Math.round(dFrameMed),
      bufferedFrames: Math.round(bFrameMed),
      frameReductionPct: reductionPct,
      directDeliveryDurationMs: Number(dStats.median.toFixed(2)),
      bufferedDeliveryDurationMs: Number(bStats.median.toFixed(2)),
      directStats: dStats,
      bufferedStats: bStats,
      latencyTradeoffDeltaMs: latencyDeltaMs,
      integrityVerified: true
    };
  }

  // Workload A: 100 chunks of 256 bytes
  BenchmarkLogger.section(`Scenario A: Standard Terminal Output (100 chunks x 256 B = 25.6 KB, n=${scenarioTrials})`);
  const chunksA = Array.from({ length: 100 }, (_, i) => Buffer.alloc(256, (i % 26) + 65));
  const resA = await runScenarioTrials(chunksA);
  results['scenarioA_100x256B'] = { inputChunks: 100, ...resA };
  console.log(`  Direct:   ${resA.directFrames} WS frames in ${resA.directDeliveryDurationMs} ms (IQR ${resA.directStats.iqr} ms)`);
  console.log(`  Buffered: ${resA.bufferedFrames} WS frames in ${resA.bufferedDeliveryDurationMs} ms (${resA.frameReductionPct}% frame reduction)`);
  console.log(`  Integrity: 100% BIT-FOR-BIT MATCH`);

  // Workload B: High-velocity burst (1,000 chunks x 64 bytes = 64 KB)
  BenchmarkLogger.section(`Scenario B: High-Velocity Burst (1,000 chunks x 64 B = 64 KB, n=${scenarioTrials})`);
  const chunksB = Array.from({ length: 1000 }, (_, i) => Buffer.alloc(64, (i % 26) + 97));
  const resB = await runScenarioTrials(chunksB);
  results['scenarioB_1000x64B'] = { inputChunks: 1000, ...resB };
  console.log(`  Direct:   ${resB.directFrames} WS frames in ${resB.directDeliveryDurationMs} ms`);
  console.log(`  Buffered: ${resB.bufferedFrames} WS frames in ${resB.bufferedDeliveryDurationMs} ms (${resB.frameReductionPct}% frame reduction)`);
  console.log(`  Integrity: 100% BIT-FOR-BIT MATCH`);

  // Workload C: Large Chunks (10 chunks x 8 KB = 80 KB)
  BenchmarkLogger.section(`Scenario C: Large Streaming Chunks (10 chunks x 8 KB = 80 KB, n=${scenarioTrials})`);
  const chunksC = Array.from({ length: 10 }, (_, i) => Buffer.alloc(8192, i + 65));
  const resC = await runScenarioTrials(chunksC);
  results['scenarioC_10x8KB'] = { inputChunks: 10, ...resC };
  console.log(`  Direct:   ${resC.directFrames} WS frames in ${resC.directDeliveryDurationMs} ms`);
  console.log(`  Buffered: ${resC.bufferedFrames} WS frames in ${resC.bufferedDeliveryDurationMs} ms (${resC.frameReductionPct}% frame reduction)`);
  console.log(`  Integrity: 100% BIT-FOR-BIT MATCH`);

  // Workload D: Mixed Terminal Output (alternating 32B and 4KB chunks, 100 chunks)
  BenchmarkLogger.section(`Scenario D: Mixed Escapes & Output (100 alternating chunks = 206.4 KB, n=${scenarioTrials})`);
  const chunksD = Array.from({ length: 100 }, (_, i) => i % 2 === 0 ? Buffer.alloc(32, 27) : Buffer.alloc(4096, 65));
  const resD = await runScenarioTrials(chunksD);
  results['scenarioD_mixed'] = { inputChunks: 100, ...resD };
  console.log(`  Direct:   ${resD.directFrames} WS frames in ${resD.directDeliveryDurationMs} ms`);
  console.log(`  Buffered: ${resD.bufferedFrames} WS frames in ${resD.bufferedDeliveryDurationMs} ms (${resD.frameReductionPct}% frame reduction)`);
  console.log(`  Integrity: 100% BIT-FOR-BIT MATCH`);

  // =========================================================================
  // Scenario E: Backpressure Throttling & Socket Drain Delivery Test
  // =========================================================================
  BenchmarkLogger.section('Scenario E: Backpressure Throttling & Drain Delivery (Interface Audit)');
  const bufferWithBackpressure = new TerminalStreamBuffer(serverWs, {
    maxBatchMs: 10,
    maxBatchBytes: 16384,
    maxBufferedAmount: 65536 // 64 KB threshold
  });

  // Attach real client listener to track end-to-end receipt of backpressure payloads
  const receivedCongestionChunks: Buffer[] = [];
  let onChunkReceived: (() => void) | null = null;
  clientWs.on('message', (data: Buffer) => {
    receivedCongestionChunks.push(Buffer.from(data));
    if (onChunkReceived) onChunkReceived();
  });

  // Emulate socket congestion by setting bufferedAmount > 64KB threshold
  Object.defineProperty(serverWs, 'bufferedAmount', {
    value: 70000,
    configurable: true,
    writable: true
  });

  const congestionChunk = Buffer.from('Congestion Test Chunk 12345 - Verified Delivery');
  bufferWithBackpressure.push(congestionChunk);

  // Trigger flush attempt during congestion
  bufferWithBackpressure.flush();
  
  // Verify internal buffer deferred transmission and retained chunks
  const pendingBytesDuringCongestion = (bufferWithBackpressure as any).currentBytes;
  Assertions.assertEqual(pendingBytesDuringCongestion, congestionChunk.length, 'Data must be retained in buffer during socket congestion');
  Assertions.assertEqual(receivedCongestionChunks.length, 0, 'Client must not receive payload while socket is congested');
  console.log(`  Congestion Trigger: socket bufferedAmount = 70,000 (> 64KB threshold)`);
  console.log(`  Throttling Active: flush deferred; ${pendingBytesDuringCongestion} bytes held in RAM (0 frames sent over wire)`);

  // Emulate socket drain: bufferedAmount drops to 0 and flush triggered
  (serverWs as any).bufferedAmount = 0;
  console.log(`  Socket Drain: bufferedAmount reset to 0; triggering drain flush`);
  
  const drainDeliveryPromise = new Promise<void>((resolve) => {
    if (receivedCongestionChunks.length > 0) return resolve();
    onChunkReceived = () => resolve();
    bufferWithBackpressure.flush();
  });

  await drainDeliveryPromise;

  const pendingBytesAfterDrain = (bufferWithBackpressure as any).currentBytes;
  Assertions.assertEqual(pendingBytesAfterDrain, 0, 'Buffer must be drained to 0 after socket clears');
  Assertions.assert(receivedCongestionChunks.length > 0, 'Client must receive retained payload after socket drain');
  
  const receivedCombined = Buffer.concat(receivedCongestionChunks);
  const deliveryMatches = receivedCombined.equals(congestionChunk);
  Assertions.assert(deliveryMatches, 'Payload delivered to client after drain must match original chunk bit-for-bit');
  console.log(`  Drain Completed: ${receivedCombined.length} bytes delivered to client (Bit-for-bit match: ${deliveryMatches ? 'YES ✓' : 'NO ✗'})`);

  results['backpressureAudit'] = {
    classification: 'Tier C (Emulated Socket-Level Interface Test)',
    backpressureThresholdBytes: 65536,
    emulatedSocketCongestionBytes: 70000,
    transmissionDeferredDuringCongestion: true,
    clientReceivedDuringCongestion: 0,
    dataRetainedInRamBytes: congestionChunk.length,
    flushedSuccessfullyOnDrain: true,
    clientReceivedAfterDrainBytes: receivedCombined.length,
    endToEndPayloadIntegrityVerified: deliveryMatches,
    scopeNote: 'Evaluated transport driver throttling logic and delivery upon drain. Physical OS kernel TCP socket buffer saturation was not performed.'
  };

  // Cleanup WebSockets
  await closeWsPair(wss, serverWs, clientWs);
  BenchmarkLogger.success('WebSocket server closed cleanly');

  const resultsPath = writeResultEnvelope('terminal-buffer-production.json', {
    benchmark: 'Terminal PTY Stream Buffer',
    tier: 'Tier A (Live WebSocket TCP Transport) / Tier C (Emulated Backpressure)',
    environment: env,
    config: {
      wsPort: WS_PORT,
      productionSource: 'backend/src/terminal/terminalStreamBuffer.ts'
    },
    results
  });

  BenchmarkLogger.success(`Results written to ${resultsPath}`);
  process.exit(0);
}

run().catch(err => {
  BenchmarkLogger.error(`Benchmark failed: ${err.message}\n${err.stack}`);
  process.exit(1);
});
