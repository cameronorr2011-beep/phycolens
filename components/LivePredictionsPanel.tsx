"use client";

/**
 * The one panel for a clicked or searched point.
 *
 * Order is fixed and simple:
 *   1. Bloom now — read automatically, with a short AI-written sentence.
 *   2. Weather here — live Open-Meteo for this exact point, even when no water
 *      is near. The rain-on-land line explains why that still matters.
 *   3. The /10 habitat score, computed in code.
 *   4. The species list for this point.
 *   5. Water readings and the AI readout.
 *
 * There is no mode switch and no AI switch. /api/live is always read in live
 * mode and /api/predict is always asked for its model readout. A missing route,
 * a slow source or a missing key is a note in place, never an error screen.
 */
import { useEffect, useRef, useState } from "react";
import type { IndexSummary, Prediction, TaxaPrediction } from "@/lib/predict/types";
import type { LayerKey, LayerToggles, Storm, WeatherLayers } from "@/lib/live/layers";
import { compassWord } from "@/lib/live/layers";
import { readRecentBloomReadings, type BloomWindowState, type RecentNdciReading } from "@/lib/bloom-history";
import BloomHistoryChart from "./BloomHistoryChart";
import OccurrenceDotSummary from "./OccurrenceDotSummary";
import SamplingNotebook from "./SamplingNotebook";
import StreetPhoto from "./StreetPhoto";
import { buildDotPanel, type StreetOutcome } from "@/lib/occurrence-panel";
import { streetProviderName, useStreetPhoto } from "@/lib/use-street-photo";
import { Badge, DownloadLinks, Section } from "./ui";

type Read<T> = { status: "loading" } | { status: "ready"; body: T } | { status: "unread"; reason: string };

interface Row {
  key: string;
  label: string;
  value: string;
  date: string | null;
  source: string | null;
  notRead: boolean;
}

interface Group {
  id: string;
  title: string;
  rows: Row[];
  note: string | null;
  /** The raw group values, so a multi-field object is not collapsed to one row. */
  raw: Record<string, unknown> | null;
}

const DATE_KEYS = [
  "date",
  "observedAt",
  "observed_at",
  "sceneDate",
  "acquisitionDate",
  "recordedAt",
  "recorded",
  "measuredAt",
  "timestamp",
  "time",
  "at",
  "updatedAt",
];

const SOURCE_KEYS = ["source", "sourceName", "provider", "attribution", "agency"];

const VALUE_KEYS = [
  "display",
  "value",
  "reading",
  "text",
  "summary",
  "detail",
  "description",
  "ndci",
  "temperature",
  "count",
  "band",
  "state",
  "status",
];

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | null {
  if (typeof value === "string") return value.trim() ? value.trim() : null;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "boolean") return value ? "yes" : "no";
  return null;
}

function firstText(entry: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const found = text(entry[key]);
    if (found) return found;
  }
  return null;
}

function pretty(key: string): string {
  const words = key
    .replace(/[_-]+/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .trim();
  if (!words) return "Value";
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function shortDate(value: string | null): string | null {
  if (!value) return null;
  const match = value.match(/^\d{4}-\d{2}-\d{2}/);
  return match ? match[0] : value;
}

function notReadRow(label: string, date: string | null, reason?: string): Row {
  return {
    key: `${label}-no-data`,
    label,
    value: reason ? `no data — ${reason}` : "no data",
    date,
    source: null,
    notRead: true,
  };
}

/** Turn one unknown entry from /api/live into dated rows, without guessing. */
function flatten(entry: unknown, parentDate: string | null, labelKey: string, depth = 0): Row[] {
  if (depth > 4) return [];
  if (entry == null) return [notReadRow(pretty(labelKey), parentDate)];

  if (Array.isArray(entry)) {
    if (!entry.length) return [notReadRow(pretty(labelKey), parentDate, "the route returned an empty list")];
    return entry.flatMap((item, index) => flatten(item, parentDate, `${pretty(labelKey)} ${index + 1}`, depth + 1));
  }

  if (isObject(entry)) {
    const date = firstText(entry, DATE_KEYS) ?? parentDate;
    const source = firstText(entry, SOURCE_KEYS);
    const directKey = VALUE_KEYS.find((key) => text(entry[key]) != null && !isObject(entry[key]));
    if (directKey) {
      const unit = text(entry.unit);
      const raw = text(entry[directKey]) as string;
      return [
        {
          key: labelKey,
          label: firstText(entry, ["label", "name", "title"]) ?? pretty(labelKey),
          value: unit && !raw.includes(unit) ? `${raw} ${unit}` : raw,
          date,
          source,
          notRead: false,
        },
      ];
    }

    const own = Object.entries(entry)
      .filter(([key, value]) => value != null && !DATE_KEYS.includes(key) && !SOURCE_KEYS.includes(key))
      .filter(([, value]) => !isObject(value) && !Array.isArray(value))
      .map(([key, value]) => ({
        key,
        label: pretty(key),
        value: text(value) ?? "no data",
        date,
        source,
        notRead: text(value) == null,
      }));

    const nested = Object.entries(entry)
      .filter(([, value]) => isObject(value) || Array.isArray(value))
      .flatMap(([key, value]) => flatten(value, date, key, depth + 1));

    const rows = [...own, ...nested];
    return rows.length ? rows : [notReadRow(pretty(labelKey), date)];
  }

  return [
    {
      key: labelKey,
      label: pretty(labelKey),
      value: text(entry) ?? "no data",
      date: parentDate,
      source: null,
      notRead: false,
    },
  ];
}

function groupIdFor(value: string): string {
  const key = value.toLowerCase();
  if (key.includes("bloom") || key.includes("scene") || key.includes("ndci")) return "bloom";
  if (key.includes("weather") || key.includes("air") || key.includes("temp")) return "weather";
  if (key.includes("spec") || key.includes("record") || key.includes("discover") || key.includes("occur")) return "species";
  if (key.includes("marine") || key.includes("water") || key.includes("sea") || key.includes("wave")) return "water";
  if (key.includes("chloro") || key.includes("chla") || key.includes("depth")) return "water";
  return "other";
}

/** Read the fixed groups from /api/live into named, dated groups. */
function readLive(body: unknown): Group[] {
  if (!isObject(body)) return [];
  const groups: Group[] = [];
  const seen = new Set<string>();

  const add = (id: string, title: string, entry: unknown, note: unknown) => {
    const rows = flatten(entry, firstText(body, DATE_KEYS), id === "group" ? title : id);
    if (id === "water" && isObject(entry)) {
      const chlaAt = text(entry.chlorophyllAt);
      const sstAt = text(entry.sstAt);
      const chlaSource = text(entry.chlorophyllSource);
      const sstSource = text(entry.sstSource);
      for (const row of rows) {
        if (row.key === "chlorophyllMgM3" || row.key === "chlorophyllAt") {
          row.date = chlaAt ?? row.date;
          row.source = chlaSource ?? row.source;
        }
        if (row.key === "sstC" || row.key === "sstAt") {
          row.date = sstAt ?? row.date;
          row.source = sstSource ?? row.source;
        }
      }
    }
    groups.push({ id, title, rows, note: text(note), raw: isObject(entry) ? entry : null });
    seen.add(id);
  };

  const list = Array.isArray(body.groups) ? body.groups : Array.isArray(body.sections) ? body.sections : null;
  if (list) {
    list.forEach((entry, index) => {
      if (!isObject(entry)) {
        add(`other-${index}`, `Values ${index + 1}`, entry, null);
        return;
      }
      const label = firstText(entry, ["title", "label", "name", "id"]) ?? `Values ${index + 1}`;
      const id = groupIdFor(label);
      const values = entry.values ?? entry.items ?? entry.checks ?? entry.rows ?? entry.data;
      add(id === "other" ? `other-${index}` : id, pretty(label), values ?? entry, entry.note ?? entry.summary);
    });
  }

  if (!groups.length) {
    const scalars = Object.entries(body).filter(
      ([key, value]) => value != null && !isObject(value) && !Array.isArray(value) && key !== "ok" && key !== "mode",
    );
    if (scalars.length) add("values", "Values", Object.fromEntries(scalars), null);
  }

  return groups;
}

async function readJson(
  url: string,
  timeoutMs: number,
): Promise<{ ok: true; body: unknown } | { ok: false; reason: string }> {
  try {
    const response = await fetch(url, {
      cache: "no-store",
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      return {
        ok: false,
        reason: response.status === 404 ? "unavailable (this route is not online yet)" : `unavailable (HTTP ${response.status})`,
      };
    }
    const raw = await response.text();
    try {
      return { ok: true, body: JSON.parse(raw) };
    } catch {
      return { ok: false, reason: "unavailable (the answer was not JSON)" };
    }
  } catch (error) {
    const name = (error as Error).name;
    return {
      ok: false,
      reason: name === "TimeoutError" ? "unavailable (no answer in time)" : "unavailable (no answer from the route)",
    };
  }
}

interface BloomBrief {
  text: string;
  source: "groq" | "template";
  note: string;
}

export default function LivePredictionsPanel({
  lat,
  lon,
  weatherOn,
  cell,
  onClose,
  conditions,
  conditionsState,
  storms,
  layers,
  onToggleLayer,
}: {
  lat: number;
  lon: number;
  weatherOn: boolean;
  /** The cyan GBIF cell under the click, when there was one. */
  cell?: { n: number; t: string; c: string | null } | null;
  onClose: () => void;
  /** Wind, currents, surface temperature and hourly rows for this point. */
  conditions: WeatherLayers | null;
  conditionsState: "loading" | "ready" | "unread";
  /** Active tropical systems, worldwide layer status. */
  storms: Storm[] | null;
  layers: LayerToggles;
  onToggleLayer: (key: LayerKey) => void;
}) {
  const [live, setLive] = useState<Read<unknown> | null>(null);
  // The score waits for the live read. Both routes share one server process,
  // and the score's request budget must not swallow live weather.
  const [liveDone, setLiveDone] = useState(false);
  const [prediction, setPrediction] = useState<Read<Prediction>>({ status: "loading" });
  const [brief, setBrief] = useState<BloomBrief | null>(null);
  const [recent, setRecent] = useState<RecentNdciReading[] | null>(null);
  const [recentMonths, setRecentMonths] = useState<string[]>([]);
  const [recentStates, setRecentStates] = useState<BloomWindowState[]>([]);
  const [recentState, setRecentState] = useState<"loading" | "ready" | "unread">("loading");
  const briefKey = useRef("");
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLive({ status: "loading" });
    setLiveDone(false);
    setBrief(null);
    briefKey.current = "";
    setRecent(null);
    setRecentMonths([]);
    setRecentStates([]);
    setRecentState("loading");
    const url = `/api/live?lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}&mode=live`;
    void readJson(url, 30000).then((result) => {
      if (cancelled) return;
      setLive(result.ok ? { status: "ready", body: result.body } : { status: "unread", reason: result.reason });
      setLiveDone(true);
    });
    return () => {
      cancelled = true;
    };
  }, [lat, lon, reload]);

  useEffect(() => {
    if (!liveDone) return;
    let cancelled = false;
    setPrediction({ status: "loading" });
    const ndciParam = bloomNdci != null ? `&ndci=${encodeURIComponent(bloomNdci)}` : "";
    const dateParam = bloomDate ? `&sceneDate=${encodeURIComponent(bloomDate)}` : "";
    const url = `/api/predict?lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}${ndciParam}${dateParam}`;
    void readJson(url, 30000).then((result) => {
      if (cancelled) return;
      if (!result.ok) {
        setPrediction({ status: "unread", reason: result.reason });
        return;
      }
      const body = result.body as Omit<Partial<Prediction>, "ok"> & { ok?: boolean };
      if (body?.ok === false || !body?.habitat) {
        setPrediction({ status: "unread", reason: "unavailable for this click (the score route did not answer)" });
        return;
      }
      setPrediction({ status: "ready", body: body as Prediction });
    });
    return () => {
      cancelled = true;
    };
  }, [lat, lon, liveDone, reload]);

  const groups = live?.status === "ready" ? readLive(live.body) : [];
  const byId = new Map(groups.map((group) => [group.id, group]));
  const bloom = byId.get("bloom") ?? null;
  const weather = byId.get("weather") ?? null;
  const species = byId.get("species") ?? null;
  const details = groups.filter((group) => !["bloom", "weather", "species"].includes(group.id));

  const bloomValue = (key: string) => text(bloom?.raw?.[key]) ?? bloom?.rows.find((row) => row.key === key)?.value ?? null;
  const bloomStatus = bloomValue("status");
  const bloomNdci = bloomValue("ndci");
  const bloomDate = bloomValue("sceneDate");
  const bloomProbability = bloomValue("probabilityPct");
  const bloomSeverity = bloomValue("severity");
  const bloomConfidence = bloomValue("confidence");
  const bloomBasis = bloomValue("basis");
  const bloomReason = bloomValue("estimateReason");
  const bloomFallback = bloomValue("fallback");
  const bloomCloud = bloomValue("cloudPct");
  const hasBloom = bloom != null;
  const landOnly = bloomStatus === "not-water";
  const rankedTaxa: TaxaPrediction[] = prediction.status === "ready" ? prediction.body.taxa?.ranked ?? [] : [];

  // The street photo is an optional extra for a clicked dot. It is read on its
  // own, so a slow or failed photo can never block or hide the algae facts.
  const street = useStreetPhoto(lat, lon, cell != null);
  const streetOutcome: StreetOutcome =
    street.status === "ready"
      ? { status: "ready", providerLabel: streetProviderName(street.info), distanceM: street.info.distanceM }
      : street.status === "none" || street.status === "error"
        ? { status: street.status }
        : { status: "loading" };

  // The last eight clear NDCI readings for this water body. Each month is its
  // own server invocation, because one call cannot read eight scenes inside the
  // subrequest cap. The chart, the short list and the AI context use this list.
  useEffect(() => {
    if (!hasBloom || landOnly) {
      setRecent([]);
      setRecentMonths([]);
      setRecentStates([]);
      setRecentState("ready");
      return;
    }
    let cancelled = false;
    setRecent(null);
    setRecentMonths([]);
    setRecentStates([]);
    setRecentState("loading");
    // Eight whole months is one plot. The route reads one scene per month, and
    // a month with no clear scene is absent so the chart can draw a gap.
    void readRecentBloomReadings(lat, lon, { count: 8, maxMonths: 8 })
      .then((result) => {
        if (cancelled) return;
        setRecent(result.readings);
        setRecentMonths(result.months);
        setRecentStates(result.states);
        setRecentState(result.error ? "unread" : "ready");
      })
      .catch(() => {
        if (cancelled) return;
        setRecent([]);
        setRecentMonths([]);
        setRecentStates([]);
        setRecentState("unread");
      });
    return () => {
      cancelled = true;
    };
  }, [hasBloom, landOnly, lat, lon, reload]);

  const numericNdci = bloomNdci != null && Number.isFinite(Number(bloomNdci)) ? Number(bloomNdci) : null;
  const bloomSceneId = bloomValue("sceneId");
  const bloomSceneCollection = bloomValue("sceneCollection");
  const bloomScenePassTime = bloomValue("scenePassTime");
  const bloomSceneWindowKm = bloomValue("sceneWindowKm");
  const latestHistoryDate = (recent ?? []).reduce((latest, reading) => (reading.date > latest ? reading.date : latest), "");
  const currentReading: RecentNdciReading | null =
    numericNdci != null && bloomDate && (!latestHistoryDate || bloomDate.slice(0, 10) > latestHistoryDate)
      ? {
          date: bloomDate.slice(0, 10),
          ndci: numericNdci,
          month: bloomDate.slice(0, 7),
          sceneId: bloomSceneId,
          collection: bloomSceneCollection,
          passTime: bloomScenePassTime,
          windowKm:
            bloomSceneWindowKm != null && Number.isFinite(Number(bloomSceneWindowKm))
              ? Number(bloomSceneWindowKm)
              : null,
        }
      : null;
  const chartReadings = recentState === "ready" ? [...(currentReading ? [currentReading] : []), ...(recent ?? [])] : [];
  const series = (() => {
    const rows = [
      ...(numericNdci != null && bloomDate ? [{ date: bloomDate.slice(0, 10), ndci: numericNdci }] : []),
      ...(recent ?? []),
    ];
    const seen = new Set<string>();
    return rows
      .filter((row) => {
        if (seen.has(row.date)) return false;
        seen.add(row.date);
        return true;
      })
      .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  })();
  // One summary with the full context of this click. It waits for every panel
  // fact so the words can never contradict a number on screen.
  useEffect(() => {
    if (!hasBloom || landOnly || !liveDone) return;
    if (prediction.status === "loading" || conditionsState === "loading" || recentState === "loading") return;
    const temperatureC = conditions?.current.sstC ?? conditions?.current.airTempC ?? null;
    const payload = {
      lat,
      lon,
      status: bloomStatus,
      ndci: numericNdci,
      sceneDate: bloomDate,
      cloudPct: bloomCloud != null && Number.isFinite(Number(bloomCloud)) ? Number(bloomCloud) : null,
      probabilityPct: bloomProbability != null ? Number(bloomProbability) : null,
      severity: bloomSeverity,
      confidence: bloomConfidence,
      basis: bloomBasis,
      estimateReason: bloomReason,
      temperatureC,
      temperatureAt: conditions?.current.marineObservedAt ?? conditions?.current.observedAt ?? null,
      temperatureSource: conditions?.current.sstC != null ? "Open-Meteo Marine API" : conditions?.current.airTempC != null ? "Open-Meteo forecast API (air temperature, water grid has no cell here)" : null,
      windKph: conditions?.current.windKph ?? null,
      windDirDeg: conditions?.current.windDirDeg ?? null,
      windAt: conditions?.current.observedAt ?? null,
      currentKph: conditions?.current.currentKph ?? null,
      currentDirDeg: conditions?.current.currentDirDeg ?? null,
      currentAt: conditions?.current.marineObservedAt ?? null,
      waveHeightM: conditions?.current.waveHeightM ?? null,
      month: new Date().getUTCMonth() + 1,
      season: seasonWord(lat),
      hemisphere: lat >= 0 ? "north" : "south",
      recentNdci: recent ?? [],
      species: rankedTaxa.slice(0, 5).map((taxon) => taxon.name),
    };
    const key = JSON.stringify(payload);
    if (briefKey.current === key) return;
    briefKey.current = key;
    let cancelled = false;
    void fetch("/api/bloom/brief", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: key,
      signal: AbortSignal.timeout(25000),
    })
      .then(async (response) => (response.ok ? ((await response.json()) as Record<string, unknown>) : null))
      .then((body) => {
        if (cancelled || !body || typeof body.text !== "string") return;
        setBrief({
          text: body.text,
          source: body.source === "groq" ? "groq" : "template",
          note: typeof body.note === "string" ? body.note : "",
        });
      })
      .catch(() => {
        // The deterministic bloom block above still stands.
      });
    return () => {
      cancelled = true;
    };
  }, [
    hasBloom,
    landOnly,
    liveDone,
    prediction.status,
    conditionsState,
    recentState,
    lat,
    lon,
    bloomStatus,
    numericNdci,
    bloomDate,
    bloomCloud,
    bloomProbability,
    bloomSeverity,
    bloomConfidence,
    bloomBasis,
    bloomReason,
    conditions,
    recent,
    rankedTaxa,
  ]);

  const newestObservation = species?.rows.find((row) => row.key === "newest")?.value ?? null;
  const dotContent = cell
    ? buildDotPanel({
        cell,
        lat,
        lon,
        collectedDate: newestObservation,
        dateLoading: !live || live.status === "loading",
        probabilityPct:
          bloomProbability != null && Number.isFinite(Number(bloomProbability)) ? Number(bloomProbability) : null,
        probabilityLoading: !live || live.status === "loading",
        suitability10: prediction.status === "ready" ? prediction.body.habitat.score10 : null,
        suitabilityLoading: prediction.status === "loading",
        species: rankedTaxa.slice(0, 3).map((taxon) => taxon.name),
        street: streetOutcome,
      })
    : null;

  const point = `${lat.toFixed(4)}, ${lon.toFixed(4)}`;

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <div className="flex items-start justify-between gap-2 border-b border-line/80 px-3 py-2.5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1">
            <Badge tone="aqua">Live Predictions</Badge>
            <Badge tone="neutral">AI</Badge>
          </div>
          <h2 className="mt-1 break-words text-sm font-semibold text-foam">This point</h2>
          <p className="tabular truncate text-[10px] text-mist/60">{point}</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close Live Predictions panel"
          className="shrink-0 rounded px-1.5 py-0.5 text-mist/70 hover:bg-line/40 hover:text-foam"
        >
          ✕
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
        <div className="space-y-2.5 px-3 py-2.5">
          {dotContent ? <OccurrenceDotSummary lines={dotContent.lines} /> : null}

          <BloomNow
            bloom={bloom}
            status={bloomStatus}
            ndci={numericNdci}
            date={bloomDate}
            probability={bloomProbability}
            severity={bloomSeverity}
            confidence={bloomConfidence}
            reason={bloomReason}
            basis={bloomBasis}
            fallback={bloomFallback}
            brief={brief}
            species={rankedTaxa.slice(0, 3).map((taxon) => taxon.name)}
            series={series.slice(0, 8)}
            loading={!live || live.status === "loading"}
            downloadHref={hasBloom && !landOnly ? `/api/export/history?lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}&format=csv` : null}
          />

          {hasBloom && !landOnly ? (
            <BloomHistoryChart
              readings={chartReadings}
              state={recentState}
              monthsAsked={recentMonths.length || 8}
              windowMonths={recentMonths}
              states={recentStates}
            />
          ) : null}

          <SamplingNotebook
            lat={lat}
            lon={lon}
            satellite={
              numericNdci != null && bloomDate
                ? {
                    value: `NDCI ${numericNdci.toFixed(3)}`,
                    date: bloomDate.slice(0, 10),
                    source: "Sentinel-2 L2A",
                  }
                : null
            }
          />

          {weatherOn ? (
            <WeatherNow
              group={weather}
              landOnly={landOnly}
              noBloomReading={bloomProbability == null}
              loading={!live || live.status === "loading"}
            />
          ) : null}

          {weatherOn ? (
            <ConditionsNow
              conditions={conditions}
              state={conditionsState}
              storms={storms}
              layers={layers}
              onToggle={onToggleLayer}
            />
          ) : null}

          <PredictionBlock
            read={prediction}
            download={{ lat, lon, ndci: numericNdci, sceneDate: bloomDate ? bloomDate.slice(0, 10) : null }}
          />

          <SpeciesList read={prediction} liveSpecies={species} />

          {details.map((group) => (
            <GroupBlock key={group.id} group={group} />
          ))}

          {live?.status === "unread" ? (
            <p className="rounded-md border border-line/60 bg-deep/40 px-2 py-1.5 text-[10px] leading-snug text-mist/60">
              The live check is {live.reason}. The score and the weather toggle still work.
              <button
                type="button"
                onClick={() => setReload((value) => value + 1)}
                className="ml-1 text-aqua underline decoration-aqua/30"
              >
                Check again
              </button>
            </p>
          ) : null}

          {/* Optional extra, always the last line of the dot panel. */}
          {dotContent ? (
            street.status === "ready" ? (
              <StreetPhoto lat={lat} lon={lon} state={street} inline />
            ) : dotContent.streetText ? (
              <p className="text-[9px] leading-snug text-mist/40">{dotContent.streetText}</p>
            ) : null
          ) : null}
        </div>

        <div className="border-t border-line/70 px-4 py-3 text-[9px] leading-snug text-mist/45">
          Live values: Open-Meteo, NOAA CoastWatch, Sentinel-2 and GBIF. Score and inputs: the habitat engine, computed in code.
          Groq writes words only and never changes a score. Not a toxin test.
        </div>
      </div>
    </div>
  );
}

function BloomNow({
  bloom,
  ndci,
  date,
  probability,
  severity,
  confidence,
  reason,
  basis,
  fallback,
  brief,
  species,
  series,
  loading,
  downloadHref,
}: {
  bloom: Group | null;
  status: string | null;
  ndci: number | null;
  date: string | null;
  probability: string | null;
  severity: string | null;
  confidence: string | null;
  reason: string | null;
  basis: string | null;
  fallback: string | null;
  brief: BloomBrief | null;
  species: string[];
  series: RecentNdciReading[];
  loading: boolean;
  downloadHref: string | null;
}) {
  if (loading) {
    return (
      <Section title="Bloom now" hint="estimate, read automatically">
        <p className="flex items-center gap-2 text-[10px] leading-snug text-mist/70">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-aqua" />
          Reading the scene, chlorophyll and temperature for this point…
        </p>
      </Section>
    );
  }

  if (!bloom) {
    return (
      <Section title="Bloom now" hint="estimate, read automatically">
        <p className="break-words text-[10px] leading-snug text-mist/60">
          The live route did not send a bloom block for this point, so no estimate is shown. Press check again to retry.
        </p>
      </Section>
    );
  }

  const pct = probability != null && Number.isFinite(Number(probability)) ? Math.round(Number(probability)) : null;
  const severityWord = severity === "strong" ? "Strong" : severity === "bloom" ? "Bloom" : severity === "watch" ? "Watch" : "None";
  const severityColour =
    severity === "strong" ? "#ef4444" : severity === "bloom" ? "#f97316" : severity === "watch" ? "#fbbf24" : "#94a3b8";
  const confidenceWord = confidence === "high" ? "High confidence" : confidence === "medium" ? "Medium confidence" : "Low confidence";
  const evidence =
    ndci != null && date
      ? `NDCI ${ndci.toFixed(3)} · ${shortDate(date)} · Sentinel-2 L2A`
      : bloom.rows.find((row) => row.key === "chlorophyllMgM3")?.value && bloom.rows.find((row) => row.key === "chlorophyllMgM3")?.value !== "no data"
        ? `Chlorophyll ${bloom.rows.find((row) => row.key === "chlorophyllMgM3")?.value} mg/m³ · NOAA CoastWatch`
        : "Season and water temperature only";
  return (
    <Section title="Bloom now" hint="estimate from scene, chlorophyll and temperature">
      <div className="rounded-md border border-line/70 bg-deep/40 px-2.5 py-2">
        <div className="flex flex-wrap items-end gap-x-2 gap-y-1">
          <span className="h-2 w-2 shrink-0 rounded-full bg-[#38bdf8]" aria-hidden />
          <span className="text-[11px] font-medium text-mist/75">Bloom probability</span>
          <span className="tabular text-2xl font-semibold leading-none text-foam">{pct != null ? `${pct}%` : "—"}</span>
          <span className="rounded-full border border-aqua/60 px-1.5 py-0.5 text-[8px] uppercase tracking-[0.12em] text-aqua">
            estimate
          </span>
          <span className="ml-auto rounded-full px-1.5 py-0.5 text-[9px] font-medium" style={{ color: severityColour, border: `1px solid ${severityColour}` }}>
            Severity: {severityWord}
          </span>
        </div>

        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[9px] text-mist/60">
          <span>{confidenceWord}</span>
          <span>·</span>
          <span>{basis === "ndci" ? "from the scene NDCI" : basis === "chlorophyll" ? "from the chlorophyll grid" : "from season and temperature"}</span>
          {fallback ? (
            <>
              <span>·</span>
              <span className="text-amber-200/80">fallback: {fallback}</span>
            </>
          ) : null}
        </div>

        <p className="mt-1 break-words text-[10px] leading-snug text-mist/75">{reason ?? bloom.note}</p>

        <div className="mt-1 grid gap-0.5 text-[9px] leading-snug text-mist/50">
          <span>Evidence: {evidence}</span>
          {species.length ? <span>Likely here: {species.join(", ")} (from water temperature and records)</span> : null}
        </div>

        {series.length ? (
          <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <details>
              <summary className="cursor-pointer text-[9px] text-mist/40">
                last {series.length} clear {series.length === 1 ? "reading" : "readings"}
              </summary>
              <ul className="mt-0.5 flex flex-wrap gap-x-2 gap-y-0.5 text-[9px] text-mist/55">
                {series.map((row) => (
                  <li key={row.date} className="tabular">
                    {shortDate(row.date)}: {row.ndci.toFixed(3)}
                  </li>
                ))}
              </ul>
            </details>
            {downloadHref ? (
              <a href={downloadHref} download className="text-[9px] text-aqua underline decoration-aqua/30 hover:text-foam">
                Download CSV
              </a>
            ) : null}
          </div>
        ) : null}

        <p className="mt-1.5 break-words text-[11px] leading-relaxed text-foam/90">
          {brief ? brief.text : "Writing the summary from the scene, conditions, history and species list…"}
        </p>
        {brief ? (
          <p className="mt-1 flex flex-wrap items-center gap-1 text-[9px] leading-snug text-mist/45">
            <span className={`h-1 w-1 rounded-full ${brief.source === "groq" ? "bg-[#38bdf8]" : "bg-[#94a3b8]"}`} />
            {brief.note}
          </p>
        ) : null}
        <p className="mt-1 break-words text-[9px] leading-snug text-amber-200/70">
          An estimate is not a toxin test. Grey means no data or cloud cover; it does not mean the water is clean.
        </p>
      </div>
    </Section>
  );
}

function seasonWord(lat: number): string {
  const month = new Date().getUTCMonth() + 1;
  const north = lat >= 0;
  if (month >= 3 && month <= 5) return north ? "spring" : "autumn";
  if (month >= 6 && month <= 8) return north ? "summer" : "winter";
  if (month >= 9 && month <= 11) return north ? "autumn" : "spring";
  return north ? "winter" : "summer";
}

function stamp(value: string | null): string {
  if (!value) return "no timestamp";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return `${date.toISOString().slice(0, 10)} ${date.toISOString().slice(11, 16)} UTC`;
}

function hourStamp(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : `${date.toISOString().slice(11, 16)}`;
}

function WeatherNow({
  group,
  landOnly,
  noBloomReading,
  loading,
}: {
  group: Group | null;
  landOnly: boolean;
  noBloomReading: boolean;
  loading: boolean;
}) {
  if (loading) {
    return (
      <Section title="Weather here" hint="live for this point">
        <p className="flex items-center gap-2 text-[10px] leading-snug text-mist/70">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#38bdf8]" />
          Reading live weather for this exact point…
        </p>
      </Section>
    );
  }
  if (!group) {
    return (
      <Section title="Weather here" hint="live for this point">
        <p className="break-words text-[10px] leading-snug text-mist/60">
          Weather did not come back for this point. No value is shown rather than a made-up one.
        </p>
      </Section>
    );
  }

  const value = (key: string) => group.rows.find((row) => row.key === key)?.value ?? null;
  const temp = value("tempC") ?? value("airTempC");
  const rain = value("precipMm");
  const wind = value("windKph");
  // The weather time is the row date, because observedAt is the date key.
  const observed = group.rows.find((row) => row.date)?.date ?? null;

  return (
    <Section title="Weather here" hint="Open-Meteo, live for this point">
      <div className="grid grid-cols-2 gap-x-2 gap-y-1 rounded-md border border-line/70 bg-deep/40 px-2.5 py-2 text-[10px]">
        <span className="text-mist/65">Air temperature</span>
        <span className="tabular text-right text-foam">{temp != null ? `${temp} °C` : "no data"}</span>
        <span className="text-mist/65">Rain now</span>
        <span className="tabular text-right text-foam">{rain != null ? `${rain} mm` : "no data"}</span>
        <span className="text-mist/65">Wind</span>
        <span className="tabular text-right text-foam">{wind != null ? `${wind} km/h` : "no data"}</span>
        <span className="text-mist/65">Observed</span>
        <span className="tabular text-right text-foam">{observed ? stamp(observed) : "no data"}</span>
      </div>
      <p className="mt-1 break-words text-[9px] leading-snug text-mist/45">{group.note}</p>
      {landOnly ? (
        <p className="mt-1 break-words text-[10px] leading-snug text-amber-200/80">
          There is no water within the search radius of this point. The weather is still live here: rain on this land can carry
          algae and nutrients into streams, ponds and lakes after a storm.
        </p>
      ) : noBloomReading ? (
        <p className="mt-1 break-words text-[10px] leading-snug text-mist/70">
          No bloom estimate is available for this point yet. The weather is still live: rain on land can carry algae and
          nutrients into streams, ponds and lakes, even when the nearest water is far away.
        </p>
      ) : null}
    </Section>
  );
}

function LayerToggle({ on, label, onClick }: { on: boolean; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      onClick={onClick}
      className={`flex items-center gap-1 rounded-md border px-1.5 py-1 text-[9px] font-medium transition ${
        on ? "border-aqua/50 bg-aqua/10 text-aqua" : "border-line/70 bg-deep/40 text-mist/60 hover:text-foam"
      }`}
    >
      <span className={`h-1 w-1 rounded-full ${on ? "bg-aqua" : "bg-mist/40"}`} />
      {label}
    </button>
  );
}

function ConditionRow({ label, value, time, source }: { label: string; value: string; time: string | null; source: string }) {
  return (
    <div className="min-w-0 rounded border border-line/50 bg-deep/30 px-1.5 py-1 text-[10px] leading-snug">
      <div className="flex items-baseline gap-1.5">
        <span className="text-mist/65">{label}</span>
        <span className="tabular ml-auto text-right font-medium text-foam">{value}</span>
      </div>
      <div className="tabular text-[8px] leading-snug text-mist/40">
        {time ? stamp(time) : "no timestamp"} · {source}
      </div>
    </div>
  );
}

/**
 * Wind, currents, surface temperature, tropical systems and the hourly view.
 * Every row prints its own timestamp and source. All five sources are keyless.
 */
function ConditionsNow({
  conditions,
  state,
  storms,
  layers,
  onToggle,
}: {
  conditions: WeatherLayers | null;
  state: "loading" | "ready" | "unread";
  storms: Storm[] | null;
  layers: LayerToggles;
  onToggle: (key: LayerKey) => void;
}) {
  const c = conditions?.current ?? null;
  return (
    <Section title="Conditions and layers" hint="keyless, worldwide">
      <div className="flex flex-wrap gap-1">
        <LayerToggle on={layers.wind} label="Wind" onClick={() => onToggle("wind")} />
        <LayerToggle on={layers.currents} label="Currents" onClick={() => onToggle("currents")} />
        <LayerToggle on={layers.storms} label="Storms" onClick={() => onToggle("storms")} />
        <LayerToggle on={layers.surfaceTemp} label="Surface temp" onClick={() => onToggle("surfaceTemp")} />
        <LayerToggle on={layers.hourly} label="Hourly" onClick={() => onToggle("hourly")} />
      </div>
      <div className="mt-1.5 text-[8px] uppercase tracking-[0.14em] text-mist/45">Heatmap fields</div>
      <div className="mt-0.5 flex flex-wrap gap-1">
        <LayerToggle on={layers.sstHeat} label="SST" onClick={() => onToggle("sstHeat")} />
        <LayerToggle on={layers.chlorophyllHeat} label="Chlorophyll" onClick={() => onToggle("chlorophyllHeat")} />
        <LayerToggle on={layers.suitabilityHeat} label="Suitability" onClick={() => onToggle("suitabilityHeat")} />
      </div>
      <p className="mt-1 text-[9px] leading-snug text-mist/45">Heatmaps are fields; arrows can stay off. Each starts off.</p>

      {state === "loading" ? (
        <p className="mt-1 flex items-center gap-2 text-[10px] leading-snug text-mist/70">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#38bdf8]" />
          Reading wind, currents, storms and surface temperature for this point…
        </p>
      ) : null}
      {state === "unread" ? (
        <p className="mt-1 break-words text-[10px] leading-snug text-mist/60">
          The conditions route did not answer. The layers below keep their last state; press check again to retry.
        </p>
      ) : null}

      {c && layers.wind ? (
        <div className="mt-1.5 grid gap-1">
          <ConditionRow
            label="Wind"
            value={
              c.windKph != null
                ? `${Math.round(c.windKph)} km/h from ${compassWord(c.windDirDeg) ?? "?"}${c.windDirDeg != null ? ` (${Math.round(c.windDirDeg)}°)` : ""}`
                : "no data"
            }
            time={c.observedAt}
            source="Open-Meteo forecast API"
          />
          <ConditionRow
            label="Gusts"
            value={c.gustKph != null ? `${Math.round(c.gustKph)} km/h` : "no data"}
            time={c.observedAt}
            source="Open-Meteo forecast API"
          />
        </div>
      ) : null}

      {c && layers.currents ? (
        <div className="mt-1.5 grid gap-1">
          <ConditionRow
            label="Current"
            value={
              c.currentKph != null
                ? `${c.currentKph.toFixed(1)} km/h toward ${compassWord(c.currentDirDeg) ?? "?"}${c.currentDirDeg != null ? ` (${Math.round(c.currentDirDeg)}°)` : ""}`
                : "no ocean cell here"
            }
            time={c.marineObservedAt}
            source="Open-Meteo Marine API"
          />
          <ConditionRow
            label="Waves"
            value={c.waveHeightM != null ? `${c.waveHeightM.toFixed(1)} m` : "no ocean cell here"}
            time={c.marineObservedAt}
            source="Open-Meteo Marine API"
          />
        </div>
      ) : null}

      {c && layers.surfaceTemp ? (
        <div className="mt-1.5 grid gap-1">
          {c.sstC != null ? (
            <ConditionRow
              label="Sea-surface temperature"
              value={`${c.sstC.toFixed(1)} °C`}
              time={c.marineObservedAt}
              source="Open-Meteo Marine API"
            />
          ) : (
            <ConditionRow
              label="Surface temperature"
              value={c.airTempC != null ? `${c.airTempC.toFixed(1)} °C air (no water grid cell)` : "no data"}
              time={c.observedAt}
              source="Open-Meteo forecast API (air temperature)"
            />
          )}
        </div>
      ) : null}

      {layers.storms ? (
        <div className="mt-1.5 rounded border border-line/50 bg-deep/30 px-1.5 py-1 text-[10px] leading-snug">
          <div className="flex items-baseline gap-1.5">
            <span className="text-mist/65">Tropical systems</span>
            <span className="ml-auto text-[8px] text-mist/40">NOAA NHC · keyless</span>
          </div>
          {storms == null ? (
            <p className="mt-0.5 text-[9px] text-mist/55">Reading the NHC storm feed…</p>
          ) : storms.length === 0 ? (
            <p className="mt-0.5 text-[9px] text-mist/55">
              No active tropical system in the NHC Atlantic, eastern Pacific or central Pacific basins right now. The feed does
              not cover every ocean.
            </p>
          ) : (
            <ul className="mt-0.5 space-y-0.5">
              {storms.map((storm) => (
                <li key={storm.id} className="text-[9px] text-foam/90">
                  <span className="font-medium">{storm.name}</span> · {storm.classification}
                  {storm.maxWindKph != null ? ` · ${storm.maxWindKph} km/h` : ""}
                  {storm.pressureHpa != null ? ` · ${storm.pressureHpa} hPa` : ""}
                  {storm.lat != null && storm.lon != null ? ` · ${storm.lat.toFixed(1)}, ${storm.lon.toFixed(1)}` : ""}
                  <span className="block text-[8px] text-mist/40">
                    {storm.updatedAt ? stamp(storm.updatedAt) : "time from NHC"} · NOAA NHC
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}

      {layers.hourly ? (
        <div className="mt-1.5 rounded border border-line/50 bg-deep/30">
          <div className="border-b border-line/40 px-1.5 py-1 text-[9px] text-mist/55">
            Next 24 hours at this point · each row is its own forecast hour
          </div>
          {conditions && conditions.hourly.length ? (
            <div className="max-h-56 overflow-y-auto">
              <table className="w-full table-fixed text-[9px]">
                <thead className="sticky top-0 bg-deep/95 text-mist/45">
                  <tr>
                    <th className="w-10 py-0.5 text-left font-normal">Time</th>
                    <th className="py-0.5 text-right font-normal">Air / wind</th>
                    <th className="py-0.5 text-right font-normal">Current / waves</th>
                    <th className="py-0.5 text-right font-normal">Sea temp</th>
                  </tr>
                </thead>
                <tbody className="tabular text-foam/85">
                  {conditions.hourly.map((row) => (
                    <tr key={row.time} className="border-t border-line/20">
                      <td className="py-0.5 text-mist/55">{hourStamp(row.time)}</td>
                      <td className="py-0.5 pr-1 text-right">
                        {row.airTempC != null ? `${row.airTempC.toFixed(1)}°` : "—"}
                        {row.windKph != null ? ` · ${Math.round(row.windKph)} km/h` : ""}
                        {row.windDirDeg != null ? ` ${compassWord(row.windDirDeg)}` : ""}
                        {row.gustKph != null ? <span className="block text-mist/45">gust {Math.round(row.gustKph)}</span> : null}
                      </td>
                      <td className="py-0.5 pr-1 text-right">
                        {row.currentKph != null ? `${row.currentKph.toFixed(1)} km/h` : "—"}
                        {row.currentDirDeg != null ? ` ${compassWord(row.currentDirDeg)}` : ""}
                        {row.waveHeightM != null ? <span className="block text-mist/45">waves {row.waveHeightM.toFixed(1)} m</span> : null}
                      </td>
                      <td className="py-0.5 text-right">{row.sstC != null ? `${row.sstC.toFixed(1)}°` : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="px-1.5 py-1 text-[9px] text-mist/55">No hourly rows came back for this point.</p>
          )}
          <p className="border-t border-line/40 px-1.5 py-1 text-[8px] leading-snug text-mist/40">
            Air, wind and gusts: Open-Meteo forecast API. Current, waves and sea temperature: Open-Meteo Marine API. Both
            keyless. Times are UTC.
          </p>
        </div>
      ) : null}

      {conditions?.notes.map((note) => (
        <p key={note} className="mt-1 break-words text-[9px] leading-snug text-amber-200/70">
          {note}
        </p>
      ))}
    </Section>
  );
}

function HabitatIndexCard({ index, tone }: { index: IndexSummary; tone: string }) {
  const digits = index.scale === 100 ? 0 : 1;
  return (
    <div className="min-w-0 rounded-md border border-line/60 bg-deep/40 p-1.5">
      <div className="break-words text-[8px] uppercase leading-tight tracking-[0.08em] text-mist/55">{index.label}</div>
      <div className="mt-0.5 flex flex-wrap items-baseline gap-x-1">
        <span className={`tabular text-lg font-semibold leading-none ${tone}`}>
          {index.index == null ? "—" : index.index.toFixed(digits)}
        </span>
        <span className="text-[8px] uppercase tracking-wide text-mist/45">
          {index.index == null ? "unavailable" : index.scale === 100 ? "of 100" : "of 10"}
        </span>
      </div>
    </div>
  );
}

function assessmentExportHref(
  download: { lat: number; lon: number; ndci: number | null; sceneDate: string | null },
  format: "json" | "csv",
): string {
  const params = new URLSearchParams({ lat: download.lat.toFixed(5), lon: download.lon.toFixed(5), format });
  if (download.ndci != null && Number.isFinite(download.ndci)) params.set("ndci", download.ndci.toFixed(4));
  if (download.sceneDate) params.set("sceneDate", download.sceneDate.slice(0, 10));
  return `/api/export/assessment?${params.toString()}`;
}

function PredictionBlock({
  read,
  download,
}: {
  read: Read<Prediction>;
  download?: { lat: number; lon: number; ndci: number | null; sceneDate: string | null };
}) {
  if (read.status === "loading") {
    return (
      <Section title="Habitat index" hint="computed in code">
        <p className="flex items-center gap-2 text-[10px] leading-snug text-mist/70">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#38bdf8]" />
          Reading the habitat index for this point…
        </p>
      </Section>
    );
  }

  if (read.status === "unread") {
    return (
      <Section title="Habitat index" hint="computed in code">
        <p className="break-words text-[10px] leading-snug text-mist/60">
          The index is {read.reason}. No number is shown rather than a made-up one.
        </p>
      </Section>
    );
  }

  const body = read.body;
  const habitat = body.habitat;
  const indices = habitat.indices ?? null;
  const indexLabel = habitat.indexLabel || "Exploratory Habitat Suitability Index";
  const indexNote =
    habitat.indexNote ||
    "A weighted heuristic index on a 0–10 scale. It is not a probability, so 8/10 does not mean an 80% chance of algae or of a successful sample.";
  const par = body.par ?? null;
  const readout = body.readout ?? null;
  const top = body.taxa?.ranked?.[0] ?? null;
  const inputs = Array.isArray(body.inputs) ? body.inputs : [];
  const missing = Array.isArray(body.missing) ? body.missing : [];

  return (
    <>
      <Section title="Habitat index" hint="computed in code, never by Groq">
        <div className="flex flex-wrap items-end gap-x-2 gap-y-1">
          <div className="flex items-end gap-1">
            <div className={`tabular text-4xl font-semibold leading-none ${scoreColour(habitat.band)}`}>
              {habitat.score10 == null ? "—" : habitat.score10.toFixed(1)}
            </div>
            <div className="pb-1 text-sm text-mist/70">/10</div>
          </div>
          <div className="min-w-0 flex-1 pb-0.5">
            <div className="break-words text-[9px] font-medium leading-tight text-aqua/80">{indexLabel}</div>
            <div className="text-[9px] leading-tight text-mist/55">not a probability</div>
          </div>
          <div className="pb-1">
            <Badge tone="neutral">{habitat.band ?? "no band"}</Badge>
          </div>
        </div>
        <p className="mt-1.5 break-words text-[11px] font-medium leading-snug text-foam">{habitat.sentence}</p>
        <p className="mt-1 text-[10px] leading-snug text-mist/60">{habitat.confidenceNote}</p>
        <p className="mt-0.5 break-words text-[9px] leading-snug text-mist/50">{indexNote}</p>

        {download ? (
          <DownloadLinks
            className="mt-2"
            label="Download reading"
            links={[
              {
                label: "JSON",
                href: assessmentExportHref(download, "json"),
                title: "The full assessment for this point, with provenance, as JSON",
              },
              {
                label: "CSV",
                href: assessmentExportHref(download, "csv"),
                title: "The key numbers for this point in one row, with provenance, as CSV",
              },
            ]}
          />
        ) : null}

        {indices ? (
          <>
            <div className="mt-2 grid grid-cols-3 gap-1">
              <HabitatIndexCard index={indices.environment} tone="text-aqua" />
              <HabitatIndexCard index={indices.occurrence} tone="text-amber" />
              <HabitatIndexCard index={indices.confidence} tone="text-sky" />
            </div>
            <p className="mt-1 text-[8px] leading-snug text-mist/45">
              Three separate numbers. They are never multiplied into one headline.
            </p>
          </>
        ) : null}

        <div className="mt-1.5 grid gap-1 sm:grid-cols-2">
          <div className="min-w-0 rounded-md border border-line/50 bg-deep/30 px-1.5 py-1 text-[10px] leading-snug">
            <div className="flex flex-wrap items-center gap-1">
              <span className="text-mist/65">PAR light</span>
              <Badge tone={par?.state === "modelled" ? "aqua" : "amber"}>{par?.state === "modelled" ? "modelled" : "missing"}</Badge>
            </div>
            <div className="tabular break-words font-medium text-foam">
              {par?.valueWm2 != null ? `${par.valueWm2.toFixed(1)} W/m²` : "no value"}
              {par?.valueUmol != null ? ` · ${par.valueUmol} µmol/m²/s` : ""}
            </div>
            <div className="tabular break-words text-[8px] leading-snug text-mist/40">
              {par?.observedAt ? stamp(par.observedAt) : "no timestamp"} · {par?.source ?? "no source"}
            </div>
          </div>
          <div className="min-w-0 rounded-md border border-line/50 bg-deep/30 px-1.5 py-1 text-[10px] leading-snug">
            <div className="text-mist/65">pH</div>
            <div className="break-words font-medium text-amber-200/85">pH: data unavailable</div>
            <div className="text-[8px] leading-snug text-mist/40">Not scored. No pH dataset is connected.</div>
          </div>
        </div>

        <div className="mt-1.5 grid grid-cols-2 gap-x-2 gap-y-1 text-[10px]">
          <span className="min-w-0 truncate text-mist/65">Water and habitat lane</span>
          <span className="tabular text-right text-aqua">
            {top ? `${top.score10.toFixed(1)}/10` : habitat.score10 == null ? "index unavailable" : `${habitat.score10.toFixed(1)}/10`}
          </span>
        </div>
        {missing.length ? (
          <p className="mt-1 break-words text-[9px] leading-snug text-amber-200/75">
            {missing.length} input{missing.length === 1 ? "" : "s"} missing: {missing.map((entry) => entry.label).join(", ")}.
          </p>
        ) : null}
        <details className="mt-1.5">
          <summary className="cursor-pointer text-[9px] text-mist/45">inputs used, each with its own date</summary>
          <ul className="mt-1 space-y-1.5">
            {inputs.map((input) => (
              <li key={input.key} className="min-w-0 text-[10px] leading-snug">
                <div className="flex items-baseline gap-1.5">
                  <span className="truncate font-medium text-foam">{input.label}</span>
                  <span className="tabular ml-auto shrink-0 text-[10px] text-mist/80">{input.display}</span>
                  <Badge tone={input.state === "missing" ? "amber" : "aqua"}>{input.state}</Badge>
                </div>
                <p className="tabular break-words text-[9px] text-mist/45">
                  {input.observedAt ? `dated ${shortDate(input.observedAt)}` : "date not shown"} · {input.source}
                </p>
              </li>
            ))}
          </ul>
        </details>
      </Section>

      {readout ? (
        <Section title="Readout" hint="AI words about the numbers">
          <div className="rounded-md border border-line/60 bg-deep/30 px-2 py-1.5">
            <div className="flex flex-wrap items-center gap-1.5 text-[9px] uppercase tracking-[0.14em] text-mist/50">
              <span className={`h-1 w-1 rounded-full ${readout.source === "groq" ? "bg-[#38bdf8]" : "bg-[#94a3b8]"}`} />
              {readout.source === "groq"
                ? `Groq words · ${readout.model ?? "model"}`
                : readout.cause === "no-key"
                  ? "AI words unavailable · no Groq key set · template text"
                  : readout.cause === "rate-limited"
                    ? "AI words paused · hourly limit reached · template text"
                    : "AI words did not answer · template text"}
            </div>
            <p className="mt-1 break-words text-[11px] leading-relaxed text-foam/90">{readout.text}</p>
            <p className="mt-1 text-[9px] leading-snug text-mist/40">
              Words only. Every score and input above is computed in code and does not change with this text.
            </p>
          </div>
        </Section>
      ) : null}
    </>
  );
}

function SpeciesList({ read, liveSpecies }: { read: Read<Prediction>; liveSpecies: Group | null }) {
  const ranked: TaxaPrediction[] = read.status === "ready" ? read.body.taxa?.ranked ?? [] : [];
  const recordLine = liveSpecies?.rows.find((row) => row.key === "records")?.value ?? null;
  const newest = liveSpecies?.rows.find((row) => row.key === "newest")?.value ?? null;

  return (
    <Section title="Species list" hint="ranked for this point">
      <p className="break-words text-[10px] leading-snug text-mist/65">
        {recordLine != null
          ? `${recordLine} recent observations within 10 km${newest ? ` · newest ${shortDate(newest)}` : ""}.`
          : liveSpecies?.note ?? "Recent observation count did not answer."}
      </p>
      {ranked.length ? (
        <ul className="mt-1.5 space-y-1.5">
          {ranked.map((taxon) => (
            <li key={`${taxon.gbifKey}-${taxon.name}`} className="min-w-0 rounded-md border border-line/60 bg-deep/40 px-2 py-1.5">
              <div className="flex items-baseline gap-1.5">
                <span className="truncate text-[11px] font-medium text-foam">{taxon.name}</span>
                <span className="tabular ml-auto shrink-0 text-[11px] font-semibold text-aqua">
                  {taxon.score10.toFixed(1)}/10
                </span>
              </div>
              <p className="break-words text-[9px] leading-snug text-mist/60">{taxon.reasons[0] ?? "no reason recorded"}</p>
              {taxon.reasons.length > 1 ? (
                <details className="mt-0.5">
                  <summary className="cursor-pointer text-[9px] text-mist/40">why (and what is missing)</summary>
                  <ul className="mt-0.5 space-y-0.5">
                    {taxon.reasons.slice(1).map((reason) => (
                      <li key={reason} className="break-words text-[9px] text-mist/55">
                        · {reason}
                      </li>
                    ))}
                    {taxon.gaps.map((gap) => (
                      <li key={gap} className="break-words text-[9px] text-amber-200/70">
                        · missing: {gap}
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
            </li>
          ))}
        </ul>
      ) : read.status === "loading" ? (
        <p className="mt-1 flex items-center gap-2 text-[10px] leading-snug text-mist/70">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#38bdf8]" />
          Ranking the genera this point can support…
        </p>
      ) : (
        <p className="mt-1 text-[10px] leading-snug text-mist/55">
          {read.status === "unread" ? "The species ranking did not answer." : "No species lane for this point."}
        </p>
      )}
    </Section>
  );
}

function GroupBlock({ group }: { group: Group }) {
  return (
    <Section title={group.title} hint="each value has its own date">
      <div className="rounded-md border border-line/60 bg-deep/40 px-2 py-1.5">
        <ul className="space-y-1">
          {group.rows.map((row, index) => (
            <li key={`${row.key}-${index}`} className="min-w-0 text-[10px] leading-snug">
              <div className="flex items-start gap-1.5">
                <span className={`mt-1 inline-block h-1.5 w-1.5 shrink-0 rounded-full ${row.notRead ? "bg-[#94a3b8]" : "bg-[#38bdf8]"}`} />
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-baseline gap-x-1.5">
                    <span className="font-medium text-foam">{row.label}</span>
                    <span className={`tabular break-words ${row.notRead ? "text-mist/55" : "text-foam/90"}`}>{row.value}</span>
                  </span>
                  {row.date || row.source ? (
                    <span className="tabular block text-[9px] leading-snug text-mist/45">
                      {row.date ? `dated ${shortDate(row.date)}` : null}
                      {row.date && row.source ? " · " : null}
                      {row.source ?? null}
                    </span>
                  ) : null}
                </span>
              </div>
            </li>
          ))}
        </ul>
        {group.note ? <p className="mt-1 break-words text-[9px] leading-snug text-mist/45">{group.note}</p> : null}
      </div>
    </Section>
  );
}

function scoreColour(band: Prediction["habitat"]["band"]): string {
  if (band === "exceptional") return "text-aqua";
  if (band === "high") return "text-emerald-300";
  if (band === "moderate") return "text-amber-300";
  if (band === "low") return "text-orange-300";
  return "text-mist/50";
}
