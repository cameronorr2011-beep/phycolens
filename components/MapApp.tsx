"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import type { MapMode, FocusTarget, ImageryOverlay } from "./MapCanvas";
import type { AssessmentResponse, EnvironmentSnapshot, Site, SiteListItem } from "@/lib/types";
import { countryAt, viewportGrid, type OccurrenceIndex } from "@/lib/occurrence-index";
import SitePanel from "./SitePanel";
import SiteDialog from "./SiteDialog";
import HistoryDialog from "./HistoryDialog";
import AssessmentView from "./AssessmentView";
import { Badge } from "./ui";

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
  const [panel, setPanel] = useState<"site" | "finder" | null>(null);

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
  const [occIndex, setOccIndex] = useState<OccurrenceIndex | null>(null);
  const [viewport, setViewport] = useState({ w: 1200, h: 800 });
  const [dialog, setDialog] = useState<{ type: "new" | "edit" | "history"; lat?: number; lon?: number; revision?: number | null } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const initialised = useRef(false);

  const reloadSites = useCallback(async () => {
    try {
      const res = await fetch("/api/sites", { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not load sites");
      setSites(data.sites as SiteListItem[]);
      setMeta(data.meta as Meta);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Could not load sites");
    }
  }, []);

  useEffect(() => {
    if (initialised.current) return;
    initialised.current = true;
    void reloadSites();
  }, [reloadSites]);

  // The index is one static file. It loads once; only the drawn view changes.
  useEffect(() => {
    let cancelled = false;
    fetch("/occurrence-index.json")
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (!cancelled && json?.cells) setOccIndex(json as OccurrenceIndex);
      })
      .catch(() => {
        /* The map still works without the dots. */
      });
    const measure = () => setViewport({ w: window.innerWidth, h: window.innerHeight });
    measure();
    window.addEventListener("resize", measure);
    return () => {
      cancelled = true;
      window.removeEventListener("resize", measure);
    };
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

  const pickPoint = useCallback(
    (lat: number, lon: number, elevation: number | null) => {
      setCoordLat(lat.toFixed(4));
      setCoordLon(lon.toFixed(4));
      void runPointAssessment(lat, lon, elevation);
      setFocus({ lat, lon, zoom: Math.max(4.2, Math.min(7, camera.zoom)), pitch: 35 });
    },
    [camera.zoom, runPointAssessment],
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
  };

  const filtered = useMemo(
    () => sites.filter((s) => kindFilter[s.kind] !== false && (!genusFilter || s.primaryGenus === genusFilter)),
    [sites, kindFilter, genusFilter],
  );

  const genusOptions = useMemo(() => Array.from(new Set(sites.map((s) => s.primaryGenus).filter(Boolean))).sort() as string[], [sites]);

  const topSites = useMemo(() => [...sites].sort((a, b) => b.confidence.overall - a.confidence.overall).slice(0, 7), [sites]);

  const occurrenceGrid = useMemo(
    () => (occIndex ? viewportGrid(occIndex, camera, viewport.w, viewport.h) : null),
    [occIndex, camera, viewport],
  );

  // Country totals for the map centre. Records without coordinates count here
  // and never make a dot, so the two numbers can differ honestly.
  const hereCountry = useMemo(
    () => (occIndex ? countryAt(occIndex, camera.lat, camera.lon) : null),
    [occIndex, camera.lat, camera.lon],
  );
  const hereTotals = useMemo(
    () => (occIndex && hereCountry ? occIndex.countries.find((c) => c.code === hereCountry.code) ?? null : null),
    [occIndex, hereCountry],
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
        firstPerson={firstPerson}
        projection={projection}
        occurrenceGrid={occurrenceGrid}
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
      />

      {/* Country totals line: GBIF counts for the whole country at the map
          centre, including records GBIF holds without coordinates. */}
      {occIndex && hereCountry && !firstPerson ? (
        <div className="pointer-events-none absolute left-2 top-[92px] z-20 max-w-[92vw] lg:left-[268px] lg:top-[74px]">
          <div className="glass rounded-lg px-2.5 py-1.5 text-[10px] leading-tight text-mist">
            <span className="font-semibold text-foam">{hereCountry.name}</span>
            <span> · {(hereTotals?.records ?? 0).toLocaleString()} records</span>
            <span className="text-mist/70"> · {(hereTotals?.withCoordinates ?? 0).toLocaleString()} with coordinates</span>
            <div className="mt-0.5 text-[8px] uppercase tracking-wider text-mist/45">GBIF occurrence index · 0.5° dots</div>
          </div>
        </div>
      ) : null}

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

        <div className="glass pointer-events-auto hidden items-center gap-3 rounded-xl px-3 py-1.5 md:flex">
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
            className={toolBtn(mode === "find")}
            onClick={() => {
              setMode("find");
              setPanel("finder");
              setFinderError(null);
              setToast("Tap the globe to rate a point, or type coordinates.");
            }}
          >
            <span className="h-1.5 w-1.5 rounded-full bg-aqua" />
            Finder
          </button>
          <button type="button" className={toolBtn(mode === "person" || firstPerson)} onClick={startPerson}>
            <span className="h-1.5 w-1.5 rounded-full bg-sky" />
            <span className="hidden sm:inline">Stand here</span>
            <span className="sm:hidden">Stand</span>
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
            <span>Add site</span>
          </button>
          <button
            type="button"
            className={`${toolBtn(false)} hidden sm:flex`}
            onClick={() => setProjection((p) => (p === "globe" ? "mercator" : "globe"))}
            title={projection === "globe" ? "Switch to flat terrain view (3D relief)" : "Switch to globe view"}
          >
            {projection === "globe" ? "◍" : "▭"}
            <span>{projection === "globe" ? "Globe" : "Terrain"}</span>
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

      {/* mobile filters */}
      <div
        className={`absolute inset-x-0 top-[52px] z-20 flex gap-1.5 overflow-x-auto px-2 pb-1 lg:hidden ${firstPerson ? "hidden" : ""}`}
      >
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
      </div>

      {/* desktop sidebar */}
      <aside
        className={`absolute left-3 top-[74px] z-20 w-[248px] flex-col gap-2 ${firstPerson ? "hidden" : "hidden lg:flex"}`}
      >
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
        </div>

        <div className="glass max-h-[42vh] overflow-y-auto rounded-xl p-2">
          <div className="px-1 pb-1 text-[10px] uppercase tracking-[0.16em] text-mist/60">Highest confidence</div>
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
              <span className="min-w-0 flex-1 truncate text-[10px] text-mist">{s.name}</span>
              <span className="tabular shrink-0 text-[10px] text-aqua">{s.confidence.overall}</span>
            </button>
          ))}
        </div>

        <div className="glass rounded-xl p-2.5 text-[9px] leading-relaxed text-mist/50">
          <div className="mb-1 flex items-center gap-1.5 text-mist/70">
            <Badge tone="aqua">real data</Badge>
            <span>{(meta?.evidenceRecords ?? 0).toLocaleString()} GBIF/OBIS records in the evidence index</span>
          </div>
          Imagery © Esri, Maxar, Earthstar Geographics · Sentinel-2 Copernicus (ESA) via Element 84 Earth Search, keyless · Elevation AWS Terrain Tiles · Weather Open-Meteo (CC BY 4.0) · Occurrences GBIF & OBIS. Teal dots are GBIF records with coordinates, one per 0.5° cell; a country total can be larger because some records have no coordinates.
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

      {/* toast */}
      {toast ? (
        <div className="pointer-events-none fixed inset-x-0 bottom-4 z-50 flex justify-center px-3">
          <div className="glass max-w-sm rounded-lg px-3 py-2 text-center text-[11px] text-foam shadow-xl">{toast}</div>
        </div>
      ) : null}

      {loadError && !sites.length ? (
        <div className="fixed inset-x-3 top-24 z-40 rounded-lg border border-rose/40 bg-panel/95 p-3 text-[11px] text-rose">
          {loadError} — the map is empty until the database and seed data load.
        </div>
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
