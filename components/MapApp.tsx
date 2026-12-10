"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import type { MapMode, FocusTarget, ImageryOverlay, OccurrenceCellNote } from "./MapCanvas";
import type { AssessmentResponse, Site, SiteListItem } from "@/lib/types";
import SitePanel from "./SitePanel";
import SiteDialog from "./SiteDialog";
import HistoryDialog from "./HistoryDialog";
import PlaceSearchBox from "./PlaceSearchBox";
import type { PlaceHit } from "@/lib/place-search-core";
import LiveCamerasPanel from "./LiveCamerasPanel";
import CameraViewer from "./CameraViewer";
import WaterPanel, { type WaterUiState } from "./WaterPanel";
import EvidencePanel from "./EvidencePanel";
import { CAMERA_BY_ID, LIVE_CAMERAS, type CameraLiveness } from "@/lib/live-cameras";
import { waterBodyFromNominatim } from "@/lib/water-body";
import { EVIDENCE } from "@/lib/evidence";
import { haversineKm } from "@/lib/geo";
import { Badge } from "./ui";
import { DEFAULT_LAYERS, type LayerKey, type LayerToggles, type Storm, type WeatherLayers } from "@/lib/live/layers";
import LivePredictionsPanel from "./LivePredictionsPanel";
import SpeciesNichePanel from "./SpeciesNichePanel";
import { NICHE_SPECIES } from "@/lib/niche-species";
import type { NichePayload } from "@/lib/niche";
import type { Briefing } from "@/lib/briefing";
import StreetView from "./StreetView";

const MapCanvas = dynamic(() => import("./MapCanvas"), {
  ssr: false,
  loading: () => <div className="absolute inset-0 bg-abyss" />,
});

interface ImageryState {
  status: "loading" | "scene" | "no_scene";
  date?: string;
  cloudPct?: number | null;
  clearPct?: number | null;
  stale?: boolean;
  ageDays?: number | null;
  sceneId?: string;
  message?: string;
}

interface Meta {
  total: number;
  dataSites: number;
  editorialSites: number;
  communitySites: number;
  records: number;
  evidenceClusters: number;
  evidenceRecords: number;
  evidenceGeneratedAt: string;
}

type Bbox = [number, number, number, number];
type Ring = number[][];

type AreaPolygon = {
  type: "Polygon" | "MultiPolygon";
  coordinates: Ring[] | Ring[][];
};

interface SearchArea {
  label: string;
  bbox: Bbox;
  polygon?: AreaPolygon;
}

/** Distance from a point to the nearest edge/interior of a bbox, in km. */
function bboxDistanceKm(lat: number, lon: number, bbox: Bbox): number {
  const [w, s, e, n] = bbox;
  const clampedLat = Math.min(n, Math.max(s, lat));
  const clampedLon = Math.min(e, Math.max(w, lon));
  return haversineKm(lat, lon, clampedLat, clampedLon);
}

function ringContains(lon: number, lat: number, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function ringDistanceKm(lat: number, lon: number, ring: Ring): number {
  const latScale = 110.574;
  const lonScale = 111.32 * Math.cos((lat * Math.PI) / 180);
  let best = Infinity;
  for (let i = 0; i < ring.length; i += 1) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[(i + 1) % ring.length];
    const dx = (x2 - x1) * lonScale;
    const dy = (y2 - y1) * latScale;
    const px = (lon - x1) * lonScale;
    const py = (lat - y1) * latScale;
    const length = dx * dx + dy * dy;
    const t = length === 0 ? 0 : Math.max(0, Math.min(1, (px * dx + py * dy) / length));
    const d = Math.hypot(px - t * dx, py - t * dy);
    if (d < best) best = d;
  }
  return best;
}

function polygons(polygon: AreaPolygon): Ring[][] {
  return polygon.type === "Polygon" ? [polygon.coordinates as Ring[]] : (polygon.coordinates as Ring[][]);
}

function polygonDistanceKm(lat: number, lon: number, polygon: AreaPolygon): number {
  let best = Infinity;
  for (const rings of polygons(polygon)) {
    for (const ring of rings) best = Math.min(best, ringDistanceKm(lat, lon, ring));
  }
  return best;
}

function clusterTouchesPolygon(lat: number, lon: number, radiusKm: number, polygon: AreaPolygon): boolean {
  for (const rings of polygons(polygon)) {
    const [outer, ...holes] = rings;
    if (ringContains(lon, lat, outer) && !holes.some((hole) => ringContains(lon, lat, hole))) return true;
    if (polygonDistanceKm(lat, lon, { type: "Polygon", coordinates: rings }) <= Math.max(1, radiusKm)) return true;
  }
  return false;
}

const NO_AREA_INDICES: number[] = [];

const PANEL =
  "fixed inset-x-0 bottom-0 z-40 flex max-h-[78dvh] flex-col overflow-hidden rounded-t-2xl border border-line bg-panel shadow-[0_-20px_60px_rgba(0,0,0,0.5)] backdrop-blur-xl lg:absolute lg:inset-x-auto lg:right-3 lg:bottom-3 lg:top-36 lg:max-h-none lg:w-[440px] lg:rounded-xl";

/** The same panel, shorter, so the street photo keeps the top half of a phone. */
const STREET_PANEL =
  "fixed inset-x-0 bottom-0 z-40 flex max-h-[46dvh] flex-col overflow-hidden rounded-t-2xl border border-line bg-panel shadow-[0_-20px_60px_rgba(0,0,0,0.5)] backdrop-blur-xl lg:absolute lg:inset-x-auto lg:right-3 lg:bottom-3 lg:top-36 lg:max-h-none lg:w-[440px] lg:rounded-xl";

/** One dot, one meaning. The legend and every layer use these exact colours. */
const DOT = [
  { color: "#38bdf8", label: "water with data" },
  { color: "#22c55e", label: "habitat records" },
  { color: "#f97316", label: "hotspot today" },
  { color: "#94a3b8", label: "no data or cloud" },
];

export default function MapApp({ initialSiteCount, dataGeneratedAt }: { initialSiteCount: number; dataGeneratedAt: string }) {
  const [sites, setSites] = useState<SiteListItem[]>([]);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [camera, setCamera] = useState({ lat: 18, lon: 14, zoom: 1.4, pitch: 0, bearing: 0 });

  const [mode, setMode] = useState<MapMode>("explore");
  const [focus, setFocus] = useState<FocusTarget | null>(null);
  const [panel, setPanel] = useState<"site" | "cameras" | "water" | "evidence" | "hotspot" | null>(null);

  const [liveness, setLiveness] = useState<Record<string, CameraLiveness>>({});
  const [liveChecking, setLiveChecking] = useState(false);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [liveOnly, setLiveOnly] = useState(false);
  const [viewerId, setViewerId] = useState<string | null>(null);
  const [cameraRefreshing, setCameraRefreshing] = useState(false);
  const cameraRefresh = useRef(false);

  const [water, setWater] = useState<WaterUiState>({ state: "idle" });
  const [searchArea, setSearchArea] = useState<SearchArea | null>(null);
  const [selectedCluster, setSelectedCluster] = useState<number | null>(null);
  const [evidenceGenus, setEvidenceGenus] = useState("");

  // The two map toggles. Both are fed by one cached daily job.
  const [weatherOn, setWeatherOn] = useState(true);
  const [hotspotsOn, setHotspotsOn] = useState(true);
  const [briefing, setBriefing] = useState<Briefing | null>(null);
  const [selectedHotspot, setSelectedHotspot] = useState<number | null>(null);

  // Species niche: one species at a time. The layer has its own switch and is
  // off until the user turns it on. Records are always drawn separately.
  const [speciesOpen, setSpeciesOpen] = useState(false);
  const [nicheOn, setNicheOn] = useState(false);
  const [nicheSpeciesId, setNicheSpeciesId] = useState(NICHE_SPECIES[0]?.id ?? "");
  const [nicheData, setNicheData] = useState<NichePayload | null>(null);
  const [nicheLoading, setNicheLoading] = useState(false);
  const [nicheError, setNicheError] = useState<string | null>(null);

  // Keyless wind, current, surface-temperature, storm and hourly layers.
  const [layers, setLayers] = useState<LayerToggles>(DEFAULT_LAYERS);
  const [conditions, setConditions] = useState<WeatherLayers | null>(null);
  const [conditionsState, setConditionsState] = useState<"loading" | "ready" | "unread">("loading");
  const [storms, setStorms] = useState<Storm[] | null>(null);
  const [stormNote, setStormNote] = useState<string | null>(null);
  const [stormUpdatedAt, setStormUpdatedAt] = useState<string | null>(null);

  // A place search and a map click fill the same panel with the same point.
  const [placePin, setPlacePin] = useState<{ lat: number; lon: number; label: string } | null>(null);
  const [liveOpen, setLiveOpen] = useState(false);
  const [livePoint, setLivePoint] = useState<{ lat: number; lon: number } | null>(null);
  // The cyan GBIF cell under a click, shown as a note on the same point read.
  const [cellNote, setCellNote] = useState<OccurrenceCellNote | null>(null);

  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);
  const [site, setSite] = useState<Site | null>(null);
  const [siteResult, setSiteResult] = useState<AssessmentResponse | null>(null);
  const [siteLoading, setSiteLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const [person, setPerson] = useState<{ lat: number; lon: number } | null>(null);
  const [firstPerson, setFirstPerson] = useState(false);
  const firstPersonRef = useRef(false);
  firstPersonRef.current = firstPerson;

  const [projection, setProjection] = useState<"globe" | "mercator">("globe");
  const [imagery, setImagery] = useState<ImageryOverlay | null>(null);
  const [imageryState, setImageryState] = useState<ImageryState | null>(null);
  const [dialog, setDialog] = useState<{ type: "new" | "edit" | "history"; lat?: number; lon?: number; revision?: number | null } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const initialised = useRef(false);

  // Every harvested cluster whose actual footprint touches the searched area.
  const areaEvidence = useMemo(() => {
    if (!searchArea) return null;
    const rows = EVIDENCE.map((cluster, index) => {
      const distanceKm = searchArea.polygon
        ? polygonDistanceKm(cluster.lat, cluster.lon, searchArea.polygon)
        : bboxDistanceKm(cluster.lat, cluster.lon, searchArea.bbox);
      const touches = searchArea.polygon
        ? clusterTouchesPolygon(cluster.lat, cluster.lon, cluster.radiusKm, searchArea.polygon)
        : distanceKm <= Math.max(1, cluster.radiusKm);
      return { index, cluster, distanceKm, touches };
    });
    const touching = rows.filter((row) => row.touches).sort((a, b) => b.cluster.records - a.cluster.records);
    const nearest = rows.reduce<number | null>((best, row) => (best == null || row.distanceKm < best ? row.distanceKm : best), null);
    return {
      label: searchArea.label,
      indices: touching.map((row) => row.index),
      nearestKm: nearest,
      approximate: !searchArea.polygon,
    };
  }, [searchArea]);

  const reloadSites = useCallback(async () => {
    try {
      const res = await fetch("/api/sites", { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not load sites");
      setSites(data.sites as SiteListItem[]);
      setMeta(data.meta as Meta);
      setLoadError(null);
    } catch {
      setSites([]);
      setMeta(null);
      setLoadError("The site list is unavailable right now. Points can still be predicted.");
    }
  }, []);

  useEffect(() => {
    if (initialised.current) return;
    initialised.current = true;
    void reloadSites();
  }, [reloadSites]);

  // One request a day. The route caches for 24 hours and keeps a one hour
  // browser cache, so this never calls Groq per page load.
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch("/api/briefing", { headers: { accept: "application/json" } });
        if (!res.ok) return;
        const body = (await res.json()) as Briefing;
        if (cancelled || !body || !Array.isArray(body.spots)) return;
        setBriefing(body);
      } catch {
        // A missing daily answer hides the line; it never breaks the map.
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (selectedHotspot != null && !briefing?.spots[selectedHotspot]) setSelectedHotspot(null);
  }, [briefing, selectedHotspot]);

  // One niche request per species, made only when the panel is open or the
  // layer is on. With both off, no request is made at all.
  useEffect(() => {
    if (!speciesOpen && !nicheOn) return;
    let cancelled = false;
    setNicheLoading(true);
    setNicheError(null);
    const load = async () => {
      try {
        const response = await fetch(`/api/species/niche?species=${encodeURIComponent(nicheSpeciesId)}`, {
          headers: { accept: "application/json" },
        });
        const body = (await response.json()) as NichePayload | { ok?: false; error?: string };
        if (cancelled) return;
        if (!response.ok || !("ok" in body) || !body.ok) {
          throw new Error((body as { error?: string }).error || `Niche lookup returned HTTP ${response.status}`);
        }
        setNicheData(body as NichePayload);
      } catch (error) {
        if (cancelled) return;
        setNicheData(null);
        setNicheError((error as Error).message);
      } finally {
        if (!cancelled) setNicheLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [speciesOpen, nicheOn, nicheSpeciesId]);

  // One conditions read per clicked point. The route is keyless and cached for
  // five minutes at the edge; the panel prints each value's own timestamp.
  useEffect(() => {
    if (!livePoint) {
      setConditions(null);
      setConditionsState("loading");
      return;
    }
    let cancelled = false;
    setConditionsState("loading");
    const load = async () => {
      try {
        const response = await fetch(
          `/api/weather/layers?lat=${livePoint.lat.toFixed(5)}&lon=${livePoint.lon.toFixed(5)}`,
          { cache: "no-store", headers: { accept: "application/json" } },
        );
        const body = (await response.json()) as WeatherLayers | { ok?: false; error?: string };
        if (cancelled) return;
        if ("ok" in body && body.ok) {
          setConditions(body as WeatherLayers);
          setConditionsState("ready");
        } else {
          setConditions(null);
          setConditionsState("unread");
        }
      } catch {
        if (!cancelled) {
          setConditions(null);
          setConditionsState("unread");
        }
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [livePoint?.lat, livePoint?.lon]);

  // The NHC storm list is worldwide-ish (three basins) and changes slowly.
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const response = await fetch("/api/storms", { headers: { accept: "application/json" } });
        const body = (await response.json()) as {
          ok?: boolean;
          storms?: Storm[];
          note?: string;
          updatedAt?: string;
        };
        if (!cancelled && body.ok && Array.isArray(body.storms)) {
          setStorms(body.storms);
          setStormNote(typeof body.note === "string" ? body.note : null);
          setStormUpdatedAt(typeof body.updatedAt === "string" ? body.updatedAt : null);
        }
      } catch {
        // The last list stays; the map legend says if it has none.
        if (!cancelled) setStormNote("The NHC storm feed did not answer. No storm is shown.");
      }
    };
    void load();
    const timer = setInterval(load, 15 * 60 * 1000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  const toggleLayer = useCallback((key: LayerKey) => {
    setLayers((previous) => ({ ...previous, [key]: !previous[key] }));
  }, []);

  const runLiveness = useCallback(async () => {
    setLiveChecking(true);
    setLiveError(null);
    const pending: Record<string, CameraLiveness> = {};
    for (const item of LIVE_CAMERAS) {
      pending[item.id] = {
        id: item.id,
        checked: false,
        state: "checking",
        checkedAt: new Date().toISOString(),
        reason: "Waiting for the liveness check…",
      };
    }
    setLiveness(pending);

    let offset: number | null = 0;
    let failedBatches = 0;
    let firstFailure: string | null = null;
    try {
      while (offset != null) {
        const chunk = LIVE_CAMERAS.slice(offset, offset + 2);
        let data: { cameras?: CameraLiveness[]; checked?: number; nextOffset?: number | null; error?: string } | null = null;
        let failure: string | null = null;
        for (let attempt = 0; attempt < 2; attempt += 1) {
          try {
            const response: Response = await fetch(`/api/cameras/live?offset=${offset}&limit=2`, {
              cache: "no-store",
              signal: AbortSignal.timeout(60_000),
            });
            const body: { cameras?: CameraLiveness[]; checked?: number; nextOffset?: number | null; error?: string } =
              await response.json();
            if (!response.ok) throw new Error(body.error || `Live check returned HTTP ${response.status}`);
            data = body;
            break;
          } catch (error) {
            failure = (error as Error).message;
            if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 800));
          }
        }

        const checkedAt = new Date().toISOString();
        const updates: Record<string, CameraLiveness> = {};
        if (data) {
          const entries = Array.isArray(data.cameras) ? data.cameras : [];
          for (const entry of entries) updates[entry.id] = entry;
          for (const item of chunk) {
            if (!updates[item.id]) {
              updates[item.id] = {
                id: item.id,
                checked: false,
                state: "unchecked",
                checkedAt,
                reason: "The liveness route returned no result for this feed.",
                httpStatus: null,
              };
            }
          }
          offset = data.nextOffset ?? (offset + chunk.length < LIVE_CAMERAS.length ? offset + chunk.length : null);
        } else {
          failedBatches += 1;
          firstFailure = firstFailure ?? failure;
          for (const item of chunk) {
            updates[item.id] = {
              id: item.id,
              checked: false,
              state: "unchecked",
              checkedAt,
              reason: `The liveness request failed: ${failure ?? "no response"}.`,
              httpStatus: null,
            };
          }
          offset = offset + chunk.length < LIVE_CAMERAS.length ? offset + chunk.length : null;
        }
        setLiveness((previous) => ({ ...previous, ...updates }));
      }

      if (failedBatches > 0) {
        setLiveError(
          `${failedBatches} liveness batch${failedBatches === 1 ? "" : "es"} failed: ${firstFailure ?? "no response"}. ` +
            "Only feeds that returned a checked state are counted; the rest are NOT CHECKED, not LIVE.",
        );
      }
    } catch (error) {
      setLiveError(`The liveness sweep stopped early: ${(error as Error).message}.`);
    } finally {
      setLiveness((previous) => {
        const next = { ...previous };
        for (const [id, entry] of Object.entries(next)) {
          if (entry.state === "checking") {
            next[id] = {
              ...entry,
              checked: false,
              state: "unchecked",
              reason: "The sweep ended before this feed returned a result. Re-check to try again.",
            };
          }
        }
        return next;
      });
      setLiveChecking(false);
    }
  }, []);

  const liveStarted = useRef(false);
  useEffect(() => {
    if (liveStarted.current) return;
    liveStarted.current = true;
    void runLiveness();
  }, [runLiveness]);

  const refreshCamera = useCallback(async (id: string) => {
    if (cameraRefresh.current) return;
    cameraRefresh.current = true;
    setCameraRefreshing(true);
    try {
      const response = await fetch(`/api/camera/status?id=${encodeURIComponent(id)}`, {
        cache: "no-store",
        signal: AbortSignal.timeout(45_000),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || `Status check returned HTTP ${response.status}`);
      setLiveness((previous) => ({ ...previous, [id]: body }));
    } catch (error) {
      setToast(`Camera status could not be refreshed: ${(error as Error).message}`);
    } finally {
      cameraRefresh.current = false;
      setCameraRefreshing(false);
    }
  }, []);

  const waterRun = useRef(0);
  const openWater = useCallback(async (lat: number, lon: number) => {
    const run = ++waterRun.current;
    setFirstPerson(false);
    setMode("explore");
    setPanel("water");
    setWater({ state: "loading", lat, lon });
    try {
      const response = await fetch(`/api/water/at?lat=${lat}&lon=${lon}`, { cache: "no-store" });
      const data = await response.json();
      if (run !== waterRun.current) return;
      if (!response.ok) throw new Error(data.error || `Water lookup returned HTTP ${response.status}`);
      if (!data.geojson) {
        setWater({
          state: "none",
          lat,
          lon,
          message: data.reason ?? "Nominatim returned no water polygon for this point.",
        });
        return;
      }
      const body = waterBodyFromNominatim(data);
      if (!body) {
        setWater({ state: "none", lat, lon, message: "The returned polygon could not be read as a water body." });
        return;
      }
      setWater({ state: "ready", lat, lon, body });
      setSearchArea({
        label: body.name ?? "selected water body",
        bbox: body.bbox,
        polygon: data.geojson as AreaPolygon,
      });
      setSelectedCluster(null);
      setEvidenceGenus("");
    } catch (error) {
      if (run === waterRun.current) setWater({ state: "error", lat, lon, message: (error as Error).message });
    }
  }, []);

  const openEvidence = useCallback(() => {
    setFirstPerson(false);
    setMode("explore");
    setPanel("evidence");
    setSelectedCluster(null);
  }, []);

  const clearArea = useCallback(() => {
    waterRun.current += 1;
    setSearchArea(null);
    setSelectedCluster(null);
    setEvidenceGenus("");
    setPanel("evidence");
  }, []);

  /**
   * Open the street-level view at a point. One entry for the person chip, the
   * Stand here button and a species dot, so all three behave the same.
   *
   * This deliberately does not touch `projection`. It used to force a flat
   * map here, which made the globe turn flat after a dot click; the view the
   * reader picked must stay put until the reader changes it.
   */
  const openStreet = useCallback((lat: number, lon: number) => {
    setPerson({ lat, lon });
    setFirstPerson(true);
    setMode("explore");
    setToast(null);
  }, []);

  /** Evidence dots open the records panel and stand at the dot. */
  const selectCluster = useCallback(
    (index: number) => {
      const cluster = EVIDENCE[index];
      if (!cluster) return;
      setSelectedCluster(index);
      setPanel("evidence");
      openStreet(cluster.lat, cluster.lon);
    },
    [openStreet],
  );

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 6000);
    return () => clearTimeout(t);
  }, [toast]);

  const selectSite = useCallback(async (slug: string) => {
    setSelectedSlug(slug);
    setPanel("site");
    setLiveOpen(false);
    setMode("explore");
    setFirstPerson(false);
    setSiteLoading(true);
    setSite(null);
    setSiteResult(null);
    try {
      const [siteRes, assessRes] = await Promise.all([
        fetch(`/api/sites/${slug}`, { cache: "no-store" }),
        fetch(`/api/assess?site=${encodeURIComponent(slug)}`, { cache: "no-store" }),
      ]);
      const siteJson = await siteRes.json();
      if (!siteRes.ok) throw new Error(siteJson.error || "Site could not be loaded");
      setSite(siteJson.site as Site);
      if (assessRes.ok) setSiteResult((await assessRes.json()) as AssessmentResponse);
      else setSiteResult(null);
      if (!firstPersonRef.current) {
        setFocus({ lat: (siteJson.site as Site).lat, lon: (siteJson.site as Site).lon, zoom: 5.6, pitch: 42 });
      }
    } catch (err) {
      setToast(err instanceof Error ? err.message : "Site could not be loaded");
      setPanel(null);
    } finally {
      setSiteLoading(false);
    }
  }, []);

  // shareable ?site=slug deep links.
  const deepLink = useRef(false);
  const [urlSyncReady, setUrlSyncReady] = useState(false);
  useEffect(() => {
    if (deepLink.current || !sites.length) return;
    const slug = new URLSearchParams(window.location.search).get("site");
    deepLink.current = true;
    if (slug && sites.some((s) => s.slug === slug)) void selectSite(slug);
    setUrlSyncReady(true);
  }, [sites, selectSite]);

  useEffect(() => {
    if (!urlSyncReady) return;
    const url = new URL(window.location.href);
    if (selectedSlug) url.searchParams.set("site", selectedSlug);
    else url.searchParams.delete("site");
    window.history.replaceState(null, "", url.toString());
  }, [selectedSlug, urlSyncReady]);

  const refreshSite = useCallback(async () => {
    if (!selectedSlug) return;
    setRefreshing(true);
    try {
      const res = await fetch(`/api/assess?site=${encodeURIComponent(selectedSlug)}&t=${Date.now()}`, { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Refresh failed");
      setSiteResult(data as AssessmentResponse);
    } catch (err) {
      setToast(err instanceof Error ? err.message : "Live refresh failed");
    } finally {
      setRefreshing(false);
    }
  }, [selectedSlug]);

  useEffect(() => {
    if (panel !== "site" || !selectedSlug) return;
    const id = setInterval(() => void refreshSite(), 10 * 60 * 1000);
    return () => clearInterval(id);
  }, [panel, selectedSlug, refreshSite]);

  // --- dated Sentinel-2 true colour at the point being read ---------------
  const imageryPoint = selectedSlug && site ? { lat: site.lat, lon: site.lon } : livePoint;
  useEffect(() => {
    if (!imageryPoint) {
      setImagery(null);
      setImageryState(null);
      return;
    }
    const pad = 0.03;
    const bbox = [imageryPoint.lon - pad, imageryPoint.lat - pad, imageryPoint.lon + pad, imageryPoint.lat + pad]
      .map((n) => n.toFixed(4))
      .join(",");
    let cancelled = false;
    setImageryState({ status: "loading" });
    const load = async () => {
      try {
        const res = await fetch(`/api/sentinel/imagery?bbox=${bbox}`);
        const data = await res.json();
        if (cancelled) return;
        if (!res.ok) throw new Error(data.error || "Imagery lookup failed");
        const im = data.imagery;
        if (im?.status === "scene") {
          setImagery({
            url: im.image.url,
            bounds: im.image.bounds as Bbox,
            date: im.scene.date,
            attribution: im.image.attribution,
          });
          setImageryState({
            status: "scene",
            date: im.scene.date,
            cloudPct: im.scene.cloudPct,
            clearPct: im.scene.clearPctOverArea,
            stale: Boolean(data.freshness?.stale),
            ageDays: data.freshness?.ageDays ?? null,
            sceneId: im.scene.id,
          });
        } else {
          setImagery(null);
          setImageryState({ status: "no_scene", message: im?.message ?? "No recent clear Sentinel-2 scene for this area." });
        }
      } catch (err) {
        if (cancelled) return;
        setImagery(null);
        setImageryState({ status: "no_scene", message: err instanceof Error ? err.message : "Imagery lookup failed" });
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [imageryPoint?.lat, imageryPoint?.lon]);

  /**
   * One reader for a clicked or searched point. Bloom and weather load with it;
   * there is no second click and no AI switch.
   */
  const readPoint = useCallback((lat: number, lon: number, cell: OccurrenceCellNote | null = null) => {
    setCellNote(cell);
    setLivePoint({ lat, lon });
    setLiveOpen(true);
    setSpeciesOpen(false);
    setPanel(null);
    setMode("explore");
    setFirstPerson(false);
    setFocus({ lat, lon, zoom: Math.max(4.2, Math.min(7, camera.zoom)), pitch: 20 });
  }, [camera.zoom]);

  const pickPoint = useCallback(
    (lat: number, lon: number, _elevation: number | null, cell: OccurrenceCellNote | null) => {
      setPlacePin(null);
      readPoint(lat, lon, cell);
    },
    [readPoint],
  );

  /** A typed place is a click with a name: same panel, same automatic reads. */
  const pickPlace = useCallback(
    (place: PlaceHit) => {
      setFirstPerson(false);
      setMode("explore");
      setCellNote(null);
      setPlacePin({ lat: place.lat, lon: place.lon, label: place.label });
      setSearchArea(place.bbox ? { label: place.label, bbox: place.bbox } : null);
      setSelectedCluster(null);
      setLivePoint({ lat: place.lat, lon: place.lon });
      setLiveOpen(true);
      setPanel(null);
      setFocus({ lat: place.lat, lon: place.lon, zoom: place.zoom, pitch: 0 });
      setToast(`Flying to ${place.label}.`);
    },
    [],
  );

  const openHotspot = useCallback(
    (index: number) => {
      const spot = briefing?.spots[index];
      if (!spot) return;
      setSelectedHotspot(index);
      setSelectedCluster(null);
      setLiveOpen(false);
      setPanel("hotspot");
      setMode("explore");
      setFirstPerson(false);
      setFocus({ lat: spot.lat, lon: spot.lon, zoom: 6.2, pitch: 0 });
    },
    [briefing],
  );

  const startPerson = () => {
    setPanel(null);
    setLiveOpen(false);
    setMode("person");
    setPerson((prev) => prev ?? { lat: camera.lat, lon: camera.lon });
    setToast("Drag the person onto the map, or press “Stand here”.");
  };

  const dropPerson = () => {
    if (!person) return;
    openStreet(person.lat, person.lon);
  };

  const exitFirstPerson = () => {
    setFirstPerson(false);
    setMode("explore");
  };

  // The grid follows its own switch; the record dots follow the open panel, so
  // the two are never one layer in practice even though they share a payload.
  const nicheOverlay = useMemo(
    () =>
      nicheData
        ? {
            cells: nicheData.cells,
            records: nicheData.records,
            cellsVisible: nicheOn,
            recordsVisible: nicheOn || speciesOpen,
          }
        : null,
    [nicheData, nicheOn, speciesOpen],
  );

  const liveNow = useMemo(() => Object.values(liveness).filter((entry) => entry.state === "live").length, [liveness]);
  const checkedCount = useMemo(() => LIVE_CAMERAS.filter((item) => liveness[item.id]?.checked).length, [liveness]);
  const viewerCamera = viewerId ? CAMERA_BY_ID[viewerId] ?? null : null;
  const hotspot = selectedHotspot != null ? briefing?.spots[selectedHotspot] ?? null : null;

  const onCreated = async (created: Site) => {
    setDialog(null);
    await reloadSites();
    setToast("Site created · pending review. It starts with low model confidence until it is corroborated.");
    void selectSite(created.slug);
  };

  const toolBtn = (active: boolean) =>
    `pointer-events-auto flex h-9 items-center gap-1.5 rounded-lg border px-2.5 text-[11px] font-medium transition ${
      active ? "border-aqua/60 bg-aqua/15 text-aqua" : "border-line bg-panel/85 text-mist hover:border-aqua/40 hover:text-foam"
    }`;

  return (
    <main className="relative h-dvh w-full overflow-hidden bg-abyss">
      <MapCanvas
        sites={sites}
        selectedSlug={selectedSlug}
        mode={mode}
        focus={focus}
        person={person}
        searchPin={placePin}
        firstPerson={firstPerson}
        projection={projection}
        imagery={firstPerson ? null : imagery}
        onSelectSite={(slug) => void selectSite(slug)}
        onPickPoint={pickPoint}
        onAddPoint={(lat, lon) => {
          setMode("explore");
          setDialog({ type: "new", lat, lon });
        }}
        onPersonMove={(lat, lon) => setPerson({ lat, lon })}
        onDropPerson={dropPerson}
        onDropPersonAt={openStreet}
        onCamera={(c) => setCamera(c)}
        cameras={LIVE_CAMERAS}
        liveness={liveness}
        liveOnly={liveOnly}
        selectedCameraId={viewerId}
        evidenceVisible
        evidenceGenus={evidenceGenus}
        areaClusterIndices={areaEvidence ? areaEvidence.indices : NO_AREA_INDICES}
        selectedClusterIndex={selectedCluster}
        hotspots={briefing?.spots ?? []}
        hotspotsOn={hotspotsOn}
        storms={storms ?? []}
        stormsOn={weatherOn && layers.storms}
        stormNote={stormNote}
        stormUpdatedAt={stormUpdatedAt}
        conditions={conditions}
        windOn={weatherOn && layers.wind}
        currentsOn={weatherOn && layers.currents}
        surfaceTempOn={weatherOn && layers.surfaceTemp}
        sstHeatOn={weatherOn && layers.sstHeat}
        chlorophyllHeatOn={weatherOn && layers.chlorophyllHeat}
        suitabilityHeatOn={weatherOn && layers.suitabilityHeat}
        niche={nicheOverlay}
        bloom={null}
        onSelectCamera={(id) => {
          setViewerId(id);
          setPanel(null);
        }}
        onSelectCluster={selectCluster}
        onSelectHotspot={openHotspot}
        onWaterHere={(lat, lon) => void openWater(lat, lon)}
      />

      {/* Sentinel-2 true-colour badge, hidden on a phone so the legend can sit
          in the same corner without either one covering the other. */}
      {imageryState && !firstPerson ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-24 z-20 hidden justify-end px-3 md:bottom-20 md:flex md:pr-16">
          <div
            className="glass pointer-events-auto flex max-w-sm flex-wrap items-center gap-x-2 gap-y-0.5 rounded-full px-3 py-1.5 text-[10px] text-mist"
            title={imageryState.message ?? imageryState.sceneId ?? undefined}
          >
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-aqua" />
            {imageryState.status === "loading" ? (
              <span>Sentinel-2 · finding the newest clear scene…</span>
            ) : imageryState.status === "no_scene" ? (
              <span className="text-mist/80">No cloud-free scene here — layer off</span>
            ) : (
              <>
                <span className="text-foam">Sentinel-2</span>
                <span className="tabular">{imageryState.date}</span>
                <span className="text-mist/60">
                  {imageryState.clearPct != null ? `${imageryState.clearPct}% clear here` : `${imageryState.cloudPct ?? "?"}% cloud`}
                </span>
                {imageryState.stale ? (
                  <span className="rounded-full border border-amber/60 px-1.5 py-0.5 text-[9px] text-amber">
                    not current · {imageryState.ageDays}d old
                  </span>
                ) : null}
              </>
            )}
          </div>
        </div>
      ) : null}

      {/* The one bar: search a place, Weather, Hotspots. Nothing else. */}
      <header
        className={`pointer-events-none absolute inset-x-0 top-0 z-40 px-2 pt-2 md:px-3 md:pt-3 ${firstPerson ? "hidden" : ""}`}
      >
        <div className="pointer-events-auto mx-auto flex max-w-3xl flex-wrap items-center gap-1.5 rounded-xl border border-line/70 bg-panel/92 p-1.5 shadow-xl backdrop-blur-xl">
          <div className="hidden items-center gap-2 rounded-lg px-1 sm:flex">
            <div className="relative flex h-7 w-7 items-center justify-center rounded-full border border-aqua/50 bg-aqua/10">
              <span className="absolute h-3.5 w-3.5 rounded-full border border-aqua/70" />
              <span className="h-1.5 w-1.5 rounded-full bg-aqua" />
            </div>
            <div className="leading-none">
              <div className="text-[13px] font-semibold tracking-tight text-foam">PhycoLens</div>
              <div className="mt-0.5 text-[8px] uppercase tracking-[0.16em] text-mist/60">algae habitat map</div>
            </div>
          </div>

          <div className="order-3 w-full min-w-0 sm:order-none sm:flex-1">
            <PlaceSearchBox onPlace={pickPlace} />
          </div>

          <div className="ml-auto flex items-center gap-1.5">
            <button
              type="button"
              role="switch"
              aria-checked={weatherOn}
              onClick={() => setWeatherOn((value) => !value)}
              className={toolBtn(weatherOn)}
              title="Show live weather for the clicked point and today's weather line"
            >
              <span className={`h-1.5 w-1.5 rounded-full ${weatherOn ? "bg-[#38bdf8]" : "bg-mist/40"}`} />
              <span>Weather</span>
              <span className="tabular text-[9px] opacity-70">{weatherOn ? "on" : "off"}</span>
            </button>
            <button
              type="button"
              role="switch"
              aria-checked={hotspotsOn}
              onClick={() => setHotspotsOn((value) => !value)}
              className={toolBtn(hotspotsOn)}
              title="Show today's algal hotspots. Click an orange dot for the reason."
            >
              <span className={`h-1.5 w-1.5 rounded-full ${hotspotsOn ? "bg-[#f97316]" : "bg-mist/40"}`} />
              <span>Hotspots</span>
              {briefing?.spots?.length ? <span className="tabular text-[9px] opacity-70">{briefing.spots.length}</span> : null}
            </button>
            <button
              type="button"
              aria-pressed={speciesOpen}
              onClick={() => {
                setLiveOpen(false);
                setPanel(null);
                setSpeciesOpen((value) => !value);
              }}
              className={toolBtn(speciesOpen || nicheOn)}
              title="Open the species niche view. Its suitability layer starts off."
            >
              <span className={`h-1.5 w-1.5 rounded-full ${nicheOn ? "bg-[#c084fc]" : "bg-mist/40"}`} />
              <span>Species</span>
            </button>

            <details className="pointer-events-auto relative">
              <summary className={`${toolBtn(false)} list-none`} aria-label="More tools and links">
                ⋯
              </summary>
              <div className="glass absolute right-0 top-10 z-50 w-52 rounded-lg p-1 text-[11px]">
                <button
                  type="button"
                  onClick={() => {
                    setPanel("cameras");
                    setLiveOpen(false);
                  }}
                  className="block w-full rounded px-2 py-1.5 text-left text-mist hover:bg-line/40 hover:text-foam"
                >
                  Live cameras
                </button>
                <button
                  type="button"
                  onClick={openEvidence}
                  className="block w-full rounded px-2 py-1.5 text-left text-mist hover:bg-line/40 hover:text-foam"
                >
                  Habitat records
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMode("add");
                    setLiveOpen(false);
                    setPanel(null);
                    setToast("Tap the map where the new site is.");
                  }}
                  className="block w-full rounded px-2 py-1.5 text-left text-mist hover:bg-line/40 hover:text-foam"
                >
                  Add a site
                </button>
                <button
                  type="button"
                  onClick={startPerson}
                  className="block w-full rounded px-2 py-1.5 text-left text-mist hover:bg-line/40 hover:text-foam"
                >
                  Stand at a point
                </button>
                <button
                  type="button"
                  onClick={() => setProjection((value) => (value === "globe" ? "mercator" : "globe"))}
                  className="block w-full rounded px-2 py-1.5 text-left text-mist hover:bg-line/40 hover:text-foam"
                >
                  {projection === "globe" ? "Flat terrain view" : "Globe view"}
                </button>
                <Link href="/methodology" className="block rounded px-2 py-1.5 text-mist hover:bg-line/40 hover:text-foam">
                  Methodology & limits
                </Link>
                <Link href="/community" className="block rounded px-2 py-1.5 text-mist hover:bg-line/40 hover:text-foam">
                  Community activity
                </Link>
                <Link href="/moderation" className="block rounded px-2 py-1.5 text-mist hover:bg-line/40 hover:text-foam">
                  Moderation
                </Link>
              </div>
            </details>
          </div>
        </div>

        {weatherOn && !liveOpen && panel == null ? (
          <div className="pointer-events-auto mx-auto mt-1 max-w-3xl rounded-lg border border-line/60 bg-panel/85 px-2.5 py-1.5 text-[10px] leading-snug text-mist shadow-lg backdrop-blur">
            <span className="mr-1 font-semibold text-foam">Weather today</span>
            {briefing ? (
              <>
                {briefing.weather}{" "}
                <span className="text-mist/50">
                  · {briefing.date} · {briefing.source === "groq" ? `Groq ${briefing.model}` : "plain live readings"}
                </span>
              </>
            ) : (
              <span className="text-mist/55">Reading today&apos;s weather line…</span>
            )}
            {briefing && briefing.source !== "groq" ? (
              <span className="mt-0.5 block text-[8px] leading-snug text-amber-200/70">{briefing.note}</span>
            ) : null}
          </div>
        ) : null}

        {weatherOn ? (
          <div className="pointer-events-auto mx-auto mt-1 max-w-3xl rounded-lg border border-line/60 bg-panel/85 px-1.5 py-1 shadow-lg backdrop-blur">
            <div className="flex flex-wrap items-center gap-1">
              <span className="mr-0.5 text-[8px] uppercase tracking-[0.14em] text-mist/50">Map layers</span>
              {([
                { key: "wind", label: "Wind" },
                { key: "surfaceTemp", label: "Temp" },
                { key: "currents", label: "Currents" },
                { key: "storms", label: "Storms" },
                { key: "sstHeat", label: "SST field" },
                { key: "chlorophyllHeat", label: "Chlorophyll" },
                { key: "suitabilityHeat", label: "Suitability" },
              ] as { key: LayerKey; label: string }[]).map(({ key, label }) => {
                const on = layers[key];
                return (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={on}
                    onClick={() => toggleLayer(key)}
                    className={`rounded border px-1.5 py-0.5 text-[9px] leading-none ${
                      on ? "border-aqua/60 bg-aqua/10 text-foam" : "border-line/60 bg-deep/40 text-mist/60"
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
            <p className="mt-0.5 text-[8px] leading-snug text-mist/45">
              Wind and air temp: Open-Meteo · currents: Open-Meteo Marine · storms: NOAA NHC. Heatmaps: Open-Meteo Marine, NOAA CoastWatch and the PhycoLens field. Keyless, worldwide.
            </p>
          </div>
        ) : null}
      </header>

      {/* Plain-word dot key. Always on the map, at every width. */}
      <div className="pointer-events-none absolute bottom-16 left-2 z-20 max-w-[210px]">
        <div className="glass pointer-events-auto rounded-lg px-2 py-1.5">
          <div className="mb-1 text-[8px] uppercase tracking-[0.14em] text-mist/55">Dot key</div>
          <ul className="grid grid-cols-2 gap-x-2 gap-y-0.5 text-[9px] leading-tight text-mist/80">
            {DOT.map((entry) => (
              <li key={entry.label} className="flex items-center gap-1">
                <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: entry.color }} aria-hidden />
                {entry.label}
              </li>
            ))}
          </ul>
          <p className="mt-1 border-t border-line/50 pt-1 text-[7px] leading-snug text-mist/40">
            Imagery © Esri · Water © OpenStreetMap · Weather Open-Meteo
          </p>
        </div>
      </div>

      {/* panels */}
      {panel === "site" ? (
        <div className={PANEL}>
          {site ? (
            <SitePanel
              site={site}
              result={siteResult}
              loading={siteLoading}
              refreshing={refreshing}
              onClose={() => {
                setPanel(null);
                setSelectedSlug(null);
                setSite(null);
                setSiteResult(null);
              }}
              onRefresh={() => void refreshSite()}
              onEdit={() => setDialog({ type: "edit" })}
              onHistory={() => setDialog({ type: "history", revision: site.currentRevision })}
              onRecenter={() => setFocus({ lat: site.lat, lon: site.lon, zoom: 6.2, pitch: 50 })}
              onRated={(updated) => setSite(updated)}
              onOpenRevision={(revision) => setDialog({ type: "history", revision })}
            />
          ) : (
            <div className="flex items-center gap-2 px-4 py-5 text-[11px] text-mist">
              <span className="h-2 w-2 animate-pulse rounded-full bg-aqua" />
              {loadError ?? "Loading site…"}
            </div>
          )}
        </div>
      ) : null}

      {panel === "cameras" ? (
        <div className={PANEL}>
          <LiveCamerasPanel
            cameras={LIVE_CAMERAS}
            liveness={liveness}
            liveOnly={liveOnly}
            onToggleLiveOnly={() => setLiveOnly((value) => !value)}
            onRefresh={() => void runLiveness()}
            checking={liveChecking}
            checked={checkedCount}
            total={LIVE_CAMERAS.length}
            error={liveError}
            onSelect={(item) => {
              setViewerId(item.id);
              setPanel(null);
            }}
            onClose={() => setPanel(null)}
          />
        </div>
      ) : null}

      {panel === "water" ? (
        <div className={PANEL}>
          <WaterPanel
            state={water}
            onClose={() => setPanel(null)}
            onAssess={(lat, lon) => {
              readPoint(lat, lon);
            }}
            onFly={(lat, lon) => setFocus({ lat, lon, zoom: 9, pitch: 20 })}
          />
        </div>
      ) : null}

      {panel === "evidence" ? (
        <div className={firstPerson ? STREET_PANEL : PANEL}>
          <EvidencePanel
            selectedIndex={selectedCluster}
            onSelect={selectCluster}
            onClose={() => {
              setPanel(null);
              setSelectedCluster(null);
            }}
            colorByGenus={false}
            onToggleColors={() => undefined}
            genusFilter={evidenceGenus}
            onGenusFilter={(value) => {
              setEvidenceGenus(value);
              setSelectedCluster(null);
            }}
            area={areaEvidence}
            onClearArea={clearArea}
          />
        </div>
      ) : null}

      {panel === "hotspot" && hotspot ? (
        <div className={PANEL}>
          <div className="flex items-start justify-between gap-2 border-b border-line/80 px-4 py-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1">
                <Badge tone="amber">Algal hotspot</Badge>
                <Badge tone="neutral">{hotspot.date}</Badge>
              </div>
              <h2 className="mt-1 break-words text-sm font-semibold text-foam">{hotspot.name}</h2>
              <p className="tabular text-[10px] text-mist/60">
                {hotspot.lat.toFixed(3)}, {hotspot.lon.toFixed(3)}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setPanel(null)}
              aria-label="Close hotspot panel"
              className="shrink-0 rounded px-1.5 py-0.5 text-mist/70 hover:bg-line/40 hover:text-foam"
            >
              ✕
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
            <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-[#f97316]">
              Why algae may grow here now
            </p>
            <p className="mt-1 break-words text-[12px] leading-relaxed text-foam/90">{hotspot.why}</p>
            <dl className="mt-2 grid grid-cols-2 gap-x-2 gap-y-1 text-[10px]">
              <dt className="text-mist/60">Air temperature</dt>
              <dd className="tabular text-right text-foam">{hotspot.tempC != null ? `${hotspot.tempC.toFixed(1)} °C` : "—"}</dd>
              <dt className="text-mist/60">Rain now</dt>
              <dd className="tabular text-right text-foam">{hotspot.precipMm != null ? `${hotspot.precipMm.toFixed(1)} mm` : "—"}</dd>
              <dt className="text-mist/60">Target-genus records</dt>
              <dd className="tabular text-right text-foam">{hotspot.records.toLocaleString("en-US")}</dd>
              <dt className="text-mist/60">Stands for date</dt>
              <dd className="tabular text-right text-foam">{hotspot.date}</dd>
            </dl>
            <p className="mt-2 break-words text-[9px] leading-snug text-mist/45">
              {briefing?.note}
            </p>
            <button
              type="button"
              onClick={() => readPoint(hotspot.lat, hotspot.lon)}
              className="mt-3 w-full rounded-md border border-[#f97316]/50 bg-[#f97316]/10 px-2.5 py-2 text-[11px] font-medium text-[#ffb27a] hover:bg-[#f97316]/20"
            >
              Read this point with bloom and weather →
            </button>
          </div>
        </div>
      ) : null}

      {speciesOpen ? (
        <div className={PANEL}>
          <SpeciesNichePanel
            options={NICHE_SPECIES}
            selectedId={nicheSpeciesId}
            onSelect={(id) => {
              setNicheSpeciesId(id);
              setNicheData(null);
            }}
            layerOn={nicheOn}
            onToggleLayer={() => setNicheOn((value) => !value)}
            data={nicheData}
            loading={nicheLoading}
            error={nicheError}
            onClose={() => setSpeciesOpen(false)}
          />
        </div>
      ) : null}

      {liveOpen ? (
        <div className={PANEL}>
          <div className="min-h-0 flex-1">
            <LivePredictionsPanel
              lat={livePoint?.lat ?? camera.lat}
              lon={livePoint?.lon ?? camera.lon}
              weatherOn={weatherOn}
              cell={cellNote}
              conditions={conditions}
              conditionsState={conditionsState}
              storms={storms}
              layers={layers}
              onToggleLayer={toggleLayer}
              onClose={() => setLiveOpen(false)}
            />
          </div>
        </div>
      ) : null}

      {/* toast */}
      {toast && !firstPerson ? (
        <div className="pointer-events-none fixed inset-x-0 bottom-4 z-50 flex justify-center px-3">
          <div className="glass max-w-sm rounded-lg px-3 py-2 text-center text-[11px] text-foam shadow-xl">{toast}</div>
        </div>
      ) : null}

      {firstPerson && person ? (
        <StreetView
          lat={person.lat}
          lon={person.lon}
          panelOpen={panel != null}
          onMove={(lat, lon) => setPerson({ lat, lon })}
          onClose={exitFirstPerson}
        />
      ) : null}

      {loadError && !sites.length ? (
        <div className="fixed inset-x-3 top-24 z-40 rounded-lg border border-amber-400/40 bg-panel/95 p-3 text-[11px] leading-snug text-mist">
          {loadError}
        </div>
      ) : null}

      {viewerCamera ? (
        <CameraViewer
          camera={viewerCamera}
          status={liveness[viewerCamera.id] ?? null}
          onSelect={(item) => setViewerId(item.id)}
          onRefreshStatus={() => void refreshCamera(viewerCamera.id)}
          refreshing={cameraRefreshing}
          onClose={() => setViewerId(null)}
        />
      ) : null}

      {dialog?.type === "new" ? (
        <SiteDialog
          mode="create"
          lat={dialog.lat ?? camera.lat}
          lon={dialog.lon ?? camera.lon}
          onClose={() => setDialog(null)}
          onSaved={onCreated}
        />
      ) : null}
      {dialog?.type === "edit" && site ? (
        <SiteDialog
          mode="edit"
          site={site}
          lat={site.lat}
          lon={site.lon}
          onClose={() => setDialog(null)}
          onSaved={(updated) => {
            setDialog(null);
            setSite(updated);
            setToast(
              updated.reviewPending
                ? `Saved revision ${updated.currentRevision} · pending review`
                : `Saved revision ${updated.currentRevision}.`,
            );
            void reloadSites();
            void refreshSite();
          }}
        />
      ) : null}
      {dialog?.type === "history" && site ? (
        <HistoryDialog
          slug={site.slug}
          name={site.name}
          initialRevision={dialog.revision ?? null}
          onClose={() => setDialog(null)}
          onReverted={(updated) => {
            setDialog(null);
            setSite(updated);
            setToast(
              updated.reviewPending
                ? "Reverted. Restored as a new revision · pending review."
                : "Reverted. The old content is restored as a new revision.",
            );
            void reloadSites();
            void refreshSite();
          }}
        />
      ) : null}
    </main>
  );
}
