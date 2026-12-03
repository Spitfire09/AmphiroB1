import { afterEach, describe, expect, it, vi } from "vitest";
import { GattAdapter } from "./bluetooth";
import { checksum, encryptPacket, keyFromMac } from "./protocol";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("B1 live advertisement permissions", () => {
  it("receives rotating manufacturer data from the selected device with offset views", async () => {
    let allowedManufacturerIds = new Set<number>();
    const device = new EventTarget();
    const server = {
      connected: false,
      connect: vi.fn(async () => {
        server.connected = true;
        return server;
      }),
      disconnect: vi.fn(() => {
        server.connected = false;
      }),
      getPrimaryService: vi.fn(async () => ({
        getCharacteristic: vi.fn(async () => ({
          readValue: vi.fn(async () => new DataView(Uint8Array.from([0, 17, 34, 51, 68, 85]).buffer)),
        })),
      })),
    };
    const watchAdvertisements = vi.fn(async () => {
      expect(server.connected).toBe(false);
    });
    const requestDevice = vi.fn(async (options: { optionalManufacturerData?: number[] }) => {
      allowedManufacturerIds = new Set(options.optionalManufacturerData);
      return Object.assign(device, {
        id: "synthetic-device",
        gatt: server,
        watchAdvertisements,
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
    expect(server.disconnect).toHaveBeenCalledOnce();
    expect(watchAdvertisements).toHaveBeenCalledOnce();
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

  it("reconnects to a remembered, previously authorized device without opening the chooser", async () => {
    const device = Object.assign(new EventTarget(), {
      id: "remembered-device",
      gatt: {
        connected: false,
        connect: vi.fn(async () => ({
          connected: true,
          disconnect: vi.fn(),
          getPrimaryService: vi.fn(async () => ({
            getCharacteristic: vi.fn(async () => ({
              readValue: vi.fn(async () => new DataView(Uint8Array.from([0, 17, 34, 51, 68, 85]).buffer)),
            })),
          })),
        })),
      },
      watchAdvertisements: vi.fn(async () => undefined),
      unwatchAdvertisements: vi.fn(),
    });
    const requestDevice = vi.fn();
    const getDevices = vi.fn(async () => [device]);
    vi.stubGlobal("window", { isSecureContext: true });
    vi.stubGlobal("navigator", { bluetooth: { requestDevice, getDevices } });

    const adapter = new GattAdapter();
    await adapter.startLive(vi.fn(), "", "", "remembered-device");

    expect(getDevices).toHaveBeenCalledOnce();
    expect(requestDevice).not.toHaveBeenCalled();
    expect(adapter.selectedDeviceId).toBe("remembered-device");
    expect(adapter.requiresManualInput).toBeNull();
    expect(device.watchAdvertisements).toHaveBeenCalledOnce();
    await adapter.stop();
  });

  it("reports when remembered devices are unavailable instead of opening the chooser", async () => {
    const requestDevice = vi.fn();
    vi.stubGlobal("window", { isSecureContext: true });
    vi.stubGlobal("navigator", { bluetooth: { requestDevice } });

    const adapter = new GattAdapter();
    await expect(adapter.startLive(vi.fn(), "", "", "remembered-device")).rejects.toThrow(
      "Chrome kan ikke hente tidligere godkendte Bluetooth-enheder",
    );
    expect(requestDevice).not.toHaveBeenCalled();
  });

  it.each(["complete", "partial", "disconnect", "cancel", "resume-failed"] as const)(
    "handles history and advertisement resumption: %s", async (scenario) => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const mac = "00:11:22:33:44:55";
    const key = keyFromMac(mac);
    const plaintext = new Uint8Array(18);
    plaintext[0] = 0x12;
    plaintext[4] = 42;
    plaintext[8] = 25;
    plaintext[9] = 38;
    plaintext[10] = 10;
    plaintext[11] = 90;
    plaintext[12] = 80;
    plaintext[2] = checksum(plaintext, 3);
    const historyPacket = encryptPacket(key, plaintext);
    const rx = Object.assign(new EventTarget(), {
      value: undefined as DataView | undefined,
      startNotifications: vi.fn(async () => rx),
      stopNotifications: vi.fn(async () => rx),
    });
    const tx = {
      writeValueWithResponse: vi.fn(async () => {
        expect(rx.startNotifications).toHaveBeenCalledOnce();
        rx.value = new DataView(historyPacket.buffer, historyPacket.byteOffset, historyPacket.byteLength);
        rx.dispatchEvent(new Event("characteristicvaluechanged"));
        if (scenario === "partial") {
          rx.dispatchEvent(new Event("characteristicvaluechanged"));
          rx.value = new DataView(new Uint8Array(2).buffer);
          rx.dispatchEvent(new Event("characteristicvaluechanged"));
        }
        if (scenario === "disconnect") {
          server.connected = false;
          device.dispatchEvent(new Event("gattserverdisconnected"));
        }
        if (scenario === "cancel") controller.abort();
      }),
    };
    const macCharacteristic = {
      readValue: vi.fn(async () => new DataView(Uint8Array.from([0, 17, 34, 51, 68, 85]).buffer)),
    };
    const server = {
      connected: false,
      connect: vi.fn(async () => {
        server.connected = true;
        return server;
      }),
      disconnect: vi.fn(() => {
        server.connected = false;
      }),
      getPrimaryService: vi.fn(async (uuid: string) => ({
        getCharacteristic: vi.fn(async (characteristicUuid: string) =>
          uuid === "7f40a5b1-504f-4c41-5261-6d706869726f"
            ? macCharacteristic
            : characteristicUuid === "0d27fb91-f0d4-469d-afd3-605a6ebbdb13"
              ? rx
              : tx,
        ),
      })),
    };
    const device = Object.assign(new EventTarget(), {
      id: "synthetic-device",
      gatt: server,
      watchAdvertisements: vi.fn(async () => undefined),
      unwatchAdvertisements: vi.fn(),
    });
    vi.stubGlobal("window", { isSecureContext: true, setTimeout, clearTimeout });
    vi.stubGlobal("navigator", {
      bluetooth: { requestDevice: vi.fn(async () => device) },
    });

    const adapter = new GattAdapter();
    adapter.onHistoryResult = vi.fn();
    adapter.onLiveResume = vi.fn();
    await adapter.startLive(vi.fn(), "");
    if (scenario === "resume-failed") device.watchAdvertisements.mockRejectedValueOnce(new Error("denied"));
    const task = adapter.readHistory(42, scenario === "partial" || scenario === "disconnect" ? 43 : 42, controller.signal);
    if (scenario === "cancel") {
      await expect(task).rejects.toMatchObject({ name: "AbortError" });
    } else {
      await vi.runAllTimersAsync();
      const readings = await task;
      expect(readings).toHaveLength(1);
      expect(readings[0]).toMatchObject({ kind: "history", id: 42, litres: 2.5 });
      expect(adapter.onHistoryResult).toHaveBeenCalledWith({
        reason: scenario === "partial" ? "timeout" : scenario === "disconnect" ? "disconnect" : "complete",
        invalidPackets: scenario === "partial" ? 1 : 0,
        ignoredPackets: 0,
      });
    }

    expect(server.connect).toHaveBeenCalledTimes(2);
    expect(server.disconnect).toHaveBeenCalledTimes(scenario === "disconnect" ? 1 : 2);
    expect(device.watchAdvertisements).toHaveBeenCalledTimes(2);
    expect(adapter.onLiveResume).toHaveBeenCalledWith(scenario !== "resume-failed");
    expect(server.connected).toBe(false);
    await adapter.stop();
  });
});
