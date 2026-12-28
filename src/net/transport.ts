/** All that rooms and race sync need from a connection. `mesh.ts` is the real one; tests use a fake. */
export interface Transport {
  readonly selfId: string;
  peers(): readonly string[];
  sendFast(data: ArrayBuffer): void;                 // to all; may be lost
  sendReliable(data: object, to?: string): void;     // JSON; to all if `to` is absent
  onFast(cb: (from: string, data: ArrayBuffer) => void): void;
  onReliable(cb: (from: string, data: unknown) => void): void;
  onPeers(cb: (peers: readonly string[]) => void): void;
  close(): void;
}
