import { createHash } from "node:crypto";
import { clipPathsToCcpmb } from "./ccpmb-territory.ts";
import { AREA } from "./environmental-layers.ts";
import { TRAFFIC_ROADS, clipTrafficPaths, type RoadPosition, type RoadTrafficData, type RoadTrafficSegment, type TrafficRoad } from "./road-traffic.ts";

// DDT74's interactive "Trafic routier" map, linked from the préfecture page.
// Its QGIS server publishes each edition about a year before the catalogued
// GeoIDE WFS (2025 counts in August 2026), as two layers per edition: all
// vehicles and heavy vehicles. Both carry the same geometries and points.
const TRAFFIC_WFS = "https://carto2.geo-ide.din.developpement-durable.gouv.fr/rest-api/qgis/a1d8da43-de29-4950-91d3-0cfd757ad2b4";
const MAX_FEATURES = 1000;

/** GetCapabilities without a layer; a bounded GeoJSON GetFeature with one. */
export function roadTrafficUrl(typeName?: string) {
  const url = new URL(TRAFFIC_WFS);
  url.search = new URLSearchParams(typeName
    ? { SERVICE: "WFS", VERSION: "1.1.0", REQUEST: "GetFeature", TYPENAME: typeName, SRSNAME: "EPSG:4326", BBOX: `${AREA.south},${AREA.west},${AREA.north},${AREA.east},urn:ogc:def:crs:EPSG::4326`, MAXFEATURES: String(MAX_FEATURES), OUTPUTFORMAT: "application/json" }
    : { SERVICE: "WFS", VERSION: "1.1.0", REQUEST: "GetCapabilities" }).toString();
  return url.toString();
}

// Layer names carry the edition year (Trafic_tous_ve_hicules_2025): pick the
// latest edition published for both vehicle categories, never a mix of two.
export function trafficLayers(capabilities: string, currentYear = new Date().getUTCFullYear()) {
  if (capabilities.length > 1_000_000 || !/<WFS_Capabilities\b/.test(capabilities)) throw new Error("Capacités WFS invalides.");
  const names = [...capabilities.matchAll(/<Name>([^<]+)<\/Name>/g)].map((m) => m[1].trim());
  const editions = (pattern: RegExp) => new Map(names.flatMap((name): [number, string][] => { const year = Number(name.match(pattern)?.[1]); return year ? [[year, name]] : []; }));
  const all = editions(/^Trafic_tous_v\w*hicules_(\d{4})$/), heavy = editions(/^Trafic_poids_lourds_(\d{4})$/);
  const edition = Math.max(...[...all.keys()].filter((year) => heavy.has(year) && year < currentYear));
  if (!Number.isFinite(edition)) throw new Error("Édition du trafic routier introuvable.");
  return { edition, all: all.get(edition)!, heavy: heavy.get(edition)! };
}

type Properties = Record<string, unknown>;
interface Feature { geometry?: { type?: unknown; coordinates?: unknown } | null; properties?: Properties | null }

// Narrow reader for the verified QGIS GeoJSON export, refusing changed
// geometry/CRS, partial exports and a hit on the feature limit.
function featureCollection(json: string): Feature[] {
  if (json.length > 4_000_000) throw new Error("Réponse WFS trop volumineuse.");
  let data: { type?: unknown; crs?: unknown; features?: unknown };
  try { data = JSON.parse(json); } catch { throw new Error("Réponse WFS invalide ou incomplète."); }
  if (data?.type !== "FeatureCollection" || !Array.isArray(data.features)) throw new Error("Réponse WFS invalide ou incomplète.");
  if (data.crs !== undefined && !/EPSG::?4326|CRS84/.test(JSON.stringify(data.crs))) throw new Error("Projection WFS non reconnue.");
  if (!data.features.length || data.features.length >= MAX_FEATURES) throw new Error("Catalogue routier vide, incomplet ou trop volumineux.");
  return data.features as Feature[];
}
const text = (value: unknown) => typeof value === "string" ? value.trim() : typeof value === "number" && Number.isFinite(value) ? String(value) : "";
function positiveNumber(value: unknown) {
  // In this dataset 0 and -99 are missing/no-count sentinels, not zero traffic.
  const number = typeof value === "number" ? value : /^\d+(?:\.\d+)?$/.test(text(value)) ? Number(text(value)) : NaN;
  return Number.isFinite(number) && number > 0 ? number : null;
}
function roadPaths(geometry: Feature["geometry"]): RoadPosition[][] {
  const lines = geometry?.type === "MultiLineString" ? geometry.coordinates : geometry?.type === "LineString" ? [geometry.coordinates] : null;
  if (!Array.isArray(lines) || !lines.length) throw new Error("Géométrie WFS non reconnue.");
  return lines.map((line) => {
    if (!Array.isArray(line) || line.length < 2) throw new Error("Tracé routier incomplet.");
    return line.map((position): RoadPosition => {
      if (!Array.isArray(position) || position.length !== 2 || !position.every((v) => typeof v === "number" && Number.isFinite(v))) throw new Error("Coordonnées invalides.");
      // GeoJSON is longitude, latitude (unlike WFS 1.1 GML and Leaflet).
      const [lng, lat] = position as [number, number];
      if (lat < 40 || lat > 52 || lng < -6 || lng > 10) throw new Error("Ordre des axes ou projection incorrects.");
      return [lat, lng];
    });
  });
}
const yearOf = (suffix: string) => { const n = Number(suffix); return n >= 70 ? 1900 + n : 2000 + n; };
const suffixOf = (year: number) => String(year).slice(-2);
// Same counting point on the same geometry: never a neighbouring section.
const pointKey = (p: Properties, geometry: unknown) => [text(p.N_ROUTE).replace(/\s/g, ""), text(p.T_COMPT), text(p.N_COMPT), JSON.stringify(geometry)].join("|");

export function parseRoadTraffic(allVehicles: string, heavyVehicles: string, currentYear = new Date().getUTCFullYear()): Pick<RoadTrafficData, "segments" | "year"> {
  const features = featureCollection(allVehicles), heavyFeatures = featureCollection(heavyVehicles);
  const columns = new Set<number>(), counted = new Set<number>();
  for (const { properties } of features) for (const [key, value] of Object.entries(properties ?? {})) {
    const suffix = key.match(/^TMJA_(\d{2})$/)?.[1];
    if (!suffix) continue;
    columns.add(yearOf(suffix));
    // An empty column (all 0/-99 sentinels) is not a published counting year.
    if (positiveNumber(value) !== null) counted.add(yearOf(suffix));
  }
  const year = Math.max(...[...counted].filter((y) => y < currentYear));
  if (!Number.isFinite(year)) throw new Error("Année de comptage non identifiée.");
  const heavyByPoint = new Map<string, Properties | null>();
  for (const { properties, geometry } of heavyFeatures) {
    const key = pointKey(properties ?? {}, geometry);
    heavyByPoint.set(key, heavyByPoint.has(key) ? null : properties ?? {}); // Ambiguous: no share.
  }
  const segments: RoadTrafficSegment[] = [], ids = new Set<string>();
  for (const { properties, geometry } of features) {
    const p = properties ?? {};
    const road = text(p.N_ROUTE).replace(/\s/g, "");
    if (!TRAFFIC_ROADS.includes(road as TrafficRoad)) continue;
    const originalPaths = roadPaths(geometry);
    const paths = clipPathsToCcpmb(clipTrafficPaths(originalPaths));
    if (!paths.length) continue;
    const point = text(p.N_COMPT), countingType = text(p.T_COMPT);
    // The map withholds the catalogue's ID column. For every counted section
    // that ID was the counting type followed by the point number (CAP11).
    const sourceId = point && countingType ? `${countingType}${point}` : null;
    // Include geometry to avoid collisions between uncounted sections and
    // remain stable if the provider changes the order of returned features.
    const id = `${road}-${sourceId ?? "sans-comptage"}-${createHash("sha256").update(JSON.stringify(originalPaths)).digest("hex").slice(0, 16)}`;
    if (ids.has(id)) throw new Error("Tronçon dupliqué.");
    ids.add(id);
    const heavy = heavyByPoint.get(pointKey(p, geometry));
    const counts = (y: number) => {
      const vehicles = positiveNumber(p[`TMJA_${suffixOf(y)}`]);
      // The map publishes heavy-vehicle counts, not the catalogue's PCT_PL share.
      const heavyCount = positiveNumber(heavy?.[`TMJA_PL_${suffixOf(y)}`]);
      const heavyVehiclesPercent = vehicles !== null && heavyCount !== null && heavyCount <= vehicles ? Math.round(heavyCount / vehicles * 1000) / 10 : null;
      return { year: y, vehicles, heavyVehiclesPercent };
    };
    const current = counts(year);
    const history = [...columns].filter((y) => y <= year).sort((a, b) => b - a).map(counts);
    segments.push({ id, sourceId, road: road as TrafficRoad, name: sourceId ? `Point de comptage ${point}` : "Tronçon sans point de comptage", paths, vehicles: current.vehicles, year, heavyVehiclesPercent: current.heavyVehiclesPercent, countingType, history });
  }
  if (!segments.length) throw new Error("Aucune des routes demandées n’est disponible.");
  return { segments, year };
}

// The yearly map lists fewer annual columns (2015 on) than the catalogue WFS it
// replaced: keep archived years of the same section (same ID, hence the same
// geometry) that the current edition no longer lists. Its own years win.
export function keepArchivedTrafficYears(current: RoadTrafficData, previous?: RoadTrafficData | null): RoadTrafficData {
  if (current.error || !previous?.segments) return current;
  const archived = new Map(previous.segments.map((segment) => [segment.id, segment.history ?? []]));
  return { ...current, segments: current.segments.map((segment) => {
    const history = [...(segment.history ?? [])];
    for (const entry of archived.get(segment.id) ?? []) {
      if (history.some((h) => h.year === entry.year)) continue;
      // An archived share has no heavy-vehicle count: 0 % may be the no-count sentinel.
      history.push({ ...entry, heavyVehiclesPercent: entry.heavyVehiclesPercent === 0 ? null : entry.heavyVehiclesPercent });
    }
    return { ...segment, history: history.sort((a, b) => b.year - a.year) };
  }) };
}

export async function loadRoadTraffic(fetcher: typeof fetch = fetch): Promise<RoadTrafficData> {
  try {
    const get = async (url: string) => {
      const response = await fetcher(url, { signal: AbortSignal.timeout(25000), next: { revalidate: 3600 } });
      if (!response.ok) throw new Error(`WFS ${response.status}`);
      return response.text();
    };
    const layers = trafficLayers(await get(roadTrafficUrl()));
    const [all, heavy] = await Promise.all([get(roadTrafficUrl(layers.all)), get(roadTrafficUrl(layers.heavy))]);
    return { ...parseRoadTraffic(all, heavy), fetchedAt: new Date().toISOString() };
  } catch {
    return { segments: [], year: null, fetchedAt: null, error: "Les tracés et comptages officiels n’ont pas pu être récupérés lors de la reconstruction du site. Consultez la source ; aucune valeur de trafic n’est inventée." };
  }
}
