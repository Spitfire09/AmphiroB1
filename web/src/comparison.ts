import { calculateCost, type Prices, type Shower } from "./domain";

export type ComparisonMetric = "litres" | "energy" | "cost";

export function comparisonScale(maximum: number, metric: ComparisonMetric) {
  const targetStep = maximum / 10;
  let step: number;
  if (metric === "energy") {
    const magnitude = 10 ** Math.floor(Math.log10(targetStep || 0.1));
    const fraction = targetStep / magnitude;
    step = Math.max(0.001, (fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10) * magnitude);
  } else {
    step = Math.max(10, Math.ceil(targetStep / 10) * 10);
  }
  const intervals = Math.max(1, Math.ceil(maximum / step));
  return { maximum: intervals * step, step, intervals };
}

export function comparisonPoints(showers: Shower[], prices: Prices, metric: ComparisonMetric) {
  return [...showers].sort((a, b) => a.id - b.id || a.importedAt - b.importedAt).map((shower) => {
    let value: number | null;
    let qualifier = "";
    if (metric === "litres") {
      value = shower.litres;
    } else if (metric === "energy") {
      value = shower.energyKwh;
      qualifier = shower.energySource === "measured"
        ? "Målt"
        : shower.energySource === "estimated" ? "Estimeret" : "Ukendt energikilde";
    } else {
      const cost = calculateCost(shower.litres, shower.energyKwh, prices);
      value = cost.amount;
      qualifier = cost.complete ? "" : "Delvis pris";
      if (shower.energyKwh !== null && shower.energySource === "estimated") {
        qualifier = qualifier ? `${qualifier} · estimeret energi` : "Estimeret energi";
      }
    }
    if (value === null) qualifier = "";
    if (shower.origin === "demo") qualifier = qualifier ? `Demo · ${qualifier}` : "Demo";
    return { shower, value, qualifier };
  });
}

export function renderComparison(
  container: HTMLElement,
  showers: Shower[],
  prices: Prices,
  metric: ComparisonMetric,
): void {
  const points = comparisonPoints(showers, prices, metric);
  if (points.length === 0) {
    const empty = document.createElement("p");
    empty.className = "empty-state";
    empty.textContent = "Ingen gemte bade at sammenligne endnu.";
    container.replaceChildren(empty);
    return;
  }
  const unit = { litres: "L", energy: "kWh", cost: "kr." }[metric];
  const axisTitle = { litres: "Liter (L)", energy: "Energi (kWh)", cost: "Pris (kr.)" }[metric];
  const digits = { litres: 1, energy: 3, cost: 2 }[metric];
  const formatter = new Intl.NumberFormat("da-DK", { maximumFractionDigits: digits });
  const maximum = points.reduce((max, point) => Math.max(max, point.value ?? 0), 0);
  const scale = comparisonScale(maximum, metric);
  const axis = document.createElement("div");
  axis.className = "comparison-axis";
  axis.setAttribute("aria-label", `Skala i ${unit}`);
  const axisLabel = document.createElement("span");
  axisLabel.className = "comparison-axis-title";
  axisLabel.textContent = axisTitle;
  const ticks = document.createElement("div");
  ticks.className = "comparison-axis-ticks";
  for (let index = scale.intervals; index >= 0; index--) {
    const tick = document.createElement("span");
    tick.textContent = formatter.format(scale.step * index);
    tick.style.bottom = `${(index / scale.intervals) * 100}%`;
    ticks.append(tick);
  }
  axis.append(axisLabel, ticks);
  const list = document.createElement("ol");
  list.className = "comparison-bars";
  list.style.setProperty("--comparison-grid-step", `${100 / scale.intervals}%`);
  list.setAttribute("aria-label", `${{ litres: "Vand", energy: "Energi", cost: "Pris" }[metric]} pr. bade-ID`);
  for (const { shower, value, qualifier } of points) {
    const item = document.createElement("li");
    item.className = "comparison-item";
    item.classList.toggle("is-unknown", value === null);
    const amount = document.createElement("span");
    amount.className = "comparison-value";
    amount.textContent = value === null ? "Ukendt" : `${formatter.format(value)} ${unit}`;
    const track = document.createElement("span");
    track.className = "comparison-track";
    track.setAttribute("aria-hidden", "true");
    const bar = document.createElement("span");
    bar.className = "comparison-bar";
    bar.style.height = `${value === null ? 0 : (value / scale.maximum) * 100}%`;
    track.append(bar);
    const label = document.createElement("span");
    label.className = "comparison-id";
    label.textContent = `ID ${shower.id}`;
    const note = document.createElement("span");
    note.className = "comparison-qualifier";
    note.textContent = qualifier;
    item.append(amount, track, label, note);
    list.append(item);
  }
  const scroll = document.createElement("div");
  scroll.className = "comparison-scroll";
  scroll.append(list);
  container.replaceChildren(axis, scroll);
}
