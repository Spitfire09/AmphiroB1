import type { Reading } from "./protocol";
import type { AmphiroAdapter } from "./transport";

export class MockBleAdapter implements AmphiroAdapter {
  private timer: number | undefined;
  private step = 0;
  private callback?: (reading: Reading) => void;
  readonly deviceKey = "demo-device";

  async startLive(onReading: (reading: Reading) => void): Promise<void> {
    this.callback = onReading;
    this.step = 0;
    this.emit();
    this.timer = window.setInterval(() => this.emit(), 1400);
  }

  async readHistory(startId: number, endId: number): Promise<Reading[]> {
    const rows: Reading[] = [];
    for (let id = startId; id <= endId; id += 1) {
      rows.push({
        id,
        kind: "history",
        litres: 35 + (id % 7) * 2.5,
        tempC: 37,
        flowLpm: 7.5,
        durationSeconds: null,
        energyKwh: 0.65 + (id % 5) * 0.08,
        energySource: "estimated",
        coldTempC: 10,
        efficiencyPercent: 65,
        maxBreakRaw: 2,
        rawPlainHex: "DEMO-SYNTHETIC",
      });
    }
    return rows;
  }

  async stop(): Promise<void> {
    if (this.timer !== undefined) window.clearInterval(this.timer);
    this.timer = undefined;
    this.callback = undefined;
  }

  private emit(): void {
    if (!this.callback) return;
    const values = [
      { litres: 0.9, tempC: 26, flowLpm: 3.1, durationSeconds: 21, energyKwh: 0.016 },
      { litres: 4.8, tempC: 36, flowLpm: 7.2, durationSeconds: 48, energyKwh: 0.11 },
      { litres: 12.6, tempC: 38, flowLpm: 7.6, durationSeconds: 122, energyKwh: 0.34 },
      { litres: 24.3, tempC: 37, flowLpm: 7.4, durationSeconds: 244, energyKwh: 0.68 },
    ];
    const sample = values[Math.min(this.step, values.length - 1)]!;
    this.callback({
      id: 5012,
      kind: "live",
      ...sample,
      energySource: "measured",
      coldTempC: null,
      efficiencyPercent: null,
      maxBreakRaw: null,
      rawPlainHex: "DEMO-SYNTHETIC",
    });
    this.step += 1;
  }
}
