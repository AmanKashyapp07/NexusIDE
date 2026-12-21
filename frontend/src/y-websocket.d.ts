declare module 'y-websocket' {
  import * as Y from 'yjs';
  import type { Awareness } from 'y-protocols/awareness';

  export interface ProviderStatusEvent {
    status: 'connected' | 'disconnected' | 'connecting';
  }

  export type ProviderEventArg = boolean | ProviderStatusEvent | unknown;

  export class WebsocketProvider {
    constructor(
      serverUrl: string,
      roomName: string,
      doc: Y.Doc,
      opts?: {
        connect?: boolean;
        awareness?: Awareness;
        params?: { [key: string]: string };
        maxBackoffTime?: number;
        WebSocketPolyfill?: typeof WebSocket;
        resyncInterval?: number;
      }
    );
    doc: Y.Doc;
    awareness: Awareness;
    wsconnected: boolean;
    wsconnecting: boolean;
    bcconnected: boolean;
    shouldConnect: boolean;
    synced: boolean;
    on(event: 'status', listener: (ev: ProviderStatusEvent) => void): void;
    on(event: 'sync', listener: (isSynced: boolean) => void): void;
    on(event: 'status', listener: (ev: ProviderStatusEvent) => void): void;
    on(event: 'sync', listener: (isSynced: boolean) => void): void;
    on(event: string, listener: (...args: ProviderEventArg[]) => void): void;
    once(event: 'status', listener: (ev: ProviderStatusEvent) => void): void;
    once(event: 'sync', listener: (isSynced: boolean) => void): void;
    once(event: string, listener: (...args: ProviderEventArg[]) => void): void;
    off(event: 'status', listener: (ev: ProviderStatusEvent) => void): void;
    off(event: 'sync', listener: (isSynced: boolean) => void): void;
    off(event: string, listener: (...args: ProviderEventArg[]) => void): void;
    destroy(): void;
  }
}
