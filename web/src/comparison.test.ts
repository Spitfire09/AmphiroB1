import { describe, expect, it } from "vitest";
import { comparisonPoints } from "./comparison";
import type { Prices, Shower } from "./domain";

const prices: Prices = { waterPerM3: 80, energyPerKwh: 2 };
const shower: Shower = {
  key: "synthetic:42",
  deviceKey: "synthetic",
  id: 42,
  kind: "history",
  litres: 100,
  tempC: 38,
  flowLpm: 8,
  durationSeconds: null,
  energyKwh: 0.5,
  energySource: "estimated",
  coldTempC: 10,
  efficiencyPercent: 80,
  maxBreakRaw: null,
  rawPlainHex: "",
  observedAt: null,
  importedAt: 1,
  origin: "history",
};

describe("shower comparisons", () => {
  it("includes every saved shower by ID without inventing dates or merging devices", () => {
    const showers = [
      shower,
      { ...shower, id: 7, key: "synthetic:7", observedAt: 100 },
      { ...shower, deviceKey: "other", key: "other:42", importedAt: 2 },
    ];
    const points = comparisonPoints(showers, prices, "litres");
    expect(points.map((point) => point.shower.key)).toEqual(["synthetic:7", "synthetic:42", "other:42"]);
    expect(points.map((point) => point.shower.observedAt)).toEqual([100, null, null]);
    expect(showers[0]).toBe(shower);
  });

  it("distinguishes unknown and zero energy and preserves measured versus estimated labels", () => {
    expect(comparisonPoints([{ ...shower, energyKwh: null, energySource: null }], prices, "energy")[0])
      .toMatchObject({ value: null, qualifier: "" });
    expect(comparisonPoints([{ ...shower, energyKwh: 0, energySource: "measured" }], prices, "energy")[0])
      .toMatchObject({ value: 0, qualifier: "Målt" });
    expect(comparisonPoints([shower], prices, "energy")[0])
      .toMatchObject({ value: 0.5, qualifier: "Estimeret" });
  });

  it("recalculates prices and labels unknown, partial, estimated and demo values", () => {
    expect(comparisonPoints([shower], prices, "cost")[0])
      .toMatchObject({ value: 9, qualifier: "Estimeret energi" });
    expect(comparisonPoints([shower], { ...prices, energyPerKwh: 4 }, "cost")[0].value).toBe(10);
    expect(comparisonPoints([shower], { ...prices, waterPerM3: null }, "cost")[0].value).toBeNull();
    expect(comparisonPoints([{ ...shower, energyKwh: null }], prices, "cost")[0])
      .toMatchObject({ value: 8, qualifier: "Delvis pris" });
    expect(comparisonPoints([{ ...shower, origin: "demo" }], prices, "litres")[0].qualifier).toBe("Demo");
  });
});
