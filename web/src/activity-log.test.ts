import { describe, expect, it, vi } from "vitest";
import { ActivityLog, errorCategory, LOG_LIMIT, type LogEntry } from "./activity-log";

describe("local diagnostic log", () => {
  it("bounds and exports structured events, restores them, and persists clearing", async () => {
    const persist = vi.fn(async (_entries: LogEntry[]) => undefined);
    const changed = vi.fn();
    const log = new ActivityLog(persist, changed, vi.fn());
    log.load(Array.from({ length: LOG_LIMIT }, (_, id) => ({
      timestamp: new Date(0).toISOString(), level: "info", message: "Portion", details: { id },
    })));
    log.add("warning", "Delvist svar.", { receivedIds: [100, 102], missingIds: [101] });
    const exported = JSON.parse(log.export("synthetic-build"));
    expect(exported.build).toBe("synthetic-build");
    expect(exported.entries).toHaveLength(LOG_LIMIT);
    expect(exported.entries[0].details.id).toBe(1);
    expect(exported.entries.at(-1)).toMatchObject({ level: "warning", details: { missingIds: [101] } });
    await log.clear();
    expect(persist.mock.calls.at(-1)).toEqual([[]]);
    expect(changed).toHaveBeenLastCalledWith([]);
    expect(JSON.parse(log.export("test")).entries).toEqual([]);
  });

  it("reports failed writes and allows later persistence", async () => {
    const persist = vi.fn().mockRejectedValueOnce(new Error("disk full")).mockResolvedValue(undefined);
    const failed = vi.fn();
    const log = new ActivityLog(persist, vi.fn(), failed);
    log.add("info", "Starter.");
    await vi.waitFor(() => expect(failed).toHaveBeenCalledOnce());
    await log.clear();
    expect(persist).toHaveBeenLastCalledWith([]);
  });

  it("exports only allowlisted error categories, never arbitrary browser error text or names", () => {
    const error = new Error("private device identifier and pairing code");
    error.name = "private identifier";
    expect(errorCategory(error)).toBe("Error");
    expect(errorCategory(new DOMException("private identifier", "NetworkError"))).toBe("NetworkError");
    expect(errorCategory("private identifier")).toBe("Error");
  });
});
