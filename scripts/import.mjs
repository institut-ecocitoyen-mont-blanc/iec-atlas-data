import { appendFile } from "node:fs/promises";
import { acquireImportLock } from './import-lock.mjs';
import { openStore, isDue, readJson } from "./store.mjs";
import { fetchAllPollutionSites, SPREADSHEET_URL } from "../src/lib/google-sheets.ts";
import { clipAtlasInventory } from "../src/atlas/lib/atlas-inventory.ts";
import { AREA, loadLayer, fetchJson, rows, analysisUrl } from "../src/atlas/lib/environmental-layers.ts";
import { AIR_POLLUTANTS, ATMO_DAILY_PM10_WFS, ATMO_SERVICE, loadAirStations } from "../src/atlas/lib/atmo-stations.ts";
import { loadBathingHistory } from "../src/atlas/lib/bathing-water-source.ts";
import { loadRiverAssessments, RIVER_EXPORT_URL } from "../src/atlas/lib/river-assessments-source.ts";
import { keepArchivedTrafficYears, loadRoadTraffic, roadTrafficUrl } from "../src/atlas/lib/road-traffic-source.ts";
import { loadIndustrialEmissions, IREP_CATALOGUE_URL } from "../src/atlas/lib/industrial-emissions-source.ts";
import { loadGroundwaterCatalogue } from "../src/atlas/lib/groundwater-source.ts";
import { loadGroundwaterAnalyses, GROUNDWATER_SOURCE } from "../src/atlas/lib/groundwater.ts";
import { loadDrinkingSummaries } from "../src/atlas/lib/drinking-networks.ts";
import { CCPMB_COMMUNES } from "../src/atlas/lib/ccpmb-territory.ts";
import { loadGeorisques } from "../src/atlas/lib/georisques-source.ts";
import { loadPesticidePurchases, PESTICIDE_SOURCE } from "../src/atlas/lib/pesticide-purchases.ts";
import { loadCeremaLight, CEREMA_LIGHT_SOURCE } from "../src/atlas/lib/cerema-light.ts";
import { ATMO_MODELS, ATMO_MODEL_SOURCE } from "../src/atlas/lib/atmo-model.ts";
import { loadAtmoModelExport } from "./atmo-model-export.mjs";
import { loadGeodairHourly, loadGeodairHistory } from "../src/atlas/lib/geodair-source.ts";
import { GEODAIR_SOURCE } from "../src/atlas/lib/geodair.ts";
import { loadAtmoIndex, ATMO_INDEX_WFS } from "../src/atlas/lib/atmo-index-source.ts";
import { loadWaterHistory, loadHubeauCatalogue } from "../src/atlas/lib/hubeau-history.ts";

const mode = process.env.IMPORT_MODE || "due";
acquireImportLock();
if (!["due", "all", "hourly", "water", "annual", "georisques", "bathing", "overlays", "geodair", "atmo-index"].includes(mode)) throw new Error("Invalid import mode");
const store = await openStore("public");
const signal = () => AbortSignal.timeout(60000);
const valid = (data) => { if (!data || data.error || data.fetchedAt === null) throw new Error("Invalid or incomplete dataset"); };
const nonempty = (data) => { if (!Array.isArray(data) || !data.length) throw new Error("Unexpected empty catalogue"); };
function due(key, group, hours) { return mode === "all" || mode === group || mode === key || mode === "due" && isDue(store.manifest.datasets[key], hours); }
async function update(key, group, hours, source, loader, validate = valid, archiveField) {
  if (!due(key, group, hours)) {
    const path = store.manifest.datasets[key]?.path;
    return path ? (await readJson(`public/${path}`, null))?.data : undefined;
  }
  return store.update(key, source, hours, loader, validate, archiveField);
}
// All requests have a deadline, including the shared inventory importer.
const upstreamFetch = globalThis.fetch;
// Leave time for checkpoint commit/publication even during widespread outages.
const runDeadline = AbortSignal.timeout(40 * 60000);
globalThis.fetch = (url, init = {}) => upstreamFetch(url, { ...init, signal: AbortSignal.any([runDeadline, AbortSignal.timeout(60000), ...(init.signal ? [init.signal] : [])]) });

await update("inventory", "hourly", 1, SPREADSHEET_URL, async () => clipAtlasInventory(await fetchAllPollutionSites()), (data) => { valid(data); nonempty(data.sites); });
for (const { id } of AIR_POLLUTANTS) {
  await update(`air-${id}`, "hourly", 1, id === "pm10" ? ATMO_DAILY_PM10_WFS : ATMO_SERVICE, () => loadAirStations(id, AREA, signal()), nonempty);
}
// Poll hourly for the daily publication and its corrections, including tomorrow's forecast.
await update("atmo-index", "hourly", 1, ATMO_INDEX_WFS, () => loadAtmoIndex(), data => { valid(data); nonempty(data.records); });
// Respect Geod’air's once-per-hour query limit, even for forced/manual imports.
// Last-good snapshots remain available if the key or the upstream is unavailable.
for (const [key, hours, loader] of [["geodair-hourly", 1, loadGeodairHourly], ["geodair-history", 720, loadGeodairHistory]]) {
  const entry = store.manifest.datasets[key];
  if (isDue(entry, 1) && (mode === "geodair" || mode === "all" || mode === "hourly" && hours === 1 || mode === "due" && isDue(entry, hours))) {
    await store.update(key, GEODAIR_SOURCE, hours, () => loader(process.env.GEODAIR_API_KEY), valid);
  }
}

const water = "https://hubeau.eaufrance.fr";
const rivers = await update("rivers", "water", 24, water, async () => ({ points: await loadLayer("rivers", signal()), fetchedAt: new Date().toISOString() }), (data) => { valid(data); nonempty(data.points); });
await update("river-assessments", "water", 24, RIVER_EXPORT_URL, async () => {
  const data = await loadRiverAssessments();
  valid(data);
  const points = rivers?.points ?? await loadLayer("rivers", signal());
  const ids = new Set(points.map((p) => p.id));
  return { ...data, history: (data.history ?? []).filter(r => ids.has(r.stationId)), stations: Object.fromEntries(Object.entries(data.stations).filter(([id]) => ids.has(id))) };
});
for (const point of rivers?.points ?? []) {
  await update(`river-${point.id.toLowerCase()}`, "water", 24, analysisUrl("rivers", point.id), async () => {
    const data = await loadWaterHistory("rivers", point.id, AbortSignal.timeout(600000));
    if (data.some((r) => String(r.code_station) !== point.id)) throw new Error("Station mismatch");
    return data;
  }, (data) => { if (!Array.isArray(data)) throw new Error("Invalid results"); }, '$');
}

const drinking = await update("drinking", "water", 24, water, async () => {
  const points = await loadLayer("drinking", signal());
  const codes = new Set(CCPMB_COMMUNES.map((c) => c.code));
  return { points: points.filter((p) => codes.has(p.id)), fetchedAt: new Date().toISOString() };
}, (data) => { valid(data); nonempty(data.points); });
if (drinking) {
  const catalogue = await update('drinking-network-catalogue', 'water', 24, water, () => loadHubeauCatalogue(`https://hubeau.eaufrance.fr/api/v1/qualite_eau_potable/communes_udi?code_commune=${CCPMB_COMMUNES.map(c => c.code).join(',')}&size=1000`, AbortSignal.timeout(300000)), data => {
    if (!Array.isArray(data) || !data.length || data.some(row => !CCPMB_COMMUNES.some(c => c.code === row.code_commune) || !/^\d{9}$/.test(String(row.code_reseau)))) throw new Error('Invalid historical networks');
  });
  const summaries = await update("drinking-summaries", "water", 24, water, async () => {
    const result = {};
    let failed = false;
    await loadDrinkingSummaries(drinking.points.map((p) => p.id), AbortSignal.timeout(300000), (id, summary) => { result[id] = summary; }, async (url, abort) => {
      try { return await fetchJson(url, abort, 3); } catch (error) { failed = true; throw error; }
    });
    if (failed || Object.keys(result).length !== drinking.points.length) throw new Error("Incomplete networks");
    return result;
  });
  const ids = new Set([...Object.values(summaries ?? {}).flatMap((s) => s.networks.map((n) => n.id)), ...(catalogue ?? []).map(row => String(row.code_reseau))]);
  for (const id of ids) {
    await update(`drinking-${id}`, "water", 24, analysisUrl("drinking", id), async () => {
      const data = await loadWaterHistory("drinking", id, AbortSignal.timeout(600000));
      if (data.some((r) => !r.reseaux?.some((n) => String(n.code) === id))) throw new Error("Network mismatch");
      return data;
    }, (data) => { if (!Array.isArray(data)) throw new Error("Invalid results"); }, '$');
  }
}

await update("bathing", "water", 24, "https://baignades.sante.gouv.fr/baignades/", async () => {
  const data = await loadBathingHistory();
  const previous = (await readJson("public/data/bathing.json", null))?.data;
  for (const point of data.points) {
    const old = previous?.points.find((p) => p.id === point.id);
    for (const season of old?.seasons ?? []) if (!point.seasons.some(s => s.year === season.year)) point.seasons.push(season);
    point.seasons.sort((a, b) => b.year - a.year);
  }
  for (const point of data.points) for (const season of point.seasons) {
    if (!season.error) continue;
    const old = previous?.points.find((p) => p.id === point.id)?.seasons.find((s) => s.year === season.year);
    if (old?.samples.length) { season.samples = old.samples; season.fetchedAt = old.fetchedAt; }
  }
  return data;
}, (data) => {
  nonempty(data.points);
  if (data.points.every((p) => p.seasons.every((s) => s.error && !s.samples.length))) throw new Error("No bathing results available");
  if (data.points.some((p) => p.seasons.some((s) => s.error))) return "partial";
});
const groundwater = await update("groundwater", "water", 24, GROUNDWATER_SOURCE, loadGroundwaterCatalogue, (data) => { valid(data); nonempty(data.stations); });
await store.reconcileCatalogue("groundwater", "groundwater-", (groundwater?.stations ?? []).map((station) => `groundwater-${station.id.toLowerCase()}`));
// Bounded concurrency, complete local histories, never national downloads.
let cursor = 0;
await Promise.all(Array.from({ length: 3 }, async () => {
  while (cursor < (groundwater?.stations.length ?? 0)) {
    const station = groundwater.stations[cursor++];
    await update(`groundwater-${station.id.toLowerCase()}`, "water", 24, GROUNDWATER_SOURCE, () => loadGroundwaterAnalyses(station, AbortSignal.timeout(600000)), (data) => { if (!Array.isArray(data.analyses) || data.more || data.total !== data.analyses.length) throw new Error("Incomplete analyses"); }, 'analyses');
  }
}));
await update("traffic", "annual", 24 * 30, roadTrafficUrl(), async () => keepArchivedTrafficYears(await loadRoadTraffic(), (await readJson("public/data/traffic.json", null))?.data));
await update("emissions", "annual", 24 * 30, IREP_CATALOGUE_URL, loadIndustrialEmissions);
await update("georisques", "georisques", 24, "https://www.georisques.gouv.fr/services", loadGeorisques, (data) => {
  valid(data);
  // Never replace a complete catalogue with one missing an entire source.
  if (data.errors.length || !Array.isArray(data.sites)) throw new Error("Incomplete Géorisques catalogue");
});
// Small local annual/monthly products, refreshed monthly; never visitor requests.
await update("pesticide-purchases", "overlays", 720, PESTICIDE_SOURCE, () => loadPesticidePurchases(signal(), true), (data) => { valid(data); nonempty(data.rows); nonempty(data.years); });
await update("cerema-light", "overlays", 720, CEREMA_LIGHT_SOURCE, () => loadCeremaLight(signal(), true));
for (const { id } of ATMO_MODELS) {
  await update(`atmo-model-${id}`, "overlays", 720, ATMO_MODEL_SOURCE, () => loadAtmoModelExport(id, signal()));
}
const failures = await store.save();
if (process.env.GITHUB_STEP_SUMMARY) {
  const lines = Object.entries(store.manifest.datasets).filter(([, d]) => !d.retiredAt).map(([key, d]) => `| ${key} | ${d.status} | ${d.lastSuccessAt ?? "never"} |`);
  await appendFile(process.env.GITHUB_STEP_SUMMARY, `## Atlas import\n\n${failures} failed imports; previous successful snapshots retained.\n\n| Dataset | Status | Last successful import |\n|---|---|---|\n${lines.join("\n")}\n`);
}
// Publication must run even on provider failures; workflow reports a warning afterwards.
process.exitCode = failures ? 1 : 0;
