export interface LogEntry {
  timestamp: string;
  level: "info" | "warning" | "error";
  message: string;
  details: Record<string, number | string | number[]>;
}

export const LOG_LIMIT = 500;

export function errorCategory(error: unknown): string {
  const name = error instanceof Error ? error.name : "";
  return ["AbortError", "NetworkError", "NotFoundError", "NotAllowedError", "SecurityError", "InvalidStateError", "NotSupportedError", "TimeoutError", "RangeError"].includes(name)
    ? name
    : "Error";
}

export class ActivityLog {
  private entries: LogEntry[] = [];
  private pending: Promise<void> = Promise.resolve();

  constructor(
    private readonly persist: (entries: LogEntry[]) => Promise<void>,
    private readonly changed: (entries: readonly LogEntry[]) => void,
    private readonly failed: (error: unknown) => void,
  ) {}

  load(entries: LogEntry[]): void {
    this.entries = entries.slice(-LOG_LIMIT);
    this.changed(this.entries);
  }

  add(level: LogEntry["level"], message: string, details: LogEntry["details"] = {}): void {
    this.entries = [...this.entries, { timestamp: new Date().toISOString(), level, message, details }].slice(-LOG_LIMIT);
    void this.save().catch(this.failed);
  }

  clear(): Promise<void> {
    this.entries = [];
    return this.save();
  }

  export(build: string): string {
    return JSON.stringify({ version: 1, build, exportedAt: new Date().toISOString(), entries: this.entries }, null, 2);
  }

  private save(): Promise<void> {
    const snapshot = this.entries.slice();
    this.changed(snapshot);
    const saved = this.pending.then(() => this.persist(snapshot));
    this.pending = saved.then(() => undefined, () => undefined);
    return saved;
  }
}
