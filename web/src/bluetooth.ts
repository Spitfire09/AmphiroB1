import {
  createHistoryRequest,
  decodePacket,
  keyFromMac,
  keyFromPairingCode,
  restoreManufacturerBytes,
  type Reading,
} from "./protocol";
import type { AmphiroAdapter } from "./transport";

const SERIAL_SERVICE = "0d27fa90-f0d4-469d-afd3-605a6ebbdb13";
const TX_CHARACTERISTIC = "0d27fb90-f0d4-469d-afd3-605a6ebbdb13";
const RX_CHARACTERISTIC = "0d27fb91-f0d4-469d-afd3-605a6ebbdb13";
const MAC_SERVICE = "7f40a5b1-504f-4c41-5261-6d706869726f";
const MAC_CHARACTERISTIC = "7f40a501-504f-4c41-5261-6d706869726f";
const HISTORY_TIMEOUT_MS = 12_000;

interface AdvertisementEvent extends Event {
  manufacturerData: Map<number, DataView>;
}

interface GattCharacteristic extends EventTarget {
  value?: DataView;
  readValue(): Promise<DataView>;
  startNotifications(): Promise<GattCharacteristic>;
  stopNotifications(): Promise<GattCharacteristic>;
  writeValueWithResponse?(value: Uint8Array): Promise<void>;
}

interface GattService {
  getCharacteristic(uuid: string): Promise<GattCharacteristic>;
}

interface GattServer {
  connected: boolean;
  connect(): Promise<GattServer>;
  disconnect(): void;
  getPrimaryService(uuid: string): Promise<GattService>;
}

interface BluetoothDevice extends EventTarget {
  id: string;
  name?: string;
  gatt?: GattServer;
  watchAdvertisements?: () => Promise<void>;
  unwatchAdvertisements?: () => void;
}

interface BluetoothApi {
  getDevices?: () => Promise<BluetoothDevice[]>;
  requestDevice(options: {
    filters: Array<{ namePrefix: string }>;
    optionalServices: string[];
    optionalManufacturerData: number[];
  }): Promise<BluetoothDevice>;
}

function normalizeMac(value: string): string {
  if (!/^(?:[\da-f]{2}:){5}[\da-f]{2}$/i.test(value.trim())) {
    throw new Error("Indtast en MAC-adresse i formatet 00:11:22:33:44:55.");
  }
  return value.trim().toUpperCase();
}

function macFromBytes(bytes: DataView): string {
  if (bytes.byteLength !== 6) throw new Error("Enhedens MAC-karakteristik returnerede ikke seks byte.");
  return Array.from(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), (byte) =>
    byte.toString(16).padStart(2, "0").toUpperCase(),
  ).join(":");
}

function bluetoothApi(): BluetoothApi {
  if (!window.isSecureContext) {
    throw new Error("Bluetooth kræver HTTPS eller localhost i en sikker browserkontekst.");
  }
  const api = (navigator as Navigator & { bluetooth?: BluetoothApi }).bluetooth;
  if (!api?.requestDevice) throw new Error("Web Bluetooth understøttes ikke i denne browser.");
  return api;
}

export class GattAdapter implements AmphiroAdapter {
  private device?: BluetoothDevice;
  private server?: GattServer;
  private key?: Uint8Array;
  private liveCallback?: (reading: Reading) => void;
  private advertisementHandler?: EventListener;
  private currentKey: string | null = null;
  private requiredInput: "pairing-code" | "manual-mac" | null = null;
  onStatus: (message: string) => void = () => undefined;
  onLiveResume: (success: boolean) => void = () => undefined;
  onHistoryResult: (result: {
    reason: "complete" | "timeout" | "disconnect" | "cancelled";
    invalidPackets: number;
    ignoredPackets: number;
  }) => void = () => undefined;

  get deviceKey(): string | null {
    return this.currentKey;
  }

  get selectedDeviceId(): string | null {
    return this.device?.id ?? null;
  }

  get requiresManualInput(): "pairing-code" | "manual-mac" | null {
    return this.requiredInput;
  }

  async startLive(
    onReading: (reading: Reading) => void,
    manualMac: string,
    pairingCode = "",
    rememberedDeviceId?: string,
  ): Promise<void> {
    const api = bluetoothApi();
    const device = rememberedDeviceId
      ? await this.getRememberedDevice(api, rememberedDeviceId)
      : await api.requestDevice({
        filters: [{ namePrefix: "amphiro_b1" }],
        optionalServices: [SERIAL_SERVICE, MAC_SERVICE],
        // B1 uses the first two ciphertext bytes as a rotating manufacturer ID.
        // These permissions apply only to the selected device, not a wider scan.
        optionalManufacturerData: Array.from({ length: 0x10000 }, (_, id) => id),
      });
    if (!device.gatt) throw new Error("Den valgte enhed tilbyder ikke en GATT-forbindelse.");
    this.device = device;
    this.server = await device.gatt.connect();

    let mac: string | null = null;
    let macReadError: unknown;
    this.requiredInput = null;
    try {
      const macService = await this.server.getPrimaryService(MAC_SERVICE);
      const macCharacteristic = await macService.getCharacteristic(MAC_CHARACTERISTIC);
      mac = macFromBytes(await macCharacteristic.readValue());
    } catch (error) {
      macReadError = error;
    }
    if (pairingCode.trim()) {
      this.key = keyFromPairingCode(pairingCode);
      this.requiredInput = "pairing-code";
      this.onStatus("Den indtastede parringskode bruges kun i hukommelsen og gemmes ikke.");
    } else {
      if (!mac && manualMac.trim()) {
        mac = normalizeMac(manualMac);
        this.requiredInput = "manual-mac";
        this.onStatus("GATT-MAC kunne ikke læses; den indtastede MAC bruges lokalt.");
      }
      if (!mac) {
        const reason = macReadError instanceof Error ? macReadError.message : "MAC-karakteristikken kunne ikke læses";
        throw new Error(`Kunne ikke læse MAC via GATT (${reason}). Indtast MAC-adresse eller parringskode, og prøv igen.`);
      }
      this.key = keyFromMac(mac);
      if (macReadError === undefined) this.onStatus("Enhedens MAC-adresse blev læst via GATT.");
    }
    this.currentKey = mac ?? `bluetooth:${device.id}`;
    if (this.server.connected) this.server.disconnect();
    this.server = undefined;

    if (!device.watchAdvertisements) {
      throw new Error("Chrome mangler watchAdvertisements(); liveannoncering er ikke tilgængelig.");
    }
    this.liveCallback = onReading;
    this.advertisementHandler = (event: Event) => this.handleAdvertisement(event as AdvertisementEvent);
    device.addEventListener("advertisementreceived", this.advertisementHandler);
    try {
      await device.watchAdvertisements();
    } catch (error) {
      device.removeEventListener("advertisementreceived", this.advertisementHandler);
      this.advertisementHandler = undefined;
      this.liveCallback = undefined;
      const reason = error instanceof Error ? error.message : "ukendt browserfejl";
      throw new Error(`Chrome tillod ikke læsning af annoncer (${reason}). Historik kan stadig afprøves via GATT.`);
    }
    this.onStatus("GATT afbrudt; lytter efter liveannoncer. Chrome kan begrænse adgang til producentdata.");
  }

  private async getRememberedDevice(api: BluetoothApi, deviceId: string): Promise<BluetoothDevice> {
    if (!api.getDevices) {
      throw new Error("Chrome kan ikke hente tidligere godkendte Bluetooth-enheder; forbind manuelt igen.");
    }
    const device = (await api.getDevices()).find((candidate) => candidate.id === deviceId);
    if (!device) {
      throw new Error("Den tidligere valgte Amphiro er ikke længere tilgængelig; forbind den manuelt igen.");
    }
    return device;
  }

  async readHistory(startId: number, endId: number, signal?: AbortSignal): Promise<Reading[]> {
    signal?.throwIfAborted();
    if (!this.device?.gatt || !this.key) {
      throw new Error("Forbind Amphiro via Bluetooth, før du henter historik.");
    }
    const device = this.device;
    const gatt = device.gatt;
    if (!gatt) throw new Error("Den valgte enhed tilbyder ikke en GATT-forbindelse.");
    const key = this.key;
    const nonce = crypto.getRandomValues(new Uint8Array(1))[0]!;
    const command = createHistoryRequest(key, startId, endId, nonce);
    if (device.watchAdvertisements && this.advertisementHandler) {
      device.removeEventListener("advertisementreceived", this.advertisementHandler);
      device.unwatchAdvertisements?.();
      this.advertisementHandler = undefined;
    }
    let server: GattServer | undefined;
    let rx: GattCharacteristic | undefined;
    let handler: EventListener | undefined;
    let disconnectHandler: EventListener | undefined;
    let writeTimeout: number | undefined;
    let responseTimeout: number | undefined;
    const expected = new Set(Array.from({ length: endId - startId + 1 }, (_, index) => startId + index));
    const received = new Map<number, Reading>();
    let reason: "complete" | "timeout" | "disconnect" | "cancelled" = "timeout";
    let invalidPackets = 0;
    let ignoredPackets = 0;
    let finish!: () => void;
    const completed = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const abort = (): void => {
      reason = "cancelled";
      finish();
      if (server?.connected) server.disconnect();
    };
    signal?.addEventListener("abort", abort, { once: true });
    try {
      server = await gatt.connect();
      this.server = server;
      signal?.throwIfAborted();
      const service = await server.getPrimaryService(SERIAL_SERVICE);
      rx = await service.getCharacteristic(RX_CHARACTERISTIC);
      const tx = await service.getCharacteristic(TX_CHARACTERISTIC);
      signal?.throwIfAborted();
      if (!tx.writeValueWithResponse) {
        throw new Error("Browseren understøtter ikke bekræftet GATT-skrivning; historikkommandoen blev ikke sendt.");
      }

      handler = (event) => {
        const value = (event.target as GattCharacteristic).value;
        if (!value) return;
        const reading = decodePacket(
          key,
          new Uint8Array(value.buffer, value.byteOffset, value.byteLength),
        );
        if (!reading) {
          invalidPackets++;
        } else if (reading.kind === "history" && expected.has(reading.id)) {
          received.set(reading.id, reading);
          if (received.size === expected.size) {
            reason = "complete";
            finish();
          }
        } else {
          ignoredPackets++;
        }
      };
      disconnectHandler = () => {
        if (reason !== "cancelled") reason = "disconnect";
        finish();
      };
      rx.addEventListener("characteristicvaluechanged", handler);
      device.addEventListener("gattserverdisconnected", disconnectHandler);
      await rx.startNotifications();
      signal?.throwIfAborted();
      await Promise.race([
        tx.writeValueWithResponse(command),
        completed,
        new Promise<never>((_, reject) => {
          writeTimeout = window.setTimeout(
            () => reject(new DOMException("GATT-skrivning fik ikke svar inden for 12 sekunder.", "TimeoutError")),
            HISTORY_TIMEOUT_MS,
          );
        }),
      ]);
      signal?.throwIfAborted();
      window.clearTimeout(writeTimeout);
      responseTimeout = window.setTimeout(finish, HISTORY_TIMEOUT_MS);
      await completed;
      signal?.throwIfAborted();
      this.onHistoryResult({ reason, invalidPackets, ignoredPackets });
      return Array.from(received.values()).sort((a, b) => a.id - b.id);
    } finally {
      signal?.removeEventListener("abort", abort);
      if (writeTimeout !== undefined) window.clearTimeout(writeTimeout);
      if (responseTimeout !== undefined) window.clearTimeout(responseTimeout);
      if (disconnectHandler) device.removeEventListener("gattserverdisconnected", disconnectHandler);
      if (rx && handler) rx.removeEventListener("characteristicvaluechanged", handler);
      try {
        if (server?.connected && rx) await rx.stopNotifications();
      } finally {
        if (server?.connected) server.disconnect();
        if (this.server === server) this.server = undefined;
        if (this.device === device && this.key && device.watchAdvertisements) {
          this.advertisementHandler = (event: Event) => this.handleAdvertisement(event as AdvertisementEvent);
          device.addEventListener("advertisementreceived", this.advertisementHandler);
          try {
            await device.watchAdvertisements();
            this.onLiveResume(true);
          } catch (error) {
            device.removeEventListener("advertisementreceived", this.advertisementHandler);
            this.advertisementHandler = undefined;
            const reason = error instanceof Error ? error.message : "ukendt browserfejl";
            this.onLiveResume(false);
            this.onStatus(`Efter historikforsøget kunne liveannoncer ikke genstartes (${reason}).`);
          }
        }
      }
    }
  }

  async stop(): Promise<void> {
    if (this.device && this.advertisementHandler) {
      this.device.removeEventListener("advertisementreceived", this.advertisementHandler);
      this.device.unwatchAdvertisements?.();
    }
    if (this.server?.connected) this.server.disconnect();
    this.device = undefined;
    this.server = undefined;
    this.key = undefined;
    this.liveCallback = undefined;
    this.advertisementHandler = undefined;
    this.currentKey = null;
    this.requiredInput = null;
  }

  private handleAdvertisement(event: AdvertisementEvent): void {
    if (!this.key || !this.liveCallback) return;
    for (const [companyId, data] of event.manufacturerData) {
      const wire = restoreManufacturerBytes(companyId, data);
      const reading = decodePacket(this.key, wire);
      if (reading?.kind === "live") this.liveCallback(reading);
    }
  }
}
