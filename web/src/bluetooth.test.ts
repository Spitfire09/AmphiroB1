import { afterEach, describe, expect, it, vi } from "vitest";
import { GattAdapter } from "./bluetooth";
import { checksum, encryptPacket, keyFromMac } from "./protocol";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("B1 live advertisement permissions", () => {
  it("receives rotating manufacturer data from the selected device with offset views", async () => {
    let allowedManufacturerIds = new Set<number>();
    const device = new EventTarget();
    const server = {
      connected: true,
      connect: vi.fn(async () => server),
      disconnect: vi.fn(),
      getPrimaryService: vi.fn(async () => ({
        getCharacteristic: vi.fn(async () => ({
          readValue: vi.fn(async () => new DataView(Uint8Array.from([0, 17, 34, 51, 68, 85]).buffer)),
        })),
      })),
    };
    const requestDevice = vi.fn(async (options: { optionalManufacturerData?: number[] }) => {
      allowedManufacturerIds = new Set(options.optionalManufacturerData);
      return Object.assign(device, {
        id: "synthetic-device",
        gatt: server,
        watchAdvertisements: vi.fn(async () => undefined),
        unwatchAdvertisements: vi.fn(),
      });
    });
    vi.stubGlobal("window", { isSecureContext: true });
    vi.stubGlobal("navigator", { bluetooth: { requestDevice } });
    const adapter = new GattAdapter();
    const onReading = vi.fn();
    await adapter.startLive(onReading, "");

    expect(requestDevice).toHaveBeenCalledWith(expect.objectContaining({
      filters: [{ namePrefix: "amphiro_b1" }],
    }));
    // Every 16-bit value is possible; granting only the first ID loses updates.
    expect(allowedManufacturerIds.size).toBe(0x10000);
    const observedIds = new Set<number>();
    for (const litresRaw of [25, 30, 35]) {
      const plaintext = new Uint8Array(18);
      plaintext[0] = 0x11;
      plaintext[4] = 42;
      plaintext[8] = litresRaw;
      plaintext[13] = 38;
      plaintext[14] = 80;
      plaintext[16] = 10;
      plaintext[2] = checksum(plaintext, 3);
      const wire = encryptPacket(keyFromMac("00:11:22:33:44:55"), plaintext);
      const companyId = wire[0]! | (wire[1]! << 8);
      observedIds.add(companyId);
      const backing = new Uint8Array(24);
      backing.set(wire.subarray(2), 3);
      backing.set([0x42, 0x31], 19);
      // Model Chrome stripping manufacturer data without explicit permission.
      const manufacturerData = new Map<number, DataView>();
      if (allowedManufacturerIds.has(companyId)) {
        manufacturerData.set(companyId, new DataView(backing.buffer, 3, 18));
      }
      device.dispatchEvent(Object.assign(new Event("advertisementreceived"), { manufacturerData }));
    }

    expect(observedIds.size).toBe(3);
    expect(onReading.mock.calls.map(([reading]) => reading.litres)).toEqual([2.5, 3, 3.5]);
    expect(onReading).toHaveBeenLastCalledWith(expect.objectContaining({
      kind: "live",
      id: 42,
      tempC: 38,
      flowLpm: 8,
    }));
    await adapter.stop();
  });
});
