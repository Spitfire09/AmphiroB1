import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

type WorkerEvent = {
  waitUntil: (promise: Promise<unknown>) => void;
  respondWith: (promise: Promise<unknown>) => void;
  request: { method: string; url: string };
};

function worker() {
  const listeners = new Map<string, (event: WorkerEvent) => void>();
  const addAll = vi.fn().mockResolvedValue(undefined);
  const match = vi.fn().mockResolvedValue(undefined);
  const cache = { addAll, match };
  const caches = {
    open: vi.fn().mockResolvedValue(cache),
    keys: vi.fn().mockResolvedValue(["amphiro-local-shell-v2", "amphiro-local-shell-new", "other-app"]),
    delete: vi.fn().mockResolvedValue(true),
  };
  const skipWaiting = vi.fn().mockResolvedValue(undefined);
  const claim = vi.fn().mockResolvedValue(undefined);
  const fetch = vi.fn().mockResolvedValue("network");
  const self = {
    addEventListener: (name: string, handler: (event: WorkerEvent) => void) => listeners.set(name, handler),
    location: { origin: "https://example.test" },
    skipWaiting,
    clients: { claim },
  };
  const source = readFileSync(new URL("../sw.js", import.meta.url), "utf8")
    .replace("__CACHE_NAME__", JSON.stringify("amphiro-local-shell-new"))
    .replace("__SHELL_FILES__", JSON.stringify(["./", "./index.html", "./assets/app.js"]));
  class ShellRequest {
    constructor(public url: string, public options: { cache: string }) {}
  }
  runInNewContext(source, { self, caches, fetch, URL, Request: ShellRequest });
  return { listeners, addAll, match, caches, skipWaiting, claim, fetch };
}

describe("offline shell updates", () => {
  it("installs the complete shell before activating the new worker", async () => {
    const w = worker();
    let pending: Promise<unknown> | undefined;
    w.listeners.get("install")!({ waitUntil: (promise) => { pending = promise; } } as WorkerEvent);
    await pending;
    expect(w.addAll.mock.calls[0][0]).toEqual([
      expect.objectContaining({ url: "./", options: { cache: "reload" } }),
      expect.objectContaining({ url: "./index.html", options: { cache: "reload" } }),
      expect.objectContaining({ url: "./assets/app.js", options: { cache: "reload" } }),
    ]);
    expect(w.skipWaiting).toHaveBeenCalledOnce();
    expect(w.addAll.mock.invocationCallOrder[0]).toBeLessThan(w.skipWaiting.mock.invocationCallOrder[0]);
  });

  it("does not activate an incomplete shell", async () => {
    const w = worker();
    w.addAll.mockRejectedValue(new Error("offline"));
    let pending: Promise<unknown> | undefined;
    w.listeners.get("install")!({ waitUntil: (promise) => { pending = promise; } } as WorkerEvent);
    await expect(pending).rejects.toThrow("offline");
    expect(w.skipWaiting).not.toHaveBeenCalled();
  });

  it("removes only old app caches and serves the current shell offline", async () => {
    const w = worker();
    let pending: Promise<unknown> | undefined;
    w.listeners.get("activate")!({ waitUntil: (promise) => { pending = promise; } } as WorkerEvent);
    await pending;
    expect(w.caches.delete).toHaveBeenCalledExactlyOnceWith("amphiro-local-shell-v2");
    expect(w.claim).toHaveBeenCalledOnce();

    w.match.mockResolvedValue("cached");
    w.listeners.get("fetch")!({
      request: { method: "GET", url: "https://example.test/index.html" },
      respondWith: (promise) => { pending = promise; },
    } as WorkerEvent);
    await expect(pending).resolves.toBe("cached");
    expect(w.caches.open).toHaveBeenCalledWith("amphiro-local-shell-new");
    expect(w.fetch).not.toHaveBeenCalled();
  });
});
