import { GattAdapter } from "./bluetooth";
import { ActivityLog, errorCategory, type LogEntry } from "./activity-log";
import { renderComparison, type ComparisonMetric } from "./comparison";
import { calculateCost, isBackup, type Prices, type Shower } from "./domain";
import { MockBleAdapter } from "./mock";
import { automaticHistoryStart, syncHistory } from "./history-sync";
import type { Reading } from "./protocol";
import { LocalStore, type BluetoothPreferences } from "./storage";
import type { AmphiroAdapter } from "./transport";
import "./style.css";

const store = new LocalStore();
const bluetooth = new GattAdapter();
const demo = new MockBleAdapter();
const $ = <T extends HTMLElement>(id: string): T => {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Mangler sideelement: ${id}`);
  return element as T;
};

const demoButton = $<HTMLButtonElement>("demo-button");
const bleButton = $<HTMLButtonElement>("ble-button");
const stopButton = $<HTMLButtonElement>("stop-button");
const diagnostic = $<HTMLParagraphElement>("diagnostic");
const historyStatus = $<HTMLParagraphElement>("history-status");
const historyRows = $<HTMLTableSectionElement>("history-rows");
const comparisonPanel = $("comparison-panel");
const chartFullscreenButton = $<HTMLButtonElement>("chart-fullscreen");
const chartStatus = $<HTMLParagraphElement>("chart-status");
const autoConnectInput = $<HTMLInputElement>("auto-connect");
const homeTab = $<HTMLButtonElement>("home-tab");
const setupTab = $<HTMLButtonElement>("setup-tab");
const homePage = $("home-page");
const setupPage = $("setup-page");
const logTab = $<HTMLButtonElement>("log-tab");
const logPage = $("log-page");
const automaticHistoryInput = $<HTMLInputElement>("automatic-history");
const activityLog = new ActivityLog(
  (entries) => store.saveActivityLog(entries),
  renderLog,
  () => showLogError("Aktivitetsloggen kunne ikke gemmes lokalt. Eksportér den før siden lukkes."),
);
let prices: Prices = { waterPerM3: null, energyPerKwh: null };
let showers: Shower[] = [];
let activeAdapter: AmphiroAdapter | null = null;
let activeOrigin: Shower["origin"] = "demo";
let latestReading: Reading | null = null;
let comparisonMetric: ComparisonMetric = "litres";
let automaticHistory = true;
let historyAbort: AbortController | null = null;
let historyTask: Promise<void> | null = null;
let lastAutoId: number | null = null;
let lastLoggedLiveId: number | null = null;
let autoPaused = false;
let connectionSession = 0;
let historyStarts: Record<string, number> = {};
let bluetoothPreferences: BluetoothPreferences = {
  autoConnect: false,
  deviceId: null,
  requiresInput: null,
};

for (const metric of ["litres", "energy", "cost"] as const) {
  $(`chart-${metric}`).addEventListener("click", () => {
    comparisonMetric = metric;
    renderChart();
  });
}

chartFullscreenButton.addEventListener("click", async () => {
  chartStatus.textContent = "";
  try {
    if (document.fullscreenElement === comparisonPanel) {
      await document.exitFullscreen();
    } else if (typeof comparisonPanel.requestFullscreen === "function") {
      await comparisonPanel.requestFullscreen();
    } else {
      throw new Error("Fuld skærm understøttes ikke i denne browser.");
    }
  } catch (error) {
    chartStatus.textContent = error instanceof Error
      ? `Kunne ikke åbne fuld skærm: ${error.message}`
      : "Kunne ikke åbne fuld skærm.";
  }
});

document.addEventListener("fullscreenchange", () => {
  const isFullscreen = document.fullscreenElement === comparisonPanel;
  chartFullscreenButton.textContent = isFullscreen ? "Luk fuld skærm" : "Fuld skærm";
  chartStatus.textContent = "";
});

const pages = [
  { name: "home", tab: homeTab, panel: homePage },
  { name: "setup", tab: setupTab, panel: setupPage },
  { name: "log", tab: logTab, panel: logPage },
] as const;

function showPage(page: "home" | "setup" | "log"): void {
  for (const { name, tab, panel } of pages) {
    const selected = name === page;
    panel.hidden = !selected;
    tab.setAttribute("aria-selected", String(selected));
    tab.tabIndex = selected ? 0 : -1;
    tab.classList.toggle("is-active", selected);
  }
}

for (const [index, { name, tab }] of pages.entries()) {
  tab.addEventListener("click", () => showPage(name));
  tab.addEventListener("keydown", (event: KeyboardEvent) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === "Home" ? 0 : event.key === "End" ? pages.length - 1
      : (index + (event.key === "ArrowRight" ? 1 : -1) + pages.length) % pages.length;
    const target = pages[next]!;
    showPage(target.name);
    target.tab.focus();
  });
}

function showDiagnostic(message: string, isError = false): void {
  diagnostic.textContent = message;
  diagnostic.classList.toggle("diagnostic-error", isError);
}

function showLogError(message: string): void {
  showDiagnostic(message, true);
  $("log-storage-status").textContent = message;
}

function renderLog(entries: readonly LogEntry[]): void {
  $("log-count").textContent = `${entries.length} af højst 500 hændelser`;
  const rows = document.createDocumentFragment();
  for (const entry of [...entries].reverse()) {
    const row = document.createElement("tr");
    for (const value of [
      new Intl.DateTimeFormat("da-DK", { dateStyle: "short", timeStyle: "medium" }).format(new Date(entry.timestamp)),
      { info: "Info", warning: "Advarsel", error: "Fejl" }[entry.level],
      entry.message,
      formatLogDetails(entry.details),
    ]) {
      const cell = document.createElement("td");
      cell.textContent = value;
      row.append(cell);
    }
    if (entry.level !== "info") row.className = entry.level === "error" ? "diagnostic-error" : "log-warning";
    rows.append(row);
  }
  $("log-rows").replaceChildren(rows);
}

function formatLogDetails(details: LogEntry["details"]): string {
  const labels: Record<string, string> = {
    startId: "Fra ID", endId: "Til ID", liveId: "Live-ID", attempt: "Forsøg",
    receivedIds: "Modtagne ID'er", missingIds: "Manglende ID'er", saved: "Gemt",
    missing: "Mangler", remaining: "Resterende", elapsedMs: "Tid (ms)", pauseMs: "Pause (ms)",
    stoppedEarly: "Tidligt stop", error: "Fejltype", reason: "Årsag",
    invalidPackets: "Ugyldige pakker", ignoredPackets: "Andre pakker", build: "Build",
    secureContext: "Sikker kontekst", bluetooth: "Bluetooth-API",
  };
  const reasons: Record<string, string> = {
    complete: "Alle svar modtaget", timeout: "Timeout", disconnect: "Forbindelse mistet", cancelled: "Stoppet",
  };
  return Object.entries(details).map(([key, value]) => {
    const text = Array.isArray(value) ? value.join(", ") || "—"
      : key === "reason" && typeof value === "string" ? reasons[value] ?? value : value;
    return `${labels[key] ?? key}: ${text}`;
  }).join(" · ");
}

function historyMessage(message: string, error = false): void {
  historyStatus.textContent = message;
  historyStatus.classList.toggle("diagnostic-error", error);
  $("sync-status").textContent = message;
}

function updateHistoryButtons(): void {
  const busy = historyAbort !== null;
  $<HTMLButtonElement>("history-button").disabled = busy;
  $<HTMLButtonElement>("sync-button").disabled = busy;
  $<HTMLButtonElement>("sync-stop-button").disabled = !busy;
  demoButton.disabled = busy || activeAdapter === demo;
  bleButton.disabled = busy || activeAdapter === bluetooth;
}

function startHistory(startId: number, endId: number, automatic: boolean): void {
  const adapter = activeAdapter;
  if (!adapter || historyAbort) return;
  const origin = activeOrigin;
  const controller = new AbortController();
  historyAbort = controller;
  const knownIds = new Set(automatic ? showers.filter((row) =>
    row.deviceKey === adapter.deviceKey && row.origin === origin && row.kind === "history",
  ).map((row) => row.id) : []);
  updateHistoryButtons();
  historyTask = (async () => {
    try {
      if (automatic && adapter.deviceKey) {
        historyStarts[adapter.deviceKey] = startId;
        await store.saveHistoryStarts(historyStarts);
      }
      const result = await syncHistory({
        startId, endId, knownIds, signal: controller.signal,
        read: (start, end, signal) => adapter.readHistory(start, end, signal),
        save: async (readings) => {
          for (const reading of readings) {
            const stored = await store.saveShower(recordFromReading(reading, adapter, origin));
            showers = [stored, ...showers.filter((row) => row.key !== stored.key)];
          }
          render();
        },
        log: (level, message, details) => {
          activityLog.add(level, message, details);
          historyMessage(`${message}${details ? ` ${formatLogDetails(details)}` : ""}`, level === "error");
        },
      });
      historyMessage(`${result.saved} bade gemt. ${result.missing} ID'er mangler stadig.${result.stoppedEarly ? " Stoppet efter tre tomme portioner; enheden kan mangle ældre historik eller være slukket." : ""}`, result.missing > 0);
    } catch (error) {
      if (controller.signal.aborted) {
        activityLog.add("info", "Historikhentning stoppet af brugeren. Allerede gemte bade bevares.");
        historyMessage("Historikhentning stoppet. Allerede gemte bade bevares.");
      } else {
        activityLog.add("error", "Historikhentning fejlede. Se browserens fejltekst under Opsætning.", { error: errorCategory(error) });
        historyMessage(error instanceof Error ? error.message : "Historikhentning fejlede.", true);
      }
    } finally {
      historyAbort = null;
      historyTask = null;
      updateHistoryButtons();
      maybeAutomaticHistory();
    }
  })();
}

function maybeAutomaticHistory(): void {
  if (!automaticHistory || autoPaused || historyAbort || activeAdapter !== bluetooth || !latestReading) return;
  const liveId = latestReading.id;
  if (lastAutoId !== null && liveId <= lastAutoId) return;
  lastAutoId = liveId;
  if (liveId <= 1) return;
  const ids = showers.filter((row) => row.deviceKey === bluetooth.deviceKey && row.origin === "live").map((row) => row.id);
  startHistory(automaticStart(liveId, ids), liveId - 1, true);
}

function automaticStart(liveId: number, ids: number[]): number {
  const savedStart = bluetooth.deviceKey ? historyStarts[bluetooth.deviceKey] : undefined;
  return automaticHistoryStart(liveId, ids, savedStart);
}

automaticHistoryInput.addEventListener("change", async () => {
  const enabled = automaticHistoryInput.checked;
  automaticHistoryInput.disabled = true;
  try {
    await store.saveAutomaticHistory(enabled);
    automaticHistory = enabled;
    activityLog.add("info", automaticHistory ? "Automatisk historik slået til." : "Automatisk historik slået fra.");
    if (automaticHistory) {
      autoPaused = false;
      lastAutoId = null;
      maybeAutomaticHistory();
    } else {
      historyAbort?.abort();
    }
  } catch {
    automaticHistoryInput.checked = automaticHistory;
    showDiagnostic("Indstillingen for automatisk historik kunne ikke gemmes.", true);
  } finally {
    automaticHistoryInput.disabled = false;
  }
});

$("sync-button").addEventListener("click", () => {
  if (activeAdapter !== bluetooth || !latestReading) {
    historyMessage("Forbind Amphiro og afvent et live-ID før automatisk efterhentning.", true);
    return;
  }
  autoPaused = false;
  lastAutoId = latestReading.id;
  if (latestReading.id > 1) {
    const ids = showers.filter((row) => row.deviceKey === bluetooth.deviceKey && row.origin === "live").map((row) => row.id);
    startHistory(automaticStart(latestReading.id, ids), latestReading.id - 1, true);
  }
});

$("sync-stop-button").addEventListener("click", () => {
  autoPaused = true;
  historyAbort?.abort();
});

$("log-export-button").addEventListener("click", () => {
  download("amphiro-log.json", activityLog.export($("app-version").textContent ?? ""), "application/json");
});

$("log-clear-button").addEventListener("click", async () => {
  try {
    await activityLog.clear();
  } catch {
    showLogError("Loggen kunne ikke tømmes i den lokale database.");
  }
});

document.addEventListener("visibilitychange", () => {
  activityLog.add("info", document.hidden ? "Appen er nu skjult; browseren kan begrænse Bluetooth." : "Appen er synlig igen.");
});

function formatNumber(value: number, digits = 1): string {
  return new Intl.NumberFormat("da-DK", { maximumFractionDigits: digits }).format(value);
}

function formatMoney(value: number): string {
  return new Intl.NumberFormat("da-DK", { style: "currency", currency: "DKK" }).format(value);
}

function recordFromReading(reading: Reading, adapter: AmphiroAdapter, origin: Shower["origin"]): Shower {
  const timestamp = Date.now();
  const deviceKey = adapter.deviceKey ?? "unknown-device";
  const historical = reading.kind === "history";
  return {
    ...reading,
    key: `${deviceKey}:${reading.id}`,
    deviceKey,
    observedAt: historical ? null : timestamp,
    importedAt: timestamp,
    origin,
  };
}

async function acceptReading(reading: Reading, adapter: AmphiroAdapter, origin: Shower["origin"], session: number): Promise<void> {
  const stored = await store.saveShower(recordFromReading(reading, adapter, origin));
  showers = [stored, ...showers.filter((row) => row.key !== stored.key)];
  if (session !== connectionSession) return;
  if (reading.kind === "live") latestReading = reading;
  render();
  if (reading.kind === "live" && origin === "live") {
    if (lastLoggedLiveId !== reading.id) {
      activityLog.add("info", "Live-ID observeret.", { liveId: reading.id });
      lastLoggedLiveId = reading.id;
    }
    maybeAutomaticHistory();
  }
}

function updateConnection(title: string, detail: string, connected: boolean): void {
  $("connection-title").textContent = title;
  $("connection-detail").textContent = detail;
  document.querySelector(".status-card")?.classList.toggle("is-connected", connected);
  stopButton.disabled = !connected;
}

function renderLive(): void {
  if (!latestReading) return;
  $("live-litres").textContent = formatNumber(latestReading.litres, 1);
  $("live-temp").textContent = `${formatNumber(latestReading.tempC, 0)} °C`;
  $("live-flow").textContent = `${formatNumber(latestReading.flowLpm, 1)} L/min`;
  $("live-energy").textContent =
    latestReading.energyKwh === null
      ? "Ukendt"
      : `${formatNumber(latestReading.energyKwh, 3)} kWh · ${latestReading.energySource === "measured" ? "målt" : "estimeret"}`;
  $("reading-source").textContent = activeOrigin === "demo" ? "Demo · syntetisk" : "Live · Bluetooth";
  $("last-updated").textContent = `Opdateret ${new Intl.DateTimeFormat("da-DK", { timeStyle: "medium" }).format(new Date())}`;
}

function renderHistory(): void {
  $("history-count").textContent = `${showers.length} gemte bade · alle vises`;
  const body = document.createDocumentFragment();
  if (showers.length === 0) {
    const row = document.createElement("tr");
    const cell = document.createElement("td");
    cell.colSpan = 8;
    cell.className = "empty-state";
    cell.textContent = "Ingen gemte bade endnu.";
    row.append(cell);
    body.append(row);
  }
  for (const shower of showers) {
    const row = document.createElement("tr");
    const date = shower.observedAt === null
      ? "Ukendt dato"
      : new Intl.DateTimeFormat("da-DK", { dateStyle: "medium", timeStyle: "short" }).format(new Date(shower.observedAt));
    const cost = calculateCost(shower.litres, shower.energyKwh, prices);
    const values = [
      String(shower.id),
      date,
      new Intl.DateTimeFormat("da-DK", { dateStyle: "medium", timeStyle: "short" }).format(new Date(shower.importedAt)),
      `${formatNumber(shower.litres)} L`,
      `${formatNumber(shower.tempC, 0)} °C`,
      shower.energyKwh === null
        ? "Ukendt"
        : `${formatNumber(shower.energyKwh, 2)} kWh${shower.energySource === "estimated" ? " · est." : ""}`,
      cost.amount === null ? "Indstil pris" : `${cost.complete ? "" : "Delvis · "}${formatMoney(cost.amount)}`,
      shower.origin === "demo" ? "Demo" : shower.kind === "history" ? "Historik" : "Live",
    ];
    for (const value of values) {
      const cell = document.createElement("td");
      cell.textContent = value;
      row.append(cell);
    }
    body.append(row);
  }
  historyRows.replaceChildren(body);
}

function renderChart(): void {
  for (const metric of ["litres", "energy", "cost"] as const) {
    $(`chart-${metric}`).setAttribute("aria-pressed", String(metric === comparisonMetric));
  }
  renderComparison($("shower-chart"), showers, prices, comparisonMetric);
}

function renderStatistics(): void {
  const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const recent = showers.filter((shower) => shower.observedAt !== null && shower.observedAt >= cutoff);
  const litres = recent.reduce((sum, shower) => sum + shower.litres, 0);
  $("week-litres").textContent = `${formatNumber(litres)} L`;
  const knownCosts = recent.map((shower) => calculateCost(shower.litres, shower.energyKwh, prices));
  if (knownCosts.length === 0 || knownCosts.every((cost) => cost.amount === null)) {
    $("week-cost").textContent = "—";
    $("week-cost-label").textContent = "indtast vandpris for at beregne";
    return;
  }
  const total = knownCosts.reduce((sum, cost) => sum + (cost.amount ?? 0), 0);
  const partial = knownCosts.some((cost) => !cost.complete || cost.amount === null);
  $("week-cost").textContent = `${partial ? "Delvis · " : ""}${formatMoney(total)}`;
  $("week-cost-label").textContent = `${recent.length} bade med kendt dato`;
}

function render(): void {
  renderHistory();
  renderStatistics();
  renderLive();
  renderChart();
}

async function connect(
  adapter: AmphiroAdapter,
  origin: Shower["origin"],
  manualMac = "",
  rememberedDeviceId?: string,
): Promise<void> {
  const session = ++connectionSession;
  lastAutoId = null;
  lastLoggedLiveId = null;
  autoPaused = false;
  latestReading = null;
  if (activeAdapter && activeAdapter !== adapter) {
    await activeAdapter.stop();
    activeAdapter = null;
    latestReading = null;
  }
  demoButton.disabled = true;
  bleButton.disabled = true;
  showDiagnostic(
    origin === "demo"
      ? "Demo bruger syntetiske eksempelværdier — ikke en rigtig måling."
      : rememberedDeviceId
        ? "Forsøger at genforbinde til den tidligere valgte Amphiro …"
        : "Åbner Chromes Bluetooth-vælger …",
  );
  try {
    activityLog.add("info", origin === "demo" ? "Starter demo." : "Starter Bluetooth-forbindelse.");
    const onReading = (reading: Reading) => {
      if (connectionSession !== session) return;
      void acceptReading(reading, adapter, origin, session).catch((error: unknown) => {
        activityLog.add("error", "Live-måling kunne ikke gemmes.", { error: errorCategory(error) });
        showDiagnostic(error instanceof Error ? error.message : "Kunne ikke gemme målingen.", true);
      });
    };
    if (adapter === bluetooth) {
      await bluetooth.startLive(
        onReading,
        manualMac,
        $<HTMLInputElement>("pairing-code").value,
        rememberedDeviceId,
      );
      bluetoothPreferences = {
        ...bluetoothPreferences,
        deviceId: bluetooth.selectedDeviceId,
        requiresInput: bluetooth.requiresManualInput,
      };
      await store.saveBluetoothPreferences(bluetoothPreferences);
    } else {
      await adapter.startLive(onReading, manualMac, $<HTMLInputElement>("pairing-code").value);
    }
  } catch (error) {
    activityLog.add("error", "Forbindelsen kunne ikke startes.", { error: errorCategory(error) });
    demoButton.disabled = false;
    bleButton.disabled = false;
    throw error;
  }
  activeAdapter = adapter;
  activeOrigin = origin;
  demoButton.disabled = origin === "demo";
  bleButton.disabled = origin !== "demo";
  updateConnection(origin === "demo" ? "Demo aktiv" : "Bluetooth aktiv", origin === "demo" ? "Syntetiske eksempeldata" : "Afventer liveannoncer · GATT afbrudt", true);
  renderLive();
  activityLog.add("info", origin === "demo" ? "Demo aktiv." : "Bluetooth klar; afventer live-ID.");
  maybeAutomaticHistory();
}

autoConnectInput.addEventListener("change", async () => {
  bluetoothPreferences = { ...bluetoothPreferences, autoConnect: autoConnectInput.checked };
  try {
    await store.saveBluetoothPreferences(bluetoothPreferences);
    showDiagnostic(autoConnectInput.checked
      ? "Auto Connect er slået til. Appen prøver næste gang med en tidligere godkendt enhed."
      : "Auto Connect er slået fra.");
  } catch (error) {
    autoConnectInput.checked = !bluetoothPreferences.autoConnect;
    bluetoothPreferences = { ...bluetoothPreferences, autoConnect: !bluetoothPreferences.autoConnect };
    showDiagnostic(error instanceof Error ? error.message : "Auto Connect-indstillingen kunne ikke gemmes.", true);
  }
});

demoButton.addEventListener("click", async () => {
  try {
    await connect(demo, "demo");
    showDiagnostic("Demo aktiv: syntetiske værdier opdateres automatisk. Ingen fysisk enhed er forbundet.");
  } catch (error) {
    showDiagnostic(error instanceof Error ? error.message : "Demo kunne ikke startes.", true);
  }
});

bleButton.addEventListener("click", async () => {
  try {
    const manualMac = $<HTMLInputElement>("manual-mac").value;
    await connect(bluetooth, "live", manualMac);
    showDiagnostic("Bluetooth valgt. Liveannoncer kan stadig være skjult af Chromes adgangsbegrænsninger.");
  } catch (error) {
    showDiagnostic(error instanceof Error ? error.message : "Bluetooth-forbindelsen fejlede.", true);
    if (bluetooth.deviceKey) {
      activeAdapter = bluetooth;
      activeOrigin = "live";
      demoButton.disabled = true;
      bleButton.disabled = true;
      updateConnection("Bluetooth valgt", "Liveannoncer er ikke tilgængelige", true);
    } else {
      await bluetooth.stop();
    }
  }
});

stopButton.addEventListener("click", async () => {
  connectionSession++;
  autoPaused = true;
  historyAbort?.abort();
  await historyTask;
  if (activeAdapter) await activeAdapter.stop();
  activeAdapter = null;
  latestReading = null;
  demoButton.disabled = false;
  bleButton.disabled = false;
  updateConnection("Ikke forbundet", "Vælg demo eller start Bluetooth", false);
  $("reading-source").textContent = "Ingen måling";
  $("live-litres").textContent = "—";
  $("live-temp").textContent = "— °C";
  $("live-flow").textContent = "— L/min";
  $("live-energy").textContent = "—";
  $("last-updated").textContent = "Start demo eller forbind enheden";
  showDiagnostic("Forbindelsen er afbrudt.");
  activityLog.add("info", "Forbindelsen afbrudt af brugeren.");
});

$("history-button").addEventListener("click", async () => {
  const startId = Number($<HTMLInputElement>("history-start").value);
  const endInput = $<HTMLInputElement>("history-end").value;
  const endId = endInput === "" ? startId : Number(endInput);
  if (!Number.isInteger(startId) || !Number.isInteger(endId) || startId < 1 || endId > 65535 || endId < startId
    || (activeAdapter === bluetooth && latestReading !== null && endId >= latestReading.id)) {
    historyStatus.textContent = "Vælg et gyldigt interval mellem 1 og 65535, før det aktuelle live-ID.";
    historyStatus.classList.add("diagnostic-error");
    return;
  }
  if (!activeAdapter) {
    historyStatus.textContent = "Start demo eller forbind Amphiro først.";
    historyStatus.classList.add("diagnostic-error");
    return;
  }
  activityLog.add("info", "Manuelt historikinterval valgt.", { startId, endId });
  startHistory(startId, endId, false);
});

function download(name: string, content: string, type: string): void {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

$("csv-button").addEventListener("click", () => {
  const quote = (value: string): string => `"${value.replaceAll('"', '""')}"`;
  const number = (value: number | null): string => value === null ? "" : formatNumber(value, 3);
  const rows = [
    ["Dato", "Bade-ID", "Liter", "Temperatur °C", "Flow L/min", "Varighed sek.", "Energi kWh", "Energikilde", "Omkostning DKK", "Prisstatus", "Datakilde"],
    ...showers.map((shower) => {
      const cost = calculateCost(shower.litres, shower.energyKwh, prices);
      return [
        shower.observedAt === null ? "" : new Date(shower.observedAt).toISOString(),
        String(shower.id),
        number(shower.litres),
        number(shower.tempC),
        number(shower.flowLpm),
        shower.durationSeconds === null ? "" : String(shower.durationSeconds),
        number(shower.energyKwh),
        shower.energySource ?? "",
        cost.amount === null ? "" : number(cost.amount),
        cost.amount === null ? "Ukendt" : cost.complete ? "Fuld" : "Delvis",
        shower.origin,
      ];
    }),
  ];
  download("amphiro-bade.csv", `\uFEFF${rows.map((row) => row.map(quote).join(";")).join("\r\n")}`, "text/csv;charset=utf-8");
});

$("json-button").addEventListener("click", async () => {
  try {
    const backup = await store.exportBackup(prices);
    download("amphiro-backup.json", JSON.stringify(backup, null, 2), "application/json");
    showDiagnostic("JSON-sikkerhedskopi hentet. Opbevar filen sikkert; den indeholder dine lokale badedata.");
  } catch (error) {
    showDiagnostic(error instanceof Error ? error.message : "Sikkerhedskopien kunne ikke oprettes.", true);
  }
});

$("import-file").addEventListener("change", async (event) => {
  const input = event.currentTarget as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  try {
    const parsed: unknown = JSON.parse(await file.text());
    if (!isBackup(parsed)) throw new Error("Filen er ikke en gyldig Amphiro Local-sikkerhedskopi (version 1).");
    await store.importBackup(parsed);
    prices = parsed.prices;
    setPriceInputs();
    showers = await store.allShowers();
    render();
    showDiagnostic(`${parsed.showers.length} sikkerhedskopipost(er) flettet ind lokalt.`);
  } catch (error) {
    showDiagnostic(error instanceof Error ? error.message : "Sikkerhedskopien kunne ikke gendannes.", true);
  } finally {
    input.value = "";
  }
});

function setPriceInputs(): void {
  $<HTMLInputElement>("water-price").value = prices.waterPerM3 === null ? "" : String(prices.waterPerM3);
  $<HTMLInputElement>("energy-price").value = prices.energyPerKwh === null ? "" : String(prices.energyPerKwh);
}

async function savePrices(): Promise<void> {
  const readPrice = (id: string): number | null => {
    const raw = $<HTMLInputElement>(id).value;
    if (raw === "") return null;
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 0) throw new Error("Priser skal være positive tal eller tomme.");
    return value;
  };
  prices = { waterPerM3: readPrice("water-price"), energyPerKwh: readPrice("energy-price") };
  await store.savePrices(prices);
  render();
}

for (const id of ["water-price", "energy-price"]) {
  $(id).addEventListener("change", () => {
    void savePrices().then(() => showDiagnostic("Priser gemt på denne enhed.")).catch((error: unknown) => {
      showDiagnostic(error instanceof Error ? error.message : "Priserne kunne ikke gemmes.", true);
    });
  });
}

async function initialize(): Promise<void> {
  if (!("indexedDB" in window)) throw new Error("Denne browser understøtter ikke lokal IndexedDB-lagring.");
  showers = await store.allShowers();
  activityLog.load(await store.getActivityLog());
  historyStarts = await store.getHistoryStarts();
  automaticHistory = await store.getAutomaticHistory();
  automaticHistoryInput.checked = automaticHistory;
  bluetooth.onStatus = showDiagnostic;
  bluetooth.onLiveResume = (success) => activityLog.add(
    success ? "info" : "error",
    success ? "Live-lytning genoptaget efter historikforsøg." : "Live-lytning kunne ikke genstartes efter historikforsøg. Forbind igen.",
  );
  bluetooth.onHistoryResult = (result) => activityLog.add(
    result.reason === "complete" && result.invalidPackets === 0 ? "info" : "warning",
    "GATT-historiksvar afsluttet.",
    { reason: result.reason, invalidPackets: result.invalidPackets, ignoredPackets: result.ignoredPackets },
  );
  activityLog.add("info", "App åbnet.", {
    build: $("app-version").textContent ?? "",
    secureContext: Number(window.isSecureContext),
    bluetooth: Number(Boolean((navigator as Navigator & { bluetooth?: unknown }).bluetooth)),
  });
  prices = await store.getPrices();
  bluetoothPreferences = await store.getBluetoothPreferences();
  autoConnectInput.checked = bluetoothPreferences.autoConnect;
  setPriceInputs();
  render();
  if (!window.isSecureContext) {
    showDiagnostic("Demo og lokal historik virker, men Bluetooth kræver HTTPS eller localhost.", true);
  } else if (!(navigator as Navigator & { bluetooth?: unknown }).bluetooth) {
    showDiagnostic("Web Bluetooth mangler i denne browser. Demo og lokal historik virker stadig.");
  }
  if (import.meta.env.PROD && "serviceWorker" in navigator) {
    void navigator.serviceWorker.register("./sw.js").catch((error: unknown) => {
      showDiagnostic(error instanceof Error ? `Offline-cache kunne ikke aktiveres: ${error.message}` : "Offline-cache kunne ikke aktiveres.", true);
    });
  }
  if (bluetoothPreferences.autoConnect && bluetoothPreferences.deviceId) {
    if (bluetoothPreferences.requiresInput) {
      showDiagnostic(
        bluetoothPreferences.requiresInput === "pairing-code"
          ? "Auto Connect venter: indtast parringskoden igen, og vælg Forbind Amphiro. Koden gemmes ikke."
          : "Auto Connect venter: indtast MAC-adressen igen, og vælg Forbind Amphiro.",
      );
      return;
    }
    try {
      await connect(bluetooth, "live", "", bluetoothPreferences.deviceId);
      showDiagnostic("Auto Connect startede. Liveannoncer kan stadig være skjult af Chromes adgangsbegrænsninger.");
    } catch (error) {
      await bluetooth.stop();
      showDiagnostic(
        error instanceof Error ? `Auto Connect kunne ikke starte: ${error.message}` : "Auto Connect kunne ikke starte.",
        true,
      );
    }
  }
}

void initialize().catch((error: unknown) => {
  showDiagnostic(error instanceof Error ? error.message : "Appen kunne ikke startes.", true);
});
