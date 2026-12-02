import { describe, expect, it } from "vitest";
import { calculateCost, mergeShower, type Shower } from "./domain";

const base: Shower = {
  key: "device-1:4012",
  deviceKey: "device-1",
  id: 4012,
  kind: "live",
  litres: 1.2,
  tempC: 26,
  flowLpm: 3.1,
  durationSeconds: 20,
  energyKwh: 0.02,
  energySource: "measured",
  coldTempC: null,
  efficiencyPercent: null,
  maxBreakRaw: null,
  rawPlainHex: "AB",
  observedAt: 10,
  importedAt: 10,
  origin: "live",
};

describe("local shower data", () => {
  it("does not replace final history with stale live readings", () => {
    const history = { ...base, kind: "history" as const, origin: "history" as const, observedAt: null };
    expect(mergeShower(history, { ...base, litres: 0.1, observedAt: 20 })).toBe(history);
  });

  it("keeps live totals monotonic and does not invent an observation time for history", () => {
    const updated = mergeShower(base, { ...base, litres: 0.8, durationSeconds: 18, observedAt: 30 });
    expect(updated.litres).toBe(1.2);
    expect(updated.durationSeconds).toBe(20);
    expect(updated.observedAt).toBe(10);
    const history = mergeShower(base, {
      ...base,
      kind: "history",
      origin: "history",
      observedAt: null,
      durationSeconds: null,
      energyKwh: null,
      energySource: null,
    });
    expect(history.observedAt).toBe(10);
    expect(history.kind).toBe("history");
    expect(history.importedAt).toBe(base.importedAt);
  });

  it("returns explicitly partial cost when energy or a price is unknown", () => {
    expect(calculateCost(100, null, { waterPerM3: 80, energyPerKwh: 2 })).toEqual({
      amount: 8,
      complete: false,
    });
    expect(calculateCost(100, 0.5, { waterPerM3: 80, energyPerKwh: 2 })).toEqual({
      amount: 9,
      complete: true,
    });
    expect(calculateCost(100, 0.5, { waterPerM3: null, energyPerKwh: 2 }).amount).toBeNull();
  });

  it("preserves the first import time when fetching history again without inventing a shower date", () => {
    const history: Shower = { ...base, kind: "history", observedAt: null, importedAt: 100 };
    const reimported = mergeShower(history, { ...history, importedAt: 200 });
    expect(reimported.importedAt).toBe(100);
    expect(reimported.observedAt).toBeNull();
    const anotherShower = mergeShower(undefined, { ...history, id: 4013, key: "device-1:4013", importedAt: 300 });
    expect(anotherShower.importedAt).toBe(300);
    expect(anotherShower.observedAt).toBeNull();
  });
});
