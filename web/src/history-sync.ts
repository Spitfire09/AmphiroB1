import type { LogEntry } from "./activity-log";
import type { Reading } from "./protocol";

export const HISTORY_PAUSE_MS = 1500;

export function automaticHistoryStart(liveId: number, savedIds: number[], savedStart?: number): number {
  const previous = savedIds.filter((id) => id >= 1 && id < liveId);
  const start = previous.length ? previous.reduce((lowest, id) => Math.min(lowest, id)) : Math.max(1, liveId - 220);
  return savedStart !== undefined && savedStart >= 1 && savedStart < liveId ? Math.min(start, savedStart) : start;
}

function pause(signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const aborted = (): void => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", aborted);
      resolve();
    }, HISTORY_PAUSE_MS);
    signal.addEventListener("abort", aborted, { once: true });
  });
}

interface SyncOptions {
  startId: number;
  endId: number;
  knownIds: Set<number>;
  signal: AbortSignal;
  read: (startId: number, endId: number, signal: AbortSignal) => Promise<Reading[]>;
  save: (readings: Reading[]) => Promise<void>;
  log: (level: LogEntry["level"], message: string, details?: LogEntry["details"]) => void;
}

export interface SyncResult {
  saved: number;
  missing: number;
  stoppedEarly: boolean;
}

export async function syncHistory(options: SyncOptions): Promise<SyncResult> {
  const { startId, endId, knownIds, signal, read, save, log } = options;
  if (!Number.isInteger(startId) || !Number.isInteger(endId) || startId < 1 || endId > 65535 || endId < startId) {
    throw new RangeError("Vælg et gyldigt historikinterval mellem 1 og 65535.");
  }
  const missing = new Set<number>();
  for (let id = startId; id <= endId; id++) if (!knownIds.has(id)) missing.add(id);
  const result: SyncResult = { saved: 0, missing: missing.size, stoppedEarly: false };
  log("info", "Historikhentning startet; nyeste ID'er først.", { startId, endId, missing: missing.size, pauseMs: HISTORY_PAUSE_MS });
  let emptyBatches = 0;
  let requests = 0;
  const request = async (ids: number[], attempt: number): Promise<number> => {
    signal.throwIfAborted();
    if (requests > 0) await pause(signal);
    signal.throwIfAborted();
    requests++;
    const low = ids[ids.length - 1]!;
    const high = ids[0]!;
    log("info", "Henter portion.", { startId: low, endId: high, attempt });
    const started = Date.now();
    const readings = await read(low, high, signal);
    signal.throwIfAborted();
    const unique = new Map(readings
      .filter((reading) => reading.kind === "history" && ids.includes(reading.id) && missing.has(reading.id))
      .map((reading) => [reading.id, reading]));
    await save([...unique.values()]);
    for (const id of unique.keys()) missing.delete(id);
    result.saved += unique.size;
    result.missing = missing.size;
    log(unique.size === ids.length ? "info" : "warning", "Portion afsluttet.", {
      startId: low, endId: high, attempt, receivedIds: [...unique.keys()].sort((a, b) => a - b),
      missingIds: ids.filter((id) => missing.has(id)).sort((a, b) => a - b),
      elapsedMs: Date.now() - started, saved: result.saved, remaining: missing.size,
    });
    return unique.size;
  };
  for (let high = endId; high >= startId;) {
    signal.throwIfAborted();
    if (!missing.has(high)) {
      high--;
      continue;
    }
    const ids = [high--];
    while (ids.length < 9 && high >= startId && missing.has(high)) ids.push(high--);
    let received = await request(ids, 1);
    const retry = ids.filter((id) => missing.has(id));
    // Keep retries within the original nine-ID range; late duplicate replies are harmless.
    if (retry.length) received += await request(retry, 2);
    emptyBatches = received === 0 ? emptyBatches + 1 : 0;
    if (emptyBatches === 3) {
      result.stoppedEarly = true;
      log("warning", "Stoppet efter tre tomme portioner. Manglende bade er ikke markeret som hentet.", { remaining: missing.size });
      break;
    }
  }
  log(result.missing ? "warning" : "info", "Historikhentning afsluttet.", {
    saved: result.saved, missing: result.missing, stoppedEarly: Number(result.stoppedEarly),
  });
  return result;
}
