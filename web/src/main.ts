import { GattAdapter } from "./bluetooth";
import { renderComparison, type ComparisonMetric } from "./comparison";
import { calculateCost, isBackup, type Prices, type Shower } from "./domain";
import { MockBleAdapter } from "./mock";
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
const autoConnectInput = $<HTMLInputElement>("auto-connect");
const homeTab = $<HTMLButtonElement>("home-tab");
const setupTab = $<HTMLButtonElement>("setup-tab");
const homePage = $("home-page");
const setupPage = $("setup-page");
let prices: Prices = { waterPerM3: null, energyPerKwh: null };
let showers: Shower[] = [];
let activeAdapter: AmphiroAdapter | null = null;
let activeOrigin: Shower["origin"] = "demo";
let latestReading: Reading | null = null;
let comparisonMetric: ComparisonMetric = "litres";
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

function showPage(page: "home" | "setup"): void {
  const isHome = page === "home";
  homePage.hidden = !isHome;
  setupPage.hidden = isHome;
  homeTab.setAttribute("aria-selected", String(isHome));
  setupTab.setAttribute("aria-selected", String(!isHome));
  homeTab.tabIndex = isHome ? 0 : -1;
  setupTab.tabIndex = isHome ? -1 : 0;
  homeTab.classList.toggle("is-active", isHome);
  setupTab.classList.toggle("is-active", !isHome);
}

homeTab.addEventListener("click", () => showPage("home"));
setupTab.addEventListener("click", () => showPage("setup"));
for (const tab of [homeTab, setupTab]) {
  tab.addEventListener("keydown", (event: KeyboardEvent) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const nextTab = tab === homeTab ? setupTab : homeTab;
    const target = event.key === "Home" ? homeTab : event.key === "End" ? setupTab : nextTab;
    showPage(target === homeTab ? "home" : "setup");
    target.focus();
  });
}

function showDiagnostic(message: string, isError = false): void {
  diagnostic.textContent = message;
  diagnostic.classList.toggle("diagnostic-error", isError);
}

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

async function acceptReading(reading: Reading, adapter: AmphiroAdapter, origin: Shower["origin"]): Promise<void> {
  const stored = await store.saveShower(recordFromReading(reading, adapter, origin));
  showers = [stored, ...showers.filter((row) => row.key !== stored.key)];
  if (reading.kind === "live") latestReading = reading;
  render();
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
    const onReading = (reading: Reading) => void acceptReading(reading, adapter, origin).catch((error: unknown) => {
      showDiagnostic(error instanceof Error ? error.message : "Kunne ikke gemme målingen.", true);
    });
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
    bluetooth.onStatus = showDiagnostic;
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
});

$("history-button").addEventListener("click", async () => {
  const startId = Number($<HTMLInputElement>("history-start").value);
  const endInput = $<HTMLInputElement>("history-end").value;
  const endId = endInput === "" ? startId : Number(endInput);
  if (!Number.isInteger(startId) || !Number.isInteger(endId) || startId < 1 || endId < startId || endId - startId > 8) {
    historyStatus.textContent = "Vælg et gyldigt interval på 1–9 ID'er; prøv med ét ID først.";
    historyStatus.classList.add("diagnostic-error");
    return;
  }
  if (!activeAdapter) {
    historyStatus.textContent = "Start demo eller forbind Amphiro først.";
    historyStatus.classList.add("diagnostic-error");
    return;
  }
  const button = $<HTMLButtonElement>("history-button");
  button.disabled = true;
  historyStatus.classList.remove("diagnostic-error");
  historyStatus.textContent = "Lytter efter historiksvar … Det kan tage op til 12 sekunder.";
  try {
    const results = await activeAdapter.readHistory(startId, endId);
    for (const reading of results) await acceptReading(reading, activeAdapter, activeOrigin);
    historyStatus.textContent = results.length === endId - startId + 1
      ? `${results.length} historikpost(er) modtaget. Hardwareadfærd er stadig ikke fysisk verificeret.`
      : results.length > 0
        ? `Delvist svar: ${results.length} af ${endId - startId + 1} historikpost(er) gemt; manglende svar blev ikke opfundet.`
        : "Intet gyldigt historiksvar modtaget. Historikkommandoen er eksperimentel og kan kræve fysisk afprøvning.";
  } catch (error) {
    historyStatus.textContent = error instanceof Error ? error.message : "Historik kunne ikke hentes.";
    historyStatus.classList.add("diagnostic-error");
  } finally {
    button.disabled = false;
  }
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
