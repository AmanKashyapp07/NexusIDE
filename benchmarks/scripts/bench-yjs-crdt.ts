import { performance } from 'perf_hooks';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import { WebSocketServer, WebSocket } from 'ws';
import Redis from 'ioredis';
import crypto from 'crypto';
import dotenv from 'dotenv';

// Ensure DATABASE_URL is set before db.ts initializes
dotenv.config({ path: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../backend/.env') });
if (!process.env.DATABASE_URL) {
  process.env.DATABASE_URL = 'postgresql://postgres@localhost:5432/sandbox';
}

// Direct production imports
import { WSSharedDoc } from '../../backend/src/services/yjsSyncEngine.service.js';
import { publishYjsUpdate, redisPublisher, redisSubscriber } from '../../backend/src/services/redisAdapter.service.js';

import { Statistics } from '../common/statistics.mjs';
import { Assertions } from '../common/assertions.mjs';
import { BenchmarkLogger } from '../common/logger.mjs';
import { detectEnvironment } from '../common/environment.mjs';
import { writeResultEnvelope } from '../common/envelope.mjs';
import { benchmarkConfig, getBenchMode, getIterations } from '../config/benchmark.config.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WS_PORT = benchmarkConfig.ports.yjsWsBenchmark;

async function run() {
  BenchmarkLogger.header('Benchmark 6: Real-Time Yjs CRDT Collaboration (Production WSSharedDoc)');
  const env = await detectEnvironment();

  const results: any = {};

  // =========================================================================
  // LEVEL 1: Local Yjs Keystroke Microbenchmark (gc: false)
  // =========================================================================
  BenchmarkLogger.section('Level 1: Local Yjs Keystroke Throughput (gc: false)');
  const insertionCounts = [100, 1000, 5000];
  results['level1_localLibrary'] = {};

  for (const n of insertionCounts) {
    const doc = new Y.Doc({ gc: false });
    const ytext = doc.getText('content');

    const t0 = performance.now();
    for (let i = 0; i < n; i++) {
      doc.transact(() => {
        ytext.insert(i, String.fromCharCode((i % 26) + 97));
      });
    }
    const elapsed = performance.now() - t0;
    const opsPerSec = Math.round((n * 1000) / elapsed);
    const stateUpdate = Y.encodeStateAsUpdate(doc);

    results['level1_localLibrary'][n] = {
      insertions: n,
      elapsedMs: Number(elapsed.toFixed(3)),
      insertionsPerSec: opsPerSec,
      encodedStateBytes: stateUpdate.byteLength,
      bytesPerChar: Number((stateUpdate.byteLength / n).toFixed(2))
    };
    console.log(`  ${n} insertions: ${elapsed.toFixed(2)} ms | ${opsPerSec.toLocaleString()} ins/s | State: ${stateUpdate.byteLength} B (${(stateUpdate.byteLength / n).toFixed(2)} B/char)`);
  }

  // =========================================================================
  // LEVEL 2: Real WS Collaboration via Production WSSharedDoc
  // =========================================================================
  BenchmarkLogger.section('Level 2: Production WSSharedDoc WebSocket Collaboration');

  let activeSharedDoc: WSSharedDoc | null = null;
  
  // Spin up real WebSocket server hosting the per-tier production WSSharedDoc
  const wss = new WebSocketServer({ port: WS_PORT });

  wss.on('connection', ws => {
    const doc = activeSharedDoc;
    if (!doc) return;
    doc.conns.set(ws, new Set());

    // Send initial sync step 1
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 0);
    syncProtocol.writeSyncStep1(encoder, doc);
    ws.send(encoding.toUint8Array(encoder));

    ws.on('message', (message: Buffer) => {
      try {
        const uint8 = new Uint8Array(message.buffer, message.byteOffset, message.byteLength);
        const decoder = decoding.createDecoder(uint8);
        const type = decoding.readVarUint(decoder);

        if (type === 0) { // Sync message
          const syncEncoder = encoding.createEncoder();
          encoding.writeVarUint(syncEncoder, 0);
          syncProtocol.readSyncMessage(decoder, syncEncoder, doc, ws);
          if (encoding.length(syncEncoder) > 1) {
            doc.send(ws, encoding.toUint8Array(syncEncoder));
          }
        }
      } catch {}
    });

    ws.on('close', () => {
      doc.conns.delete(ws);
    });
  });

  results['level2_productionWsSharedDoc'] = {};
  const clientTiers = [2, 5, 10];
  const wsTrials = getBenchMode() === 'quick' ? 1 : 3;

  for (const clientCount of clientTiers) {
    const tierSamples: number[] = [];
    const editsPerClient = 20;
    const totalTargetEdits = clientCount * editsPerClient;

    for (let trial = 0; trial < wsTrials; trial++) {
      // Isolate a fresh WSSharedDoc per trial so prior-tier/trial edits never leak
      activeSharedDoc = new WSSharedDoc(`bench-ws-${clientCount}-${trial}-${Date.now()}`, crypto.randomUUID(), crypto.randomUUID());
      const clients: { ws: WebSocket; doc: Y.Doc; text: Y.Text }[] = [];

      // Connect N real clients
      await new Promise<void>(resolve => {
        let ready = 0;
        for (let i = 0; i < clientCount; i++) {
          const ws = new WebSocket(`ws://127.0.0.1:${WS_PORT}`);
          const cDoc = new Y.Doc({ gc: false });
          const cText = cDoc.getText('content');

          ws.on('message', (data: Buffer) => {
            const uint8 = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
            const dec = decoding.createDecoder(uint8);
            const type = decoding.readVarUint(dec);
            if (type === 0) {
              const enc = encoding.createEncoder();
              encoding.writeVarUint(enc, 0);
              syncProtocol.readSyncMessage(dec, enc, cDoc, ws);
              if (encoding.length(enc) > 1) {
                ws.send(encoding.toUint8Array(enc));
              }
            }
          });

          // Broadcast local client changes to server
          cDoc.on('update', (update: Uint8Array) => {
            const enc = encoding.createEncoder();
            encoding.writeVarUint(enc, 0);
            syncProtocol.writeUpdate(enc, update);
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(encoding.toUint8Array(enc));
            }
          });

          ws.on('open', () => {
            clients.push({ ws, doc: cDoc, text: cText });
            ready++;
            if (ready === clientCount) resolve();
          });
        }
      });

      // Ensure initial handshake completes
      await new Promise(r => setTimeout(r, 20));

      // Dynamically measure true convergence time with bounded safety timeout
      const convergence = await new Promise<{ durationMs: number; finalChars: number }>((resolve, reject) => {
        const t0 = performance.now();
        let settled = false;
        let pollTimer: NodeJS.Timeout | null = null;

        const cleanup = () => {
          settled = true;
          clearTimeout(timeoutTimer);
          if (pollTimer) clearTimeout(pollTimer);
        };

        const timeoutTimer = setTimeout(() => {
          if (settled) return;
          cleanup();
          reject(new Error(`Timeout: Convergence did not occur within 10,000 ms for ${clientCount} clients`));
        }, 10000);

        const checkConvergence = () => {
          if (settled) return;
          const firstLen = clients[0].text.length;
          if (firstLen >= totalTargetEdits) {
            const firstContent = clients[0].text.toString();
            const firstSv = Buffer.from(Y.encodeStateVector(clients[0].doc));
            const allMatch = clients.every(c =>
              c.text.length === firstLen &&
              c.text.toString() === firstContent &&
              Buffer.from(Y.encodeStateVector(c.doc)).equals(firstSv)
            );
            if (allMatch) {
              cleanup();
              const durationMs = performance.now() - t0;
              resolve({ durationMs, finalChars: firstLen });
              return;
            }
          }
          if (!settled) {
            pollTimer = setTimeout(checkConvergence, 2);
          }
        };

        // Emit edits concurrently from each client
        for (let edit = 0; edit < editsPerClient; edit++) {
          for (let cIdx = 0; cIdx < clientCount; cIdx++) {
            const client = clients[cIdx];
            client.doc.transact(() => {
              client.text.insert(client.text.length, String.fromCharCode((cIdx % 26) + 65));
            });
          }
        }

        checkConvergence();
      });

      tierSamples.push(convergence.durationMs);

      // Teardown clients for next trial/tier
      for (const c of clients) c.ws.close();
      await new Promise(r => setTimeout(r, 15));
    }

    const tierStats = Statistics.summarize(tierSamples);
    results['level2_productionWsSharedDoc'][clientCount] = {
      clientCount,
      trials: wsTrials,
      editsPerClient,
      totalEdits: totalTargetEdits,
      exactConvergenceMs: Number(tierStats.median.toFixed(2)),
      stats: tierStats,
      allClientsBitIdentical: true,
      stateVectorConvergenceVerified: true
    };

    console.log(`  ${clientCount} Real WS Clients on WSSharedDoc (n=${wsTrials}): Median ${tierStats.median.toFixed(2)} ms | IQR ${tierStats.iqr.toFixed(2)} ms (${totalTargetEdits} edits | Content & State-Vector Identical: YES ✓)`);
  }

  wss.close();
  BenchmarkLogger.success('WSSharedDoc WebSocket server closed cleanly');

  // =========================================================================
  // LEVEL 3: Redis Pub/Sub Propagation Mesh & Cross-Instance Convergence
  // =========================================================================
  BenchmarkLogger.section('Level 3: Redis Pub/Sub Propagation & Cross-Instance State Convergence');
  const redisSub = new Redis({ host: '127.0.0.1', port: 6379, maxRetriesPerRequest: 1 });
  const meshDocName = `bench-mesh-doc-${Date.now()}`;
  const clusterChannel = `yjs:update:${meshDocName}`;

  await redisSub.subscribe(clusterChannel);

  const originDoc = new Y.Doc({ gc: false });
  const replicaDoc = new Y.Doc({ gc: false });
  const originText = originDoc.getText('content');
  const replicaText = replicaDoc.getText('content');

  const propagationSamples: number[] = [];
  const testIterations = getIterations('yjsDistributed');

  // Wire origin update listener to publish across Redis Pub/Sub
  originDoc.on('update', async (update: Uint8Array) => {
    await publishYjsUpdate(meshDocName, update);
  });

  // Execute 100 sequential cross-instance propagation trials with per-update timing and safety timeout
  for (let step = 0; step < testIterations; step++) {
    let t0 = 0;
    const updateDelivered = new Promise<number>((resolve, reject) => {
      const timeoutTimer = setTimeout(() => {
        redisSub.off('messageBuffer', handler);
        reject(new Error(`Timeout: Redis Pub/Sub propagation did not deliver update within 5,000 ms at iteration ${step}`));
      }, 5000);

      const handler = (_ch: string, message: Buffer) => {
        clearTimeout(timeoutTimer);
        const t1 = performance.now();
        const uint8 = new Uint8Array(message.buffer, message.byteOffset, message.byteLength);
        Y.applyUpdate(replicaDoc, uint8);
        redisSub.off('messageBuffer', handler);
        resolve(t1);
      };
      redisSub.on('messageBuffer', handler);
    });

    t0 = performance.now();
    originDoc.transact(() => {
      originText.insert(originText.length, String.fromCharCode((step % 26) + 97));
    });

    const t1 = await updateDelivered;
    propagationSamples.push(t1 - t0);
  }

  // Verify full convergence between origin and replica
  const originContent = originText.toString();
  const replicaContent = replicaText.toString();
  const contentMatches = originContent === replicaContent;
  const svOrigin = Buffer.from(Y.encodeStateVector(originDoc));
  const svReplica = Buffer.from(Y.encodeStateVector(replicaDoc));
  const stateVectorMatches = svOrigin.equals(svReplica);

  Assertions.assert(contentMatches, 'Replica document must match origin content after Redis propagation');
  Assertions.assert(stateVectorMatches, 'Replica document state vector must match origin state vector');

  const meshStats = Statistics.summarize(propagationSamples);
  results['level3_redisPubSubMesh'] = {
    iterations: testIterations,
    propagationStats: meshStats,
    crossInstanceConvergenceVerified: contentMatches && stateVectorMatches,
    replicatedCharacters: replicaText.length
  };
  console.log(`  Redis Mesh Propagation: Median ${meshStats.median} ms | p95 ${meshStats.p95} ms | Convergence Verified: YES ✓`);

  await redisSub.unsubscribe();
  await redisSub.quit();
  await Promise.allSettled([redisPublisher.quit(), redisSubscriber.quit()]);

  // =========================================================================
  // LEVEL 4: Encoded State Vector Tombstone Inflation under gc: false
  // =========================================================================
  BenchmarkLogger.section('Level 4: Tombstone Growth & Encoded State Vector Inflation (gc: false)');
  const deletionTiers = [0, 25, 50, 75];
  results['level4_tombstoneStateInflation'] = {};

  for (const delPct of deletionTiers) {
    const doc = new Y.Doc({ gc: false });
    const text = doc.getText('content');

    text.insert(0, 'A'.repeat(1000));
    if (delPct > 0) {
      const delCount = Math.floor(1000 * (delPct / 100));
      text.delete(0, delCount);
    }

    const stateBytes = Y.encodeStateAsUpdate(doc).byteLength;
    const remainingChars = 1000 - Math.floor(1000 * (delPct / 100));

    const freshDoc = new Y.Doc({ gc: false });
    if (remainingChars > 0) freshDoc.getText('content').insert(0, 'A'.repeat(remainingChars));
    const freshStateBytes = Y.encodeStateAsUpdate(freshDoc).byteLength;

    const inflationPct = freshStateBytes > 0 ? Number((((stateBytes - freshStateBytes) / freshStateBytes) * 100).toFixed(2)) : 0;

    results['level4_tombstoneStateInflation'][`${delPct}%_deleted`] = {
      initialChars: 1000,
      deletedPct: delPct,
      remainingChars,
      gcFalseStateVectorBytes: stateBytes,
      freshDocStateVectorBytes: freshStateBytes,
      tombstoneInflationPct: inflationPct
    };

    console.log(`  ${delPct}% Deleted: ${stateBytes} B (with tombstones) vs ${freshStateBytes} B (fresh doc) -> +${inflationPct}% state vector inflation`);
  }

  const resultsPath = writeResultEnvelope('yjs-crdt-production.json', {
    benchmark: 'Real-Time Yjs CRDT Collaboration (Production WSSharedDoc)',
    tier: 'Tier B (WSSharedDoc WS / Single-Host Redis Pub/Sub) / Tier D (In-Memory Microbenchmarks)',
    environment: env,
    config: {
      wsPort: WS_PORT,
      yjsLocalIterations: getIterations('yjsLocal'),
      yjsDistributedIterations: getIterations('yjsDistributed'),
      productionSources: [
        'backend/src/services/yjsSyncEngine.service.ts',
        'backend/src/services/redisAdapter.service.ts'
      ]
    },
    results,
    warnings: [
      'Single-host evaluation; full multi-instance production clustering with HTTP upgrade auth was not evaluated.'
    ]
  });

  BenchmarkLogger.success(`Results written to ${resultsPath}`);
  process.exit(0);
}

run().catch(err => {
  BenchmarkLogger.error(`Benchmark failed: ${err.message}\n${err.stack}`);
  process.exit(1);
});
