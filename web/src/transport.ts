import type { Reading } from "./protocol";

export interface AmphiroAdapter {
  readonly deviceKey: string | null;
  startLive(onReading: (reading: Reading) => void, manualMac: string, pairingCode?: string): Promise<void>;
  readHistory(startId: number, endId: number, signal?: AbortSignal): Promise<Reading[]>;
  stop(): Promise<void>;
}
