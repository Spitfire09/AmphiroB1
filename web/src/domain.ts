import type { Reading } from "./protocol";

export interface Prices {
  waterPerM3: number | null;
  energyPerKwh: number | null;
}

export interface Shower extends Reading {
  key: string;
  deviceKey: string;
  observedAt: number | null;
  importedAt: number;
  origin: "demo" | "live" | "history";
}

export interface Cost {
  amount: number | null;
  complete: boolean;
}

function maxKnown(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.max(a, b);
}

export function mergeShower(previous: Shower | undefined, incoming: Shower): Shower {
  if (!previous) return incoming;
  if (previous.kind === "history" && incoming.kind === "live") return previous;

  if (incoming.kind === "history") {
    return {
      ...previous,
      ...incoming,
      key: previous.key,
      importedAt: previous.importedAt,
      observedAt: previous.observedAt,
    };
  }

  return {
    ...previous,
    ...incoming,
    key: previous.key,
    importedAt: previous.importedAt,
    litres: Math.max(previous.litres, incoming.litres),
    durationSeconds: maxKnown(previous.durationSeconds, incoming.durationSeconds),
    energyKwh: incoming.energyKwh ?? previous.energyKwh,
    energySource: incoming.energyKwh === null ? previous.energySource : incoming.energySource,
    observedAt: previous.observedAt ?? incoming.observedAt,
  };
}

export function calculateCost(litres: number, energyKwh: number | null, prices: Prices): Cost {
  if (prices.waterPerM3 === null) return { amount: null, complete: false };
  const waterCost = (litres / 1000) * prices.waterPerM3;
  if (energyKwh === null || prices.energyPerKwh === null) {
    return { amount: waterCost, complete: false };
  }
  return { amount: waterCost + energyKwh * prices.energyPerKwh, complete: true };
}

export interface Backup {
  version: 1;
  exportedAt: string;
  prices: Prices;
  showers: Shower[];
}

export function isBackup(value: unknown): value is Backup {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<Backup>;
  if (candidate.version !== 1 || !Array.isArray(candidate.showers)) return false;
  if (!candidate.prices || typeof candidate.prices !== "object") return false;
  const prices = candidate.prices as Partial<Prices>;
  const validPrice = (price: unknown): boolean =>
    price === null || (typeof price === "number" && Number.isFinite(price) && price >= 0);
  if (!validPrice(prices.waterPerM3) || !validPrice(prices.energyPerKwh)) return false;
  return candidate.showers.every((row) => {
    if (typeof row !== "object" || row === null) return false;
    const shower = row as Partial<Shower>;
    return (
      typeof shower.key === "string" &&
      typeof shower.deviceKey === "string" &&
      Number.isInteger(shower.id) &&
      shower.id! >= 1 &&
      shower.id! <= 65535 &&
      shower.key === `${shower.deviceKey}:${shower.id}` &&
      (shower.kind === "live" || shower.kind === "history") &&
      (shower.origin === "demo" || shower.origin === "live" || shower.origin === "history") &&
      typeof shower.litres === "number" &&
      Number.isFinite(shower.litres) &&
      shower.litres >= 0 &&
      typeof shower.tempC === "number" &&
      Number.isFinite(shower.tempC) &&
      shower.tempC >= 0 &&
      shower.tempC <= 100 &&
      typeof shower.flowLpm === "number" &&
      Number.isFinite(shower.flowLpm) &&
      shower.flowLpm >= 0 &&
      Number.isFinite(shower.importedAt) &&
      (shower.observedAt === null || (typeof shower.observedAt === "number" && Number.isFinite(shower.observedAt))) &&
      (shower.durationSeconds === null || (typeof shower.durationSeconds === "number" && Number.isFinite(shower.durationSeconds))) &&
      (shower.energyKwh === null || (typeof shower.energyKwh === "number" && Number.isFinite(shower.energyKwh) && shower.energyKwh >= 0)) &&
      (shower.energySource === null || shower.energySource === "measured" || shower.energySource === "estimated") &&
      typeof shower.rawPlainHex === "string"
    );
  });
}
