"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import type { MapMode, FocusTarget, ImageryOverlay } from "./MapCanvas";
import type { AssessmentResponse, EnvironmentSnapshot, Site, SiteListItem } from "@/lib/types";
import SitePanel from "./SitePanel";
import { usePredictionClick } from "./usePredictionClick";
import SiteDialog from "./SiteDialog";
import HistoryDialog from "./HistoryDialog";
import AssessmentView from "./AssessmentView";
import PlaceSearchBox from "./PlaceSearchBox";
import type { PlaceHit } from "@/lib/place-search-core";
import LiveCamerasPanel from "./LiveCamerasPanel";
import CameraViewer from "./CameraViewer";
import WaterPanel, { type WaterUiState } from "./WaterPanel";
import BloomPanel, { type BloomRange, type BloomTarget, type BloomUiState } from "./BloomPanel";
import EvidencePanel from "./EvidencePanel";
import { CAMERA_BY_ID, LIVE_CAMERAS, type CameraLiveness, type LiveCamera } from "@/lib/live-cameras";
import { waterBodyFromNominatim } from "@/lib/water-body";
import { EVIDENCE } from "@/lib/evidence";
import { BLOOM_BBOX, BLOOM_PLACE } from "@/lib/bloom";
import { haversineKm } from "@/lib/geo";
import { Badge } from "./ui";
import LivePredictionsPanel from "./LivePredictionsPanel";
import type { LiveMode } from "./LiveModeSwitch";

const MapCanvas = dynamic(() => import("./MapCanvas"), {
  ssr: false,
  loading: () => <div className="absolute inset-0 bg-abyss" />,
});

/** What the Sentinel-2 layer badge says, and why the layer may be absent. */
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
  /** Present when the reader clicked a real water polygon. */
  polygon?: AreaPolygon;
}

function isoDaysAgo(days: number): string {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}

function defaultBloomRange(): BloomRange {
  return { from: isoDaysAgo(90), to: new Date().toISOString().slice(0, 10) };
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

/**
 * One Sentinel-2 scene cannot cover a whole country or even all of Lake Erie.
 * Keep the searched area's centre and sample a ~55 km box around it; the panel
 * states this explicitly rather than pretending the full polygon was read.
 */
function sampleBloomBbox(bbox: Bbox): { bbox: Bbox; note: string } {
  const [w, s, e, n] = bbox;
  // A Sentinel-2 L2A tile is about 110 km across, but a scene boundary can cut
  // through a centre. A 0.5° box (~55 km) reliably fits inside one tile at these
  // latitudes, so the query can require full coverage without inventing data.
  const maxSpan = 0.5;
  const width = e - w;
  const height = n - s;
  const outWide = width > maxSpan;
  const outTall = height > maxSpan;
  const lonSpan = Math.min(Math.max(width, 0.02), maxSpan);
  const latSpan = Math.min(Math.max(height, 0.02), maxSpan);
  const cx = (w + e) / 2;
  const cy = (s + n) / 2;
  const sample: Bbox = [cx - lonSpan / 2, cy - latSpan / 2, cx + lonSpan / 2, cy + latSpan / 2];
  if (!outWide && !outTall) {
    return { bbox: sample, note: "full searched bounding box" };
  }
  const km = Math.round(Math.max(lonSpan * 111.32 * Math.cos((cy * Math.PI) / 180), latSpan * 110.574));
  return { bbox: sample, note: `centred sample, about ${km} km across` };
}

function bloomTargetForArea(area: SearchArea): BloomTarget {
  const sample = sampleBloomBbox(area.bbox);
  return {
    label: area.label,
    bbox: sample.bbox,
    sampleNote: sample.note,
    areaBbox: area.bbox,
    sampled: sample.note !== "full searched bounding box",
  };
}

const DEFAULT_BLOOM_TARGET: BloomTarget = {
  label: BLOOM_PLACE,
  bbox: BLOOM_BBOX,
  sampleNote: "default area — search a place to use its boundaries",
  sampled: false,
};

const NO_AREA_INDICES: number[] = [];

const PANEL =
  "fixed inset-x-0 bottom-0 z-30 flex max-h-[78dvh] flex-col overflow-hidden rounded-t-2xl border border-line bg-panel/95 shadow-[0_-20px_60px_rgba(0,0,0,0.5)] backdrop-blur-xl lg:absolute lg:inset-x-auto lg:right-3 lg:bottom-3 lg:top-20 lg:max-h-none lg:w-[440px] lg:rounded-xl";

const KINDS: { id: string; label: string; dot: string }[] = [
  { id: "data", label: "Data-derived", dot: "bg-amber" },
  { id: "editorial", label: "Editorial", dot: "bg-violet" },
  { id: "community", label: "Community", dot: "bg-sky" },
];

export default function MapApp({ initialSiteCount, dataGeneratedAt }: { initialSiteCount: number; dataGeneratedAt: string }) {
  const [sites, setSites] = useState<SiteListItem[]>([]);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [kindFilter, setKindFilter] = useState<Record<string, boolean>>({ data: true, editorial: true, community: true });
  const [genusFilter, setGenusFilter] = useState("");
  const [camera, setCamera] = useState({ lat: 18, lon: 14, zoom: 1.4, pitch: 0, bearing: 0 });

  const [mode, setMode] = useState<MapMode>("explore");
  const [focus, setFocus] = useState<FocusTarget | null>(null);
  const [panel, setPanel] = useState<"site" | "finder" | "cameras" | "water" | "bloom" | "evidence" | null>(null);

  // Curated live cameras. States start as 'checking' and are replaced chunk by
  // chunk; every chunk has a terminal state, so no spinner can run forever.
  const [liveness, setLiveness] = useState<Record<string, CameraLiveness>>({});
  const [liveChecking, setLiveChecking] = useState(false);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [liveOnly, setLiveOnly] = useState(false);
  const [camerasVisible, setCamerasVisible] = useState(true);
  const [viewerId, setViewerId] = useState<string | null>(null);
  const [cameraRefreshing, setCameraRefreshing] = useState(false);
  const cameraRefresh = useRef(false);

  const [water, setWater] = useState<WaterUiState>({ state: "idle" });
  const [bloom, setBloom] = useState<BloomUiState>({ state: "idle" });
  const [bloomVisible, setBloomVisible] = useState(true);
  const [bloomTarget, setBloomTarget] = useState<BloomTarget | null>(null);
  const [bloomRange, setBloomRange] = useState<BloomRange>(defaultBloomRange);
  const [bloomOverlayError, setBloomOverlayError] = useState<string | null>(null);
  const [searchArea, setSearchArea] = useState<SearchArea | null>(null);
  const [evidenceVisible, setEvidenceVisible] = useState(true);
  const [selectedCluster, setSelectedCluster] = useState<number | null>(null);
  const [colorByGenus, setColorByGenus] = useState(false);
  const [evidenceGenus, setEvidenceGenus] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  // A place search drops one pin and reads that point in the same panel a click
  // uses. The note is the panel's sentence when the point is an area's centre.
  const [placePin, setPlacePin] = useState<{ lat: number; lon: number; label: string } | null>(null);
  const [placeNote, setPlaceNote] = useState<string | null>(null);

  // AI mode: off by default. Off means a click never reaches Groq; the server
  // returns the deterministic template and the panel says so.
  const [aiMode, setAiMode] = useState(false);
  useEffect(() => {
    try {
      setAiMode(window.localStorage.getItem("phycolens.aiMode") === "1");
    } catch {
      /* storage can be blocked; the default stays off */
    }
  }, []);
  const toggleAiMode = () => {
    setAiMode((value) => {
      const next = !value;
      try {
        window.localStorage.setItem("phycolens.aiMode", next ? "1" : "0");
      } catch {
        /* the switch still works for this page */
      }
      return next;
    });
  };

  // Live Predictions: one three-way mode, the point it reads, and whether a
  // Groq key answered. The panel fetches /api/live and /api/predict itself.
  const [liveMode, setLiveMode] = useState<LiveMode>("predictions");
  const [liveOpen, setLiveOpen] = useState(false);
  const [livePoint, setLivePoint] = useState<{ lat: number; lon: number } | null>(null);
  const [aiAvailable, setAiAvailable] = useState<boolean | null>(null);

  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);
  const [site, setSite] = useState<Site | null>(null);
  const [siteResult, setSiteResult] = useState<AssessmentResponse | null>(null);
  const [siteLoading, setSiteLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const [finderPoint, setFinderPoint] = useState<{ lat: number; lon: number } | null>(null);
  const [finderResult, setFinderResult] = useState<AssessmentResponse | null>(null);
  const [finderLoading, setFinderLoading] = useState(false);
  const [finderError, setFinderError] = useState<string | null>(null);
  const [coordLat, setCoordLat] = useState("");
  const [coordLon, setCoordLon] = useState("");

  const [person, setPerson] = useState<{ lat: number; lon: number } | null>(null);
  const [firstPerson, setFirstPerson] = useState(false);
  const firstPersonRef = useRef(false);
  firstPersonRef.current = firstPerson;
  const [personEnv, setPersonEnv] = useState<EnvironmentSnapshot | null>(null);
  const [personEnvLoading, setPersonEnvLoading] = useState(false);
  const [personEnvError, setPersonEnvError] = useState<string | null>(null);

  const [projection, setProjection] = useState<"globe" | "mercator">("globe");
  const [imagery, setImagery] = useState<ImageryOverlay | null>(null);
  const [imageryState, setImageryState] = useState<ImageryState | null>(null);
  const [dialog, setDialog] = useState<{ type: "new" | "edit" | "history"; lat?: number; lon?: number; revision?: number | null } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const initialised = useRef(false);

  // Every harvested cluster whose actual footprint touches the searched bbox.
  // The count is deliberately not capped: this is the whole set, not a top-N.
  // A cluster whose centre is outside the area but whose measured radius still
  // reaches it is included; a cluster 33 km away with a 10 km radius is not,
  // because calling that "in Lake Erie" would be false.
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
      // The site list needs the database; a single-point prediction does not.
      // Keep this to one quiet sentence and never print a raw parse error.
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

  const runLiveness = useCallback(async () => {
    setLiveChecking(true);
    setLiveError(null);
    const pending: Record<string, CameraLiveness> = {};
    for (const camera of LIVE_CAMERAS) {
      pending[camera.id] = {
        id: camera.id,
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
          for (const camera of chunk) {
            if (!updates[camera.id]) {
              // A malformed/empty chunk must still reach a terminal state.
              updates[camera.id] = {
                id: camera.id,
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
          for (const camera of chunk) {
            updates[camera.id] = {
              id: camera.id,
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
    // One batch per page load. A manual re-check is available in the camera panel.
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
  const bloomRun = useRef(0);
  const openWater = useCallback(async (lat: number, lon: number) => {
    const run = ++waterRun.current;
    // The water panel is an orbit panel; leave the ground view first.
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
      // A water-body click is a search area too: the occurrence layer and
      // Sentinel-2 panel follow the polygon the reader actually selected.
      bloomRun.current += 1;
      setSearchArea({
        label: body.name ?? "selected water body",
        bbox: body.bbox,
        polygon: data.geojson as AreaPolygon,
      });
      setEvidenceVisible(true);
      setEvidenceGenus("");
      setColorByGenus(false);
      setSelectedCluster(null);
      setBloom({ state: "idle" });
      setBloomTarget(null);
      setBloomVisible(false);
    } catch (error) {
      if (run === waterRun.current) setWater({ state: "error", lat, lon, message: (error as Error).message });
    }
  }, []);

  const startBloom = useCallback(
    async (targetOverride?: BloomTarget, rangeOverride?: BloomRange) => {
      const run = ++bloomRun.current;
      const target = targetOverride ?? (searchArea ? bloomTargetForArea(searchArea) : DEFAULT_BLOOM_TARGET);
      const range = rangeOverride ?? bloomRange;
      setFirstPerson(false);
      setMode("explore");
      setBloomOverlayError(null);
      setBloomTarget(target);
      setBloomRange(range);
      setFocus({
        lat: (target.bbox[1] + target.bbox[3]) / 2,
        lon: (target.bbox[0] + target.bbox[2]) / 2,
        zoom: 9.4,
        pitch: 24,
        bbox: target.bbox,
      });
      setPanel("bloom");
      setBloom({ state: "loading", stage: "scene", detail: "Searching Element84 Earth Search for a clear scene in this area…" });
      try {
        const { loadBloom } = await import("@/lib/bloom-scene");
        const result = await loadBloom(
          (stage, detail) => {
            if (run === bloomRun.current) {
              setBloom({ state: "loading", stage, detail: detail ?? "Reading the scene…" });
            }
          },
          undefined,
          { bbox: target.bbox, from: range.from, to: range.to },
        );
        if (run !== bloomRun.current) return;
        const sameBox = result.bbox.every((value, index) => Math.abs(value - target.bbox[index]) < 1e-6);
        if (!sameBox) throw new Error("The scene response did not match the requested sample box. Nothing was drawn; try again.");
        setBloom({ state: "ready", result });
        setBloomVisible(true);
      } catch (error) {
        if (run === bloomRun.current) setBloom({ state: "error", message: (error as Error).message });
      }
    },
    [searchArea, bloomRange],
  );

  const openBloom = useCallback(() => {
    setFirstPerson(false);
    setMode("explore");
    setPanel("bloom");
  }, []);

  const openEvidence = useCallback(() => {
    setFirstPerson(false);
    setMode("explore");
    setPanel("evidence");
    setEvidenceVisible(true);
    setColorByGenus(false);
    setSelectedCluster(null);
  }, [searchArea]);

  const clearArea = useCallback(() => {
    bloomRun.current += 1;
    waterRun.current += 1;
    setSearchArea(null);
    setSelectedCluster(null);
    setEvidenceVisible(true);
    setColorByGenus(false);
    setEvidenceGenus("");
    setBloom({ state: "idle" });
    setBloomTarget(null);
    setBloomVisible(false);
    setPanel("evidence");
  }, []);

  /**
   * A discovery dot is a place, not just a card. Clicking one drops the camera
   * onto the cluster's exact coordinate, opens the street-level view there and
   * shows the other-country records for its genus. The evidence panel stays
   * open beside the ground view.
   */
  const selectCluster = useCallback((index: number) => {
    const cluster = EVIDENCE[index];
    if (!cluster) return;
    setEvidenceVisible(true);
    setSelectedCluster(index);
    setColorByGenus(false);
    setPanel("evidence");
    setMode("explore");
    setCoordLat(cluster.lat.toFixed(4));
    setCoordLon(cluster.lon.toFixed(4));
    setPerson({ lat: cluster.lat, lon: cluster.lon });
    setProjection("mercator"); // the street view needs the flat terrain surface
    setFirstPerson(true);
    setToast(
      `Standing at ${[cluster.region, cluster.country].filter(Boolean).join(", ") || "the cluster point"}. The panel lists the same genus from other countries.`,
    );
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 6000);
    return () => clearTimeout(t);
  }, [toast]);


  const selectSite = useCallback(
    async (slug: string) => {
      setSelectedSlug(slug);
      setPanel("site");
      setMode("explore");
      setFirstPerson(false);
      setSiteLoading(true);
      setSite(null);
      setSiteResult(null);
      try {
        const [siteRes, assessRes] = await Promise.all([fetch(`/api/sites/${slug}`, { cache: "no-store" }), fetch(`/api/assess?site=${encodeURIComponent(slug)}`, { cache: "no-store" })]);
        const siteJson = await siteRes.json();
        if (!siteRes.ok) throw new Error(siteJson.error || "Site could not be loaded");
        setSite(siteJson.site as Site);
        if (assessRes.ok) setSiteResult((await assessRes.json()) as AssessmentResponse);
        else setSiteResult(null);
        // Don't hijack the camera if the reader has walked into the ground view.
        if (!firstPersonRef.current) {
          setFocus({ lat: (siteJson.site as Site).lat, lon: (siteJson.site as Site).lon, zoom: 5.6, pitch: 42 });
        }
      } catch (err) {
        setToast(err instanceof Error ? err.message : "Site could not be loaded");
        // A hidden or removed site should close the panel, not hang on "Loading".
        setPanel(null);
      } finally {
        setSiteLoading(false);
      }
    },
    [],
  );

  // shareable ?site=slug deep links. The URL-sync effect waits until the deep
  // link has been read, otherwise it would erase the parameter on first render.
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

  // --- keyless Sentinel-2 true colour over the searched area ---------------
  // Every site or picked point becomes a ~3 km box; the newest Sentinel-2 scene
  // that is actually clear over that box is rendered server-side and pinned to
  // the map. "No clear scene" turns the layer off instead of showing old pixels.
  const imageryPoint = selectedSlug && site ? { lat: site.lat, lon: site.lon } : finderPoint;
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
            bounds: im.image.bounds as [number, number, number, number],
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

  const runPointAssessment = useCallback(async (lat: number, lon: number, elevation: number | null) => {
    setFinderPoint({ lat, lon });
    setPanel("finder");
    setFinderLoading(true);
    setFinderError(null);
    setFinderResult(null);
    try {
      const url = `/api/assess?lat=${lat}&lon=${lon}${elevation != null ? `&elevation=${Math.round(elevation)}` : ""}`;
      const res = await fetch(url, { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Assessment failed");
      setFinderResult(data as AssessmentResponse);
    } catch (err) {
      setFinderError(err instanceof Error ? err.message : "Assessment failed");
    } finally {
      setFinderLoading(false);
    }
  }, []);

  const prediction = usePredictionClick({
    aiMode,
    onFlyTo: (lat, lon) => setFocus({ lat, lon, zoom: 6.2, pitch: 50 }),
  });

  /**
   * The headline: a click on the globe takes the reader there in person.
   * It starts the readout for the point at the same time, so the written answer
   * and the ground view describe the same coordinate.
   */
  const travelTo = useCallback(
    (lat: number, lon: number) => {
      setCoordLat(lat.toFixed(4));
      setCoordLon(lon.toFixed(4));
      setPerson({ lat, lon });
      setProjection("mercator"); // raster terrain is only available flat
      setMode("explore");
      setPanel(null);
      setFirstPerson(true);
      setPlacePin(null);
      setPlaceNote(null);
      void prediction.at(lat, lon);
      setToast("Standing at this point. Drag to look, W/S to walk, or press Back to globe.");
    },
    [prediction.at],
  );

  const pickPoint = useCallback(
    (lat: number, lon: number, _elevation: number | null) => {
      setCoordLat(lat.toFixed(4));
      setCoordLon(lon.toFixed(4));
      setLivePoint({ lat, lon });
      // One click, one panel: the prediction panel. The old strain finder stays
      // available only from typed coordinates, so two panels never both show a
      // /10 for the same click.
      setPanel(null);
      // A click on the map clears any search pin: the pin belongs to the last search.
      setPlacePin(null);
      setPlaceNote(null);
      if (liveOpen) prediction.close();
      else void prediction.at(lat, lon);
      setFocus({ lat, lon, zoom: Math.max(4.2, Math.min(7, camera.zoom)), pitch: 35 });
    },
    [camera.zoom, liveOpen, prediction.at, prediction.close],
  );

  /** Open the Live Predictions panel for the last point the reader clicked. */
  const openLivePredictions = useCallback(() => {
    const point =
      livePoint ??
      (prediction.state.state === "idle"
        ? { lat: camera.lat, lon: camera.lon }
        : { lat: prediction.state.lat, lon: prediction.state.lon });
    setLivePoint(point);
    setFirstPerson(false);
    setMode("explore");
    setPanel(null);
    prediction.close();
    setLiveOpen(true);
  }, [livePoint, prediction.state, prediction.close, camera.lat, camera.lon]);

  /**
   * A typed place is a click with a name. The map flies there, a pin marks the
   * spot, and the same /api/predict call the map click makes fills the same
   * panel. A ZIP or a town is an area, so the panel says the score is for its
   * centre (placeNote); an address is a point.
   */
  const pickPlace = useCallback(
    (place: PlaceHit) => {
      setSearchOpen(false);
      setFirstPerson(false);
      setMode("explore");
      setPanel(null);
      setCoordLat(place.lat.toFixed(4));
      setCoordLon(place.lon.toFixed(4));
      setPlacePin({ lat: place.lat, lon: place.lon, label: place.label });
      setPlaceNote(place.centreNote);
      if (place.bbox) {
        // Keep the searched area for the occurrence layer, as the old search did.
        setSearchArea({ label: place.label, bbox: place.bbox });
        setBloom({ state: "idle" });
        setBloomTarget(null);
        setBloomVisible(false);
      } else {
        // A point or a ZIP centre has no box of its own: drop the last searched
        // area, so the area card never names a different place than the pin.
        setSearchArea(null);
        setBloom({ state: "idle" });
        setBloomTarget(null);
        setBloomVisible(false);
      }
      setLivePoint({ lat: place.lat, lon: place.lon });
      setFocus({ lat: place.lat, lon: place.lon, zoom: place.zoom, pitch: 0 });
      // Same panel a click fills. When the Live Predictions panel is open, a
      // click closes it and leaves the point for the next open; do the same here
      // so the two ways of choosing a point never disagree.
      if (liveOpen) prediction.close();
      else void prediction.at(place.lat, place.lon);
      setToast(`Flying to ${place.label}.`);
    },
    [liveOpen, prediction.at, prediction.close],
  );

  const assessTyped = useCallback(() => {
    const lat = Number(coordLat);
    const lon = Number(coordLon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 85 || Math.abs(lon) > 180) {
      setFinderError("Enter a latitude within ±85 and a longitude within ±180.");
      return;
    }
    setPanel("finder");
    void runPointAssessment(lat, lon, null);
    setFocus({ lat, lon, zoom: 5, pitch: 35 });
  }, [coordLat, coordLon, runPointAssessment]);

  // person-mode environment
  useEffect(() => {
    if (!firstPerson || !person) return;
    const lat = Math.round(person.lat * 100) / 100;
    const lon = Math.round(person.lon * 100) / 100;
    let cancelled = false;
    setPersonEnvLoading(true);
    const load = async () => {
      try {
        const res = await fetch(`/api/environment?lat=${lat}&lon=${lon}&t=${Date.now()}`, { cache: "no-store" });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "No live data");
        if (!cancelled) {
          setPersonEnv(data.environment as EnvironmentSnapshot);
          setPersonEnvError(null);
        }
      } catch (err) {
        if (!cancelled) setPersonEnvError(err instanceof Error ? err.message : "No live data");
      } finally {
        if (!cancelled) setPersonEnvLoading(false);
      }
    };
    void load();
    const id = setInterval(load, 10 * 60 * 1000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [firstPerson, person?.lat, person?.lon]);

  const startPerson = () => {
    setPanel(null);
    setMode("person");
    setFirstPerson(false);
    setPerson((prev) => prev ?? { lat: camera.lat, lon: camera.lon });
    setToast("Drag the pin anywhere on the globe, then press “Stand here”.");
  };

  const dropPerson = () => {
    if (!person) return;
    // Ground level needs raster terrain, which is only enabled in flat mode.
    setProjection("mercator");
    setFirstPerson(true);
    setPanel(null);
    setMode("explore");
  };

  const exitFirstPerson = () => {
    setFirstPerson(false);
    setMode("explore");
    setProjection("globe");
    setFocus({ lat: person?.lat ?? camera.lat, lon: person?.lon ?? camera.lon, zoom: 1.9, pitch: 0 });
  };

  const filtered = useMemo(
    () => sites.filter((s) => kindFilter[s.kind] !== false && (!genusFilter || s.primaryGenus === genusFilter)),
    [sites, kindFilter, genusFilter],
  );

  const genusOptions = useMemo(() => Array.from(new Set(sites.map((s) => s.primaryGenus).filter(Boolean))).sort() as string[], [sites]);

  const topSites = useMemo(() => [...sites].sort((a, b) => b.confidence.overall - a.confidence.overall).slice(0, 7), [sites]);

  const liveNow = useMemo(
    () => Object.values(liveness).filter((entry) => entry.state === "live").length,
    [liveness],
  );
  const checkedCount = useMemo(
    () => LIVE_CAMERAS.filter((camera) => liveness[camera.id]?.checked).length,
    [liveness],
  );
  const viewerCamera = viewerId ? CAMERA_BY_ID[viewerId] ?? null : null;
  const bloomOverlay = useMemo(
    () =>
      bloom.state === "ready"
        ? { dataUrl: bloom.result.imageDataUrl, bbox: bloom.result.bbox, visible: bloomVisible }
        : null,
    [bloom, bloomVisible],
  );

  const onCreated = async (created: Site) => {
    setDialog(null);
    await reloadSites();
    setToast("Site created · pending review. It starts with low model confidence until it is corroborated.");
    void selectSite(created.slug);
  };

  const toolBtn = (active: boolean) =>
    `pointer-events-auto flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition ${
      active ? "border-aqua/60 bg-aqua/15 text-aqua" : "border-line bg-panel/85 text-mist hover:border-aqua/40 hover:text-foam"
    }`;

  return (
    <main className="relative h-dvh w-full overflow-hidden bg-abyss">
      <MapCanvas
        sites={filtered}
        selectedSlug={selectedSlug}
        mode={mode}
        focus={focus}
        person={person}
        searchPin={placePin}
        firstPerson={firstPerson}
        projection={projection}
        imagery={firstPerson ? null : imagery}
        personEnvironment={personEnv}
        personEnvLoading={personEnvLoading}
        personEnvError={personEnvError}
        onSelectSite={(slug) => void selectSite(slug)}
        onPickPoint={pickPoint}
        onAddPoint={(lat, lon) => {
          setMode("explore");
          setDialog({ type: "new", lat, lon });
        }}
        onPersonMove={(lat, lon) => setPerson({ lat, lon })}
        onDropPerson={dropPerson}
        onExitFirstPerson={exitFirstPerson}
        onCamera={(c) => setCamera(c)}
        cameras={LIVE_CAMERAS}
        liveness={liveness}
        camerasVisible={camerasVisible}
        liveOnly={liveOnly}
        selectedCameraId={viewerId}
        evidenceVisible={evidenceVisible}
        evidenceGenus={evidenceGenus}
        areaClusterIndices={areaEvidence ? areaEvidence.indices : NO_AREA_INDICES}
        selectedClusterIndex={selectedCluster}
        colorByGenus={colorByGenus && evidenceVisible}
        bloom={bloomOverlay}
        onBloomError={setBloomOverlayError}
        onSelectCamera={(id) => {
          setViewerId(id);
          setPanel(null);
        }}
        onSelectCluster={(index) => {
          // A marker click is a jump to a place, not another point readout.
          prediction.close();
          selectCluster(index);
        }}
        onTravel={travelTo}
        onWaterHere={(lat, lon) => void openWater(lat, lon)}
      />

      {/* Sentinel-2 true-colour badge: the acquisition date is always on screen
          when the layer is, and its absence is explained rather than hidden. */}
      {imageryState && !firstPerson ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-24 z-20 flex justify-center px-3 md:bottom-4 md:justify-end md:pr-16">
          <div
            className="glass pointer-events-auto flex max-w-[92vw] flex-wrap items-center gap-x-2 gap-y-0.5 rounded-full px-3 py-1.5 text-[10px] text-mist md:max-w-sm"
            title={imageryState.message ?? imageryState.sceneId ?? undefined}
          >
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-aqua" />
            {imageryState.status === "loading" ? (
              <span>Sentinel-2 true colour · finding the newest clear scene…</span>
            ) : imageryState.status === "no_scene" ? (
              <span className="text-mist/80">No cloud-free Sentinel-2 scene here — layer off</span>
            ) : (
              <>
                <span className="text-foam">Sentinel-2 true colour</span>
                <span className="tabular">{imageryState.date}</span>
                <span className="text-mist/60">{imageryState.clearPct != null ? `${imageryState.clearPct}% clear here` : `${imageryState.cloudPct ?? "?"}% cloud`}</span>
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

      {/* header */}
      <header className="pointer-events-none absolute inset-x-0 top-0 z-40 flex items-start gap-2 px-2 pt-2 md:px-4 md:pt-3">
        <div className="glass pointer-events-auto flex items-center gap-2 rounded-xl px-2.5 py-1.5">
          <div className="relative flex h-7 w-7 items-center justify-center rounded-full border border-aqua/50 bg-aqua/10">
            <span className="absolute h-3.5 w-3.5 rounded-full border border-aqua/70" />
            <span className="h-1.5 w-1.5 rounded-full bg-aqua" />
          </div>
          <div className="leading-none">
            <div className="text-[13px] font-semibold tracking-tight text-foam">PhycoLens</div>
            <div className="mt-0.5 hidden text-[9px] uppercase tracking-[0.18em] text-mist/60 sm:block">Microalgae habitat lens</div>
          </div>
        </div>

        <div className="glass pointer-events-auto hidden items-center gap-3 rounded-xl px-3 py-1.5 min-[1400px]:flex">
          <div>
            <div className="tabular text-[11px] text-foam">{filtered.length}</div>
            <div className="text-[8px] uppercase tracking-wider text-mist/60">sites</div>
          </div>
          <div className="h-5 w-px bg-line/70" />
          <div>
            <div className="tabular text-[11px] text-foam">{(meta?.records ?? 0).toLocaleString()}</div>
            <div className="text-[8px] uppercase tracking-wider text-mist/60">mapped records</div>
          </div>
          <div className="h-5 w-px bg-line/70" />
          <div>
            <div className="tabular text-[11px] text-foam">{meta?.communitySites ?? 0}</div>
            <div className="text-[8px] uppercase tracking-wider text-mist/60">community</div>
          </div>
        </div>

        <div className="ml-auto flex flex-wrap items-center justify-end gap-1.5">
          <button
            type="button"
            className={`${toolBtn(searchOpen)} lg:hidden`}
            onClick={() => setSearchOpen((value) => !value)}
            aria-label="Search places"
            aria-expanded={searchOpen}
          >
            ⌕
          </button>
          <button
            type="button"
            role="switch"
            aria-checked={aiMode}
            className={toolBtn(aiMode)}
            onClick={toggleAiMode}
            title={
              aiMode
                ? "AI mode is on: the readout is written by Groq from final numbers"
                : "AI mode is off: no Groq request is made; the readout is the deterministic template"
            }
          >
            <span className={`h-1.5 w-1.5 rounded-full ${aiMode ? "bg-aqua shadow-[0_0_6px_rgba(53,224,196,0.9)]" : "bg-mist/40"}`} />
            <span className="hidden sm:inline">{aiAvailable === false ? "AI unavailable" : "AI mode"}</span>
            <span className="sm:hidden">AI</span>
            <span className="tabular text-[9px] opacity-70">{aiAvailable === false ? "—" : aiMode ? "on" : "off"}</span>
          </button>
          <button
            type="button"
            className={toolBtn(mode === "find")}
            onClick={() => {
              setMode("find");
              setPanel("finder");
              setFinderError(null);
              setToast("Tap the globe to rate a point, or type coordinates.");
            }}
          >
            <span className="h-1.5 w-1.5 rounded-full bg-aqua" />
            <span className="hidden xl:inline">Finder</span>
          </button>
          <button type="button" className={toolBtn(mode === "person" || firstPerson)} onClick={startPerson}>
            <span className="h-1.5 w-1.5 rounded-full bg-sky" />
            <span className="hidden xl:inline">Stand here</span>
            <span className="xl:hidden">Stand</span>
          </button>
          <button
            type="button"
            className={`${toolBtn(mode === "add")} hidden sm:flex`}
            onClick={() => {
              setMode("add");
              setToast("Tap the globe where the new site is.");
            }}
          >
            <span className="text-sm leading-none">+</span>
            <span className="hidden xl:inline">Add site</span>
          </button>
          <button
            type="button"
            className={`${toolBtn(false)} hidden sm:flex`}
            onClick={() => setProjection((p) => (p === "globe" ? "mercator" : "globe"))}
            title={projection === "globe" ? "Switch to flat terrain view (3D relief)" : "Switch to globe view"}
          >
            {projection === "globe" ? "◍" : "▭"}
            <span className="hidden xl:inline">{projection === "globe" ? "Globe" : "Terrain"}</span>
          </button>
          <button
            type="button"
            className={`${toolBtn(panel === "bloom")} hidden lg:flex`}
            onClick={openBloom}
            title="Bloom evidence: read a Sentinel-2 scene for the area you searched"
          >
            <span className="h-1.5 w-1.5 rounded-full bg-amber" />
            <span>Bloom</span>
          </button>
          <button
            type="button"
            className={`${toolBtn(panel === "evidence")} hidden lg:flex`}
            onClick={openEvidence}
            title="Occurrence evidence: every habitat cluster from real records"
          >
            <span className="h-1.5 w-1.5 rounded-full bg-sky" />
            <span>Evidence</span>
          </button>
          <button
            type="button"
            className={`${toolBtn(liveOpen)} hidden lg:flex`}
            onClick={openLivePredictions}
            title="Live Predictions: current weather, blooms, newest records and the /10 score"
          >
            <span className="h-1.5 w-1.5 rounded-full bg-aqua" />
            <span className="whitespace-nowrap">Live Predictions</span>
          </button>
          <details className="pointer-events-auto relative">
            <summary className={`${toolBtn(false)} list-none`} aria-label="More links">
              ⋯
            </summary>
            <div className="glass absolute right-0 top-9 z-50 w-48 rounded-lg p-1 text-[11px]">
              <button
                type="button"
                onClick={() => {
                  setMode("add");
                  setToast("Tap the globe where the new site is.");
                }}
                className="block w-full rounded px-2 py-1.5 text-left text-mist hover:bg-line/40 hover:text-foam sm:hidden"
              >
                Add site
              </button>
              <button
                type="button"
                onClick={() => setProjection((p) => (p === "globe" ? "mercator" : "globe"))}
                className="block w-full rounded px-2 py-1.5 text-left text-mist hover:bg-line/40 hover:text-foam sm:hidden"
              >
                {projection === "globe" ? "Switch to terrain" : "Switch to globe"}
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
      </header>

      {searchOpen ? (
        <div className="absolute left-2 right-14 top-[52px] z-50 rounded-xl border border-line-bright bg-panel/95 p-2 shadow-2xl backdrop-blur-xl lg:hidden">
          <div className="mb-1 flex items-center justify-between">
            <span className="text-[9px] uppercase tracking-[0.16em] text-mist/60">Find a place</span>
            <button type="button" onClick={() => setSearchOpen(false)} aria-label="Close search" className="px-1 text-mist/70 hover:text-foam">
              ✕
            </button>
          </div>
          <PlaceSearchBox onPlace={pickPlace} autoFocus />
        </div>
      ) : null}

      {/* mobile filters */}
      <div
        className={`absolute inset-x-0 top-[52px] z-20 flex gap-1.5 overflow-x-auto px-2 pb-1 lg:hidden ${firstPerson ? "hidden" : ""}`}
      >
        {searchArea && areaEvidence ? (
          <button
            type="button"
            onClick={areaEvidence.indices.length ? openEvidence : clearArea}
            className="shrink-0 rounded-full border border-[#3ef08a]/40 bg-[#3ef08a]/15 px-2.5 py-1 text-[10px] font-medium text-[#8affc0] backdrop-blur"
          >
            ● {areaEvidence.indices.length} in {searchArea.label.split(",")[0]}
          </button>
        ) : (
          <button
            type="button"
            onClick={openEvidence}
            className="shrink-0 rounded-full border border-sky/40 bg-sky/10 px-2.5 py-1 text-[10px] font-medium text-sky backdrop-blur"
          >
            ◍ {EVIDENCE.length} habitats
          </button>
        )}
        <button
          type="button"
          onClick={openLivePredictions}
          className={`shrink-0 rounded-full border px-2.5 py-1 text-[10px] font-medium backdrop-blur ${
            liveOpen ? "border-aqua/60 bg-aqua/15 text-aqua" : "border-line/60 bg-panel/60 text-mist/80"
          }`}
        >
          Live Predictions
        </button>
        {KINDS.map((k) => (
          <button
            key={k.id}
            type="button"
            onClick={() => setKindFilter((prev) => ({ ...prev, [k.id]: !prev[k.id] }))}
            className={`shrink-0 rounded-full border px-2.5 py-1 text-[10px] backdrop-blur ${
              kindFilter[k.id] ? "border-line-bright bg-panel/90 text-foam" : "border-line/60 bg-panel/60 text-mist/50"
            }`}
          >
            <span className={`mr-1 inline-block h-1.5 w-1.5 rounded-full ${k.dot}`} />
            {k.label}
          </button>
        ))}
        <button
          type="button"
          onClick={() => setLiveOnly((value) => !value)}
          aria-pressed={liveOnly}
          className={`shrink-0 rounded-full border px-2.5 py-1 text-[10px] backdrop-blur ${
            liveOnly ? "border-aqua/60 bg-aqua/15 text-aqua" : "border-line/60 bg-panel/60 text-mist/70"
          }`}
        >
          ● LIVE only · {liveNow}/{LIVE_CAMERAS.length}
        </button>
        <button
          type="button"
          onClick={() => {
            setPanel("cameras");
            setEvidenceVisible(false);
          }}
          className="shrink-0 rounded-full border border-line/60 bg-panel/60 px-2.5 py-1 text-[10px] text-mist/80 backdrop-blur"
        >
          Cameras
        </button>
        <button
          type="button"
          onClick={openBloom}
          className="shrink-0 rounded-full border border-line/60 bg-panel/60 px-2.5 py-1 text-[10px] text-mist/80 backdrop-blur"
        >
          Bloom
        </button>
        <button
          type="button"
          onClick={openEvidence}
          className="shrink-0 rounded-full border border-line/60 bg-panel/60 px-2.5 py-1 text-[10px] text-mist/80 backdrop-blur"
        >
          Evidence
        </button>
      </div>

      {/* desktop sidebar */}
      <aside
        className={`absolute left-3 top-[74px] z-20 max-h-[calc(100dvh-88px)] w-[248px] flex-col gap-2 overflow-y-auto pb-3 ${firstPerson ? "hidden" : "hidden lg:flex"}`}
      >
        <div className="glass rounded-xl p-2">
          <PlaceSearchBox onPlace={pickPlace} />
        </div>

        {searchArea && areaEvidence ? (
          <div className="glass rounded-xl border border-[#3ef08a]/25 p-2.5">
            <div className="flex items-center gap-1.5 text-[9px] uppercase tracking-[0.14em] text-[#8affc0]">
              <span className="h-1.5 w-1.5 rounded-full bg-[#3ef08a] shadow-[0_0_8px_rgba(62,240,138,0.8)]" />
              Area evidence
            </div>
            <div className="mt-0.5 truncate text-[10px] text-foam">{searchArea.label}</div>
            <div className="text-[9px] text-mist/60">
              {areaEvidence.indices.length === 0
                ? `No cluster footprint touches this ${areaEvidence.approximate ? "search box" : "area"} · nearest ${areaEvidence.nearestKm != null ? Math.round(areaEvidence.nearestKm).toLocaleString() : "—"} km`
                : areaEvidence.indices.length === 1
                  ? `1 occurrence habitat touching this ${areaEvidence.approximate ? "search box" : "area"}`
                  : `All ${areaEvidence.indices.length} occurrence habitats touching this ${areaEvidence.approximate ? "search box" : "area"}`}
            </div>
            <button
              type="button"
              onClick={areaEvidence.indices.length ? openEvidence : clearArea}
              className="mt-1.5 w-full rounded border border-[#3ef08a]/30 bg-[#3ef08a]/10 px-2 py-1 text-left text-[10px] text-[#8affc0] hover:bg-[#3ef08a]/15"
            >
              {areaEvidence.indices.length
                ? areaEvidence.indices.length === 1
                  ? "Open the habitat →"
                  : `Open all ${areaEvidence.indices.length} →`
                : `Show all ${EVIDENCE.length} evidence →`}
            </button>
          </div>
        ) : null}

        <div className="glass rounded-xl border border-sky/20 p-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="text-[9px] uppercase tracking-[0.14em] text-sky/80">Where algae thrives</div>
            <span className="h-1.5 w-1.5 rounded-full bg-sky shadow-[0_0_8px_rgba(125,211,252,0.7)]" />
          </div>
          <div className="mt-0.5 text-[10px] text-foam">Occurrence evidence is the primary layer</div>
          <div className="text-[9px] text-mist/60">{EVIDENCE.length} GBIF + OBIS clusters · record evidence, not a score</div>
          <button
            type="button"
            onClick={openEvidence}
            className="mt-1.5 w-full rounded border border-sky/30 bg-sky/10 px-2 py-1 text-left text-[10px] text-sky hover:bg-sky/15"
          >
            Open occurrence evidence →
          </button>
        </div>

        <div className="glass rounded-xl p-3">
          <div className="mb-2 text-[10px] uppercase tracking-[0.16em] text-mist/60">Layers</div>
          <div className="space-y-1">
            {KINDS.map((k) => (
              <button
                key={k.id}
                type="button"
                onClick={() => setKindFilter((prev) => ({ ...prev, [k.id]: !prev[k.id] }))}
                className={`flex w-full items-center justify-between rounded-md px-2 py-1 text-[11px] ${
                  kindFilter[k.id] ? "bg-line/30 text-foam" : "text-mist/45"
                }`}
              >
                <span className="flex items-center gap-1.5">
                  <span className={`h-1.5 w-1.5 rounded-full ${k.dot}`} />
                  {k.label}
                </span>
                <span className="tabular text-[10px] text-mist/50">
                  {sites.filter((s) => s.kind === k.id).length}
                </span>
              </button>
            ))}
          </div>
          <div className="mt-2">
            <label className="mb-1 block text-[10px] uppercase tracking-[0.16em] text-mist/60" htmlFor="genus-filter">
              Primary genus
            </label>
            <select
              id="genus-filter"
              value={genusFilter}
              onChange={(e) => setGenusFilter(e.target.value)}
              className="w-full rounded border border-line bg-panel px-2 py-1 text-[10px] text-foam"
            >
              <option value="">all genera</option>
              {genusOptions.map((g) => (
                <option key={g} value={g}>
                  {g}
                </option>
              ))}
            </select>
          </div>

          <div className="mt-3 border-t border-line/60 pt-2">
            <div className="mb-1 flex items-center justify-between gap-2">
              <span className="text-[10px] uppercase tracking-[0.16em] text-mist/60">Live cameras</span>
              <span className="tabular text-[10px] text-aqua">
                {liveNow}/{LIVE_CAMERAS.length}
              </span>
            </div>
            <div className="space-y-1">
              <button
                type="button"
                onClick={() => setCamerasVisible((value) => !value)}
                className={`flex w-full items-center justify-between rounded-md px-2 py-1 text-[10px] ${camerasVisible ? "bg-line/30 text-foam" : "text-mist/45"}`}
              >
                <span>Camera pins</span>
                <span className="text-[9px] text-mist/50">{camerasVisible ? "shown" : "hidden"}</span>
              </button>
              <button
                type="button"
                onClick={() => setLiveOnly((value) => !value)}
                aria-pressed={liveOnly}
                className={`flex w-full items-center justify-between rounded-md px-2 py-1 text-[10px] ${liveOnly ? "bg-aqua/15 text-aqua" : "text-mist/70"}`}
              >
                <span>Live only</span>
                <span className="text-[9px] text-mist/50">{liveOnly ? "on" : "off"}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setPanel("cameras");
                  setEvidenceVisible(false);
                }}
                className="w-full rounded-md px-2 py-1 text-left text-[10px] text-mist/70 hover:bg-line/30 hover:text-foam"
              >
                Open camera list →
              </button>
            </div>
            <p className="mt-1 text-[9px] leading-snug text-mist/40">
              {liveChecking
                ? `Checking ${checkedCount}/${LIVE_CAMERAS.length} feeds…`
                : liveError
                  ? "Some feeds could not be checked — open the panel for details."
                  : `${liveNow} live · ${checkedCount} checked · snapshots are stills`}
            </p>
          </div>

          <div className="mt-2 space-y-1 border-t border-line/60 pt-2">
            <button
              type="button"
              onClick={openBloom}
              className="flex w-full items-center justify-between rounded-md bg-amber/10 px-2 py-1 text-[10px] text-amber hover:bg-amber/15"
            >
              <span>Bloom evidence</span>
              <span className="text-[9px] opacity-70">{bloom.state === "ready" ? "loaded" : "area + dates"} →</span>
            </button>
            <button
              type="button"
              onClick={openEvidence}
              className="flex w-full items-center justify-between rounded-md bg-sky/10 px-2 py-1 text-[10px] text-sky hover:bg-sky/15"
            >
              <span>Occurrence evidence</span>
              <span className="text-[9px] opacity-70">real records →</span>
            </button>
            {bloom.state === "ready" ? (
              <button
                type="button"
                onClick={() => setBloomVisible((value) => !value)}
                className="w-full rounded-md px-2 py-1 text-left text-[10px] text-mist/60 hover:bg-line/30 hover:text-foam"
              >
                {bloomVisible ? "Hide bloom overlay" : "Show bloom overlay"}
              </button>
            ) : null}
          </div>
        </div>

        <div className="glass max-h-[42vh] overflow-y-auto rounded-xl p-2">
          <div className="px-1 pb-1 text-[10px] uppercase tracking-[0.16em] text-mist/60">Scored sites · confidence</div>
          {topSites.map((s) => (
            <button
              key={s.slug}
              type="button"
              onClick={() => void selectSite(s.slug)}
              className={`flex w-full items-center gap-2 rounded-md px-1.5 py-1.5 text-left transition hover:bg-line/30 ${
                selectedSlug === s.slug ? "bg-line/40" : ""
              }`}
            >
              <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${s.kind === "editorial" ? "bg-violet" : s.kind === "community" ? "bg-sky" : "bg-amber"}`} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[10px] text-mist">{s.name}</span>
                <span className="block text-[8px] text-mist/45">
                  {s.records.toLocaleString()} records · {s.primaryGenus ?? "genus not reported"}
                </span>
              </span>
              <span className="tabular shrink-0 text-right text-[10px] text-aqua" title="model + community confidence, not the /10 thrive score">
                {s.confidence.overall}
                <span className="block text-[7px] uppercase tracking-wider text-mist/40">conf.</span>
                <span className="block text-[7px] tracking-wide text-mist/35">open /10</span>
              </span>
            </button>
          ))}
        </div>

        <div className="glass rounded-xl p-2.5 text-[9px] leading-relaxed text-mist/50">
          <div className="mb-1 flex items-center gap-1.5 text-mist/70">
            <Badge tone="aqua">real data</Badge>
            <span>{(meta?.evidenceRecords ?? 0).toLocaleString()} GBIF/OBIS records in the evidence index</span>
          </div>
          Imagery © Esri, Maxar, Earthstar Geographics · Sentinel-2 Copernicus (ESA) via Element 84 Earth Search, keyless · Elevation AWS Terrain Tiles · Weather Open-Meteo (CC BY 4.0) · Occurrences GBIF & OBIS.
          <div className="mt-1">Data generated {new Date(dataGeneratedAt).toISOString().slice(0, 10)}.</div>
        </div>
      </aside>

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
            onSelect={(camera) => {
              setViewerId(camera.id);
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
            onAssess={(lat, lon) => void runPointAssessment(lat, lon, null)}
            onFly={(lat, lon) => setFocus({ lat, lon, zoom: 9, pitch: 20 })}
          />
        </div>
      ) : null}

      {panel === "bloom" ? (
        <div className={PANEL}>
          <BloomPanel
            state={bloom}
            target={bloomTarget ?? (searchArea ? bloomTargetForArea(searchArea) : DEFAULT_BLOOM_TARGET)}
            range={bloomRange}
            visible={bloomVisible}
            overlayError={bloomOverlayError}
            onRun={(from, to) => {
              const target = bloomTarget ?? (searchArea ? bloomTargetForArea(searchArea) : DEFAULT_BLOOM_TARGET);
              setBloomRange({ from, to });
              void startBloom(target, { from, to });
            }}
            onClose={() => setPanel(null)}
            onRetry={() => void startBloom(bloomTarget ?? undefined, bloomRange)}
            onCancel={() => {
              bloomRun.current += 1;
              setBloom({ state: "idle" });
              setPanel(null);
            }}
            onToggleVisible={() => setBloomVisible((value) => !value)}
          />
        </div>
      ) : null}

      {panel === "evidence" ? (
        <div className={PANEL}>
          <EvidencePanel
            selectedIndex={selectedCluster}
            onSelect={selectCluster}
            onClose={() => {
              setPanel(null);
              setEvidenceVisible(false);
              setSelectedCluster(null);
            }}
            colorByGenus={colorByGenus}
            onToggleColors={() => setColorByGenus((value) => !value)}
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

      {panel === "finder" ? (
        <div className={PANEL}>
          <div className="flex items-start justify-between border-b border-line/80 px-4 py-3">
            <div>
              <h2 className="text-sm font-semibold text-foam">Strain finder</h2>
              <p className="text-[10px] text-mist/60">Rate any point on Earth from real inputs. Deterministic, no API key.</p>
            </div>
            <button type="button" onClick={() => setPanel(null)} aria-label="Close" className="rounded p-1 text-mist hover:bg-line/40 hover:text-foam">
              ✕
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            <div className="border-b border-line/70 px-4 py-3">
              <div className="flex items-end gap-1.5">
                <div className="flex-1">
                  <label className="mb-1 block text-[9px] uppercase tracking-wider text-mist/60" htmlFor="finder-lat">
                    Latitude
                  </label>
                  <input id="finder-lat" value={coordLat} onChange={(e) => setCoordLat(e.target.value)} placeholder="-2.409" inputMode="decimal" className="tabular w-full rounded border border-line bg-panel px-2 py-1 text-[11px] text-foam" />
                </div>
                <div className="flex-1">
                  <label className="mb-1 block text-[9px] uppercase tracking-wider text-mist/60" htmlFor="finder-lon">
                    Longitude
                  </label>
                  <input id="finder-lon" value={coordLon} onChange={(e) => setCoordLon(e.target.value)} placeholder="36.045" inputMode="decimal" className="tabular w-full rounded border border-line bg-panel px-2 py-1 text-[11px] text-foam" />
                </div>
                <button type="button" onClick={assessTyped} className="rounded bg-aqua px-2.5 py-1.5 text-[11px] font-semibold text-abyss hover:brightness-110">
                  Assess
                </button>
              </div>
              <p className="mt-1.5 text-[9px] leading-snug text-mist/45">
                {finderPoint ? `Last point: ${finderPoint.lat.toFixed(3)}, ${finderPoint.lon.toFixed(3)} — tap the map for another.` : "Tap the map for another. Coordinates go straight into the same server-side pipeline."}
              </p>
            </div>

            {finderLoading ? (
              <div className="flex items-center gap-2 px-4 py-6 text-[11px] text-mist">
                <span className="h-2 w-2 animate-pulse rounded-full bg-aqua" />
                Scoring point and fetching live conditions…
              </div>
            ) : null}

            {finderError ? <div className="mx-4 my-3 rounded border border-rose/40 bg-rose/10 px-2.5 py-2 text-[11px] text-rose">{finderError}</div> : null}

            {!finderLoading && !finderResult && !finderError ? (
              <div className="px-4 py-6 text-[11px] leading-relaxed text-mist/60">
                The finder combines GBIF/OBIS occurrence density, live Open-Meteo conditions, terrain elevation and published genus niche ranges into a transparent /10.
                Nothing is invented: every input is listed with its source, and missing data is labelled as missing.
              </div>
            ) : null}

            {finderResult ? (
              <>
                <AssessmentView assessment={finderResult.assessment} />
                <div className="flex flex-wrap gap-1.5 px-4 pb-4">
                  <button
                    type="button"
                    onClick={() => setDialog({ type: "new", lat: finderResult.assessment.lat, lon: finderResult.assessment.lon })}
                    className="rounded-md border border-line bg-deep/60 px-2.5 py-1.5 text-[11px] text-foam hover:border-aqua/60"
                  >
                    Add this point as a site
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPerson({ lat: finderResult.assessment.lat, lon: finderResult.assessment.lon });
                      setMode("person");
                      setFirstPerson(false);
                      setPanel(null);
                      setToast("Pin placed. Press “Stand here” to drop in.");
                    }}
                    className="rounded-md border border-line bg-deep/60 px-2.5 py-1.5 text-[11px] text-foam hover:border-aqua/60"
                  >
                    Stand at this point
                  </button>
                </div>
              </>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Live Predictions: one panel, one three-way switch */}
      {liveOpen ? (
        <div className={PANEL}>
          <LivePredictionsPanel
            lat={livePoint?.lat ?? camera.lat}
            lon={livePoint?.lon ?? camera.lon}
            mode={liveMode}
            aiMode={aiMode}
            onModeChange={setLiveMode}
            onClose={() => setLiveOpen(false)}
            onAiAvailability={setAiAvailable}
          />
        </div>
      ) : null}

      {/* the prediction panel is last so it sits above the site and finder panels */}
      {prediction.open ? (
        <div className={PANEL}>
          {placeNote ? (
            <p className="shrink-0 border-b border-amber/25 bg-amber/10 px-3 py-2 text-[10px] leading-snug text-amber/90">{placeNote}</p>
          ) : null}
          <div className="min-h-0 flex-1">{prediction.panel}</div>
        </div>
      ) : null}

      {/* toast */}
      {toast ? (
        <div className="pointer-events-none fixed inset-x-0 bottom-4 z-50 flex justify-center px-3">
          <div className="glass max-w-sm rounded-lg px-3 py-2 text-center text-[11px] text-foam shadow-xl">{toast}</div>
        </div>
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
          onSelect={(camera) => setViewerId(camera.id)}
          onRefreshStatus={() => void refreshCamera(viewerCamera.id)}
          refreshing={cameraRefreshing}
          onClose={() => setViewerId(null)}
        />
      ) : null}

      {dialog?.type === "new" ? (
        <SiteDialog mode="create" lat={dialog.lat ?? camera.lat} lon={dialog.lon ?? camera.lon} onClose={() => setDialog(null)} onSaved={onCreated} />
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
