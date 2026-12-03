import { afterEach, describe, expect, it, vi } from "vitest";
import { automaticHistoryStart, HISTORY_PAUSE_MS, syncHistory } from "./history-sync";
import type { Reading } from "./protocol";

const reading = (id: number): Reading => ({
  id, kind: "history", litres: 25, tempC: 38, flowLpm: 8, durationSeconds: null,
  energyKwh: null, energySource: null, coldTempC: null, efficiencyPercent: null,
  maxBreakRaw: null, rawPlainHex: "SYNTHETIC",
});

afterEach(() => vi.useRealTimers());

describe("chunked history catch-up", () => {
  it("uses previous local IDs or a recent window without including the current shower", () => {
    expect(automaticHistoryStart(4010, [])).toBe(3790);
    expect(automaticHistoryStart(4010, [100, 108, 4010])).toBe(100);
    expect(automaticHistoryStart(3, [])).toBe(1);
    expect(automaticHistoryStart(4010, [4001, 4009], 3790)).toBe(3790);
    expect(automaticHistoryStart(4011, [4001, 4009], 3790)).toBe(3790);
  });

  it("fetches newest gaps first, skips final history, and pauses between requests", async () => {
    vi.useFakeTimers();
    const calls: number[][] = [];
    const times: number[] = [];
    const save = vi.fn(async () => undefined);
    const task = syncHistory({
      startId: 100, endId: 120, knownIds: new Set([110]), signal: new AbortController().signal,
      read: async (start, end) => {
        calls.push([start, end]);
        times.push(Date.now());
        return Array.from({ length: end - start + 1 }, (_, index) => reading(start + index));
      },
      save, log: vi.fn(),
    });
    await vi.runAllTimersAsync();
    expect(await task).toEqual({ saved: 20, missing: 0, stoppedEarly: false });
    expect(calls).toEqual([[112, 120], [111, 111], [101, 109], [100, 100]]);
    expect(times.slice(1).every((time, index) => time - times[index]! >= HISTORY_PAUSE_MS)).toBe(true);
    expect(save).toHaveBeenCalledTimes(4);
  });

  it("saves partial responses, retries only missing IDs, and ignores duplicates and unrelated frames", async () => {
    vi.useFakeTimers();
    const read = vi.fn()
      .mockResolvedValueOnce([reading(102), reading(102), reading(999), { ...reading(101), kind: "live" }])
      .mockResolvedValueOnce([reading(100), reading(101), reading(102)]);
    const save = vi.fn(async () => undefined);
    const task = syncHistory({
      startId: 100, endId: 102, knownIds: new Set(), signal: new AbortController().signal,
      read, save, log: vi.fn(),
    });
    await vi.runAllTimersAsync();
    expect(await task).toEqual({ saved: 3, missing: 0, stoppedEarly: false });
    expect(read.mock.calls.map(([start, end]) => [start, end])).toEqual([[100, 102], [100, 101]]);
    expect(save.mock.calls).toEqual([[[reading(102)]], [[reading(100), reading(101)]]]);
  });

  it("stops after three empty portions without pretending the remaining IDs were fetched", async () => {
    vi.useFakeTimers();
    const read = vi.fn(async () => []);
    const log = vi.fn();
    const task = syncHistory({
      startId: 1, endId: 100, knownIds: new Set(), signal: new AbortController().signal,
      read, save: vi.fn(), log,
    });
    await vi.runAllTimersAsync();
    expect(await task).toEqual({ saved: 0, missing: 100, stoppedEarly: true });
    expect(read).toHaveBeenCalledTimes(6);
    expect(log).toHaveBeenCalledWith("warning", expect.stringContaining("tre tomme"), { remaining: 100 });
  });

  it("cancels during the pause without sending another request", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const read = vi.fn(async (start: number, end: number) =>
      Array.from({ length: end - start + 1 }, (_, index) => reading(start + index)));
    const save = vi.fn(async () => undefined);
    const task = syncHistory({
      startId: 1, endId: 10, knownIds: new Set(), signal: controller.signal, read, save, log: vi.fn(),
    });
    const rejected = expect(task).rejects.toMatchObject({ name: "AbortError" });
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    await rejected;
    expect(read).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("propagates read and storage failures instead of reporting success", async () => {
    const options = {
      startId: 1, endId: 1, knownIds: new Set<number>(), signal: new AbortController().signal,
      read: vi.fn(async () => [reading(1)]), save: vi.fn(async () => undefined), log: vi.fn(),
    };
    options.read.mockRejectedValueOnce(new Error("radio failed"));
    await expect(syncHistory(options)).rejects.toThrow("radio failed");
    options.save.mockRejectedValueOnce(new Error("disk full"));
    await expect(syncHistory(options)).rejects.toThrow("disk full");
  });
});
