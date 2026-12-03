import { mergeShower, type Backup, type Prices, type Shower } from "./domain";
import type { LogEntry } from "./activity-log";

const DATABASE_NAME = "amphiro-local";
const DATABASE_VERSION = 1;
const SHOWERS_STORE = "showers";
const SETTINGS_STORE = "settings";

export interface BluetoothPreferences {
  autoConnect: boolean;
  deviceId: string | null;
  requiresInput: "pairing-code" | "manual-mac" | null;
}

const DEFAULT_BLUETOOTH_PREFERENCES: BluetoothPreferences = {
  autoConnect: false,
  deviceId: null,
  requiresInput: null,
};

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB-forespørgsel fejlede."));
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error("IndexedDB-transaktion blev afbrudt."));
    transaction.onerror = () => reject(transaction.error ?? new Error("IndexedDB-transaktion fejlede."));
  });
}

export class LocalStore {
  private database?: Promise<IDBDatabase>;

  private open(): Promise<IDBDatabase> {
    if (this.database) return this.database;
    this.database = new Promise((resolve, reject) => {
      const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains(SHOWERS_STORE)) {
          database.createObjectStore(SHOWERS_STORE, { keyPath: "key" });
        }
        if (!database.objectStoreNames.contains(SETTINGS_STORE)) {
          database.createObjectStore(SETTINGS_STORE);
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error("Kunne ikke åbne den lokale database."));
      request.onblocked = () => reject(new Error("Luk andre Amphiro Local-faner, og prøv igen."));
    });
    return this.database;
  }

  async allShowers(): Promise<Shower[]> {
    const database = await this.open();
    const transaction = database.transaction(SHOWERS_STORE, "readonly");
    const done = transactionDone(transaction);
    const result = await requestResult(transaction.objectStore(SHOWERS_STORE).getAll()) as Shower[];
    await done;
    return result.sort((a, b) => {
      if (a.observedAt === null) return b.observedAt === null ? b.importedAt - a.importedAt : 1;
      if (b.observedAt === null) return -1;
      return b.observedAt - a.observedAt;
    });
  }

  async saveShower(incoming: Shower): Promise<Shower> {
    const database = await this.open();
    const transaction = database.transaction(SHOWERS_STORE, "readwrite");
    const done = transactionDone(transaction);
    const store = transaction.objectStore(SHOWERS_STORE);
    let merged!: Shower;
    const request = store.get(incoming.key);
    request.onsuccess = () => {
      merged = mergeShower(request.result as Shower | undefined, incoming);
      store.put(merged);
    };
    await done;
    return merged;
  }

  async getPrices(): Promise<Prices> {
    const database = await this.open();
    const transaction = database.transaction(SETTINGS_STORE, "readonly");
    const done = transactionDone(transaction);
    const value = await requestResult(transaction.objectStore(SETTINGS_STORE).get("prices")) as Prices | undefined;
    await done;
    return value ?? { waterPerM3: null, energyPerKwh: null };
  }

  async savePrices(prices: Prices): Promise<void> {
    const database = await this.open();
    const transaction = database.transaction(SETTINGS_STORE, "readwrite");
    const done = transactionDone(transaction);
    transaction.objectStore(SETTINGS_STORE).put(prices, "prices");
    await done;
  }

  async getBluetoothPreferences(): Promise<BluetoothPreferences> {
    const database = await this.open();
    const transaction = database.transaction(SETTINGS_STORE, "readonly");
    const done = transactionDone(transaction);
    const value = await requestResult(transaction.objectStore(SETTINGS_STORE).get("bluetooth")) as
      | Partial<BluetoothPreferences>
      | undefined;
    await done;
    if (!value) return { ...DEFAULT_BLUETOOTH_PREFERENCES };
    return {
      autoConnect: value.autoConnect === true,
      deviceId: typeof value.deviceId === "string" ? value.deviceId : null,
      requiresInput:
        value.requiresInput === "pairing-code" || value.requiresInput === "manual-mac"
          ? value.requiresInput
          : null,
    };
  }

  async saveBluetoothPreferences(preferences: BluetoothPreferences): Promise<void> {
    const database = await this.open();
    const transaction = database.transaction(SETTINGS_STORE, "readwrite");
    const done = transactionDone(transaction);
    transaction.objectStore(SETTINGS_STORE).put(preferences, "bluetooth");
    await done;
  }

  private async getSetting<T>(key: string): Promise<T | undefined> {
    const database = await this.open();
    const transaction = database.transaction(SETTINGS_STORE, "readonly");
    const done = transactionDone(transaction);
    const value = await requestResult(transaction.objectStore(SETTINGS_STORE).get(key)) as T | undefined;
    await done;
    return value;
  }

  private async saveSetting<T>(key: string, value: T): Promise<void> {
    const database = await this.open();
    const transaction = database.transaction(SETTINGS_STORE, "readwrite");
    const done = transactionDone(transaction);
    transaction.objectStore(SETTINGS_STORE).put(value, key);
    await done;
  }

  async getActivityLog(): Promise<LogEntry[]> {
    return await this.getSetting<LogEntry[]>("activity-log") ?? [];
  }

  saveActivityLog(entries: LogEntry[]): Promise<void> {
    return this.saveSetting("activity-log", entries);
  }

  async getAutomaticHistory(): Promise<boolean> {
    return await this.getSetting<boolean>("automatic-history") ?? true;
  }

  saveAutomaticHistory(enabled: boolean): Promise<void> {
    return this.saveSetting("automatic-history", enabled);
  }

  async getHistoryStarts(): Promise<Record<string, number>> {
    return await this.getSetting<Record<string, number>>("history-starts") ?? {};
  }

  saveHistoryStarts(starts: Record<string, number>): Promise<void> {
    return this.saveSetting("history-starts", starts);
  }

  async exportBackup(prices: Prices): Promise<Backup> {
    return {
      version: 1,
      exportedAt: new Date().toISOString(),
      prices,
      showers: await this.allShowers(),
    };
  }

  async importBackup(backup: Backup): Promise<void> {
    for (const shower of backup.showers) {
      await this.saveShower(shower);
    }
    await this.savePrices(backup.prices);
  }
}
