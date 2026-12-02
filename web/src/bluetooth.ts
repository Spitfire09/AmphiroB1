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
  private disconnectedHandler?: EventListener;
  private currentKey: string | null = null;
  onStatus: (message: string) => void = () => undefined;
  onDisconnected: () => void = () => undefined;

  get deviceKey(): string | null {
    return this.currentKey;
  }

  async startLive(onReading: (reading: Reading) => void, manualMac: string, pairingCode = ""): Promise<void> {
    const api = bluetoothApi();
    const device = await api.requestDevice({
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
    try {
      const macService = await this.server.getPrimaryService(MAC_SERVICE);
      const macCharacteristic = await macService.getCharacteristic(MAC_CHARACTERISTIC);
      mac = macFromBytes(await macCharacteristic.readValue());
    } catch (error) {
      macReadError = error;
    }
    if (pairingCode.trim()) {
      this.key = keyFromPairingCode(pairingCode);
      this.onStatus("Den indtastede parringskode bruges kun i hukommelsen og gemmes ikke.");
    } else {
      if (!mac && manualMac.trim()) {
        mac = normalizeMac(manualMac);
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
    this.disconnectedHandler = () => {
      if (this.device && this.advertisementHandler) {
        this.device.removeEventListener("advertisementreceived", this.advertisementHandler);
      }
      this.device = undefined;
      this.server = undefined;
      this.key = undefined;
      this.liveCallback = undefined;
      this.advertisementHandler = undefined;
      this.disconnectedHandler = undefined;
      this.currentKey = null;
      this.onDisconnected();
    };
    device.addEventListener("gattserverdisconnected", this.disconnectedHandler);

    if (!device.watchAdvertisements) {
      throw new Error("Chrome mangler watchAdvertisements(); GATT er forbundet, men liveannoncering er ikke tilgængelig.");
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
    this.onStatus("GATT forbundet; venter på annoncer. Chrome kan begrænse adgang til producentdata.");
  }

  async readHistory(startId: number, endId: number): Promise<Reading[]> {
    if (!this.server?.connected || !this.device || !this.key) {
      throw new Error("Forbind Amphiro via Bluetooth, før du henter historik.");
    }
    const nonce = crypto.getRandomValues(new Uint8Array(1))[0]!;
    const command = createHistoryRequest(this.key, startId, endId, nonce);
    const service = await this.server.getPrimaryService(SERIAL_SERVICE);
    const rx = await service.getCharacteristic(RX_CHARACTERISTIC);
    const tx = await service.getCharacteristic(TX_CHARACTERISTIC);
    if (!tx.writeValueWithResponse) {
      throw new Error("Browseren understøtter ikke bekræftet GATT-skrivning; historikkommandoen blev ikke sendt.");
    }

    const expected = new Set(Array.from({ length: endId - startId + 1 }, (_, index) => startId + index));
    const received = new Map<number, Reading>();
    let finish!: () => void;
    const completed = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const handler: EventListener = (event) => {
      const value = (event.target as GattCharacteristic).value;
      if (!value || !this.key) return;
      const reading = decodePacket(
        this.key,
        new Uint8Array(value.buffer, value.byteOffset, value.byteLength),
      );
      if (reading?.kind === "history" && expected.has(reading.id)) {
        received.set(reading.id, reading);
        if (received.size === expected.size) finish();
      }
    };

    await rx.startNotifications();
    rx.addEventListener("characteristicvaluechanged", handler);
    let writeTimeout: number | undefined;
    let responseTimeout: number | undefined;
    try {
      await Promise.race([
        tx.writeValueWithResponse(command),
        new Promise<never>((_, reject) => {
          writeTimeout = window.setTimeout(
            () => reject(new Error("GATT-skrivning fik ikke svar inden for 12 sekunder.")),
            HISTORY_TIMEOUT_MS,
          );
        }),
      ]);
      window.clearTimeout(writeTimeout);
      responseTimeout = window.setTimeout(finish, HISTORY_TIMEOUT_MS);
      await completed;
      return Array.from(received.values()).sort((a, b) => a.id - b.id);
    } finally {
      if (writeTimeout !== undefined) window.clearTimeout(writeTimeout);
      if (responseTimeout !== undefined) window.clearTimeout(responseTimeout);
      rx.removeEventListener("characteristicvaluechanged", handler);
      await rx.stopNotifications();
    }
  }

  async stop(): Promise<void> {
    if (this.device && this.advertisementHandler) {
      this.device.removeEventListener("advertisementreceived", this.advertisementHandler);
      this.device.unwatchAdvertisements?.();
    }
    if (this.device && this.disconnectedHandler) {
      this.device.removeEventListener("gattserverdisconnected", this.disconnectedHandler);
    }
    if (this.server?.connected) this.server.disconnect();
    this.device = undefined;
    this.server = undefined;
    this.key = undefined;
    this.liveCallback = undefined;
    this.advertisementHandler = undefined;
    this.disconnectedHandler = undefined;
    this.currentKey = null;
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
