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
import { useEffect, useState } from "react";
import type { Prediction, TaxaPrediction } from "@/lib/predict/types";
import { Badge, Section } from "./ui";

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
    key: `${label}-not-read`,
    label,
    value: reason ? `not read — ${reason}` : "not read",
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
        value: text(value) ?? "not read",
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
      value: text(entry) ?? "not read",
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
        reason: response.status === 404 ? "not read (this route is not online yet)" : `not read (HTTP ${response.status})`,
      };
    }
    const raw = await response.text();
    try {
      return { ok: true, body: JSON.parse(raw) };
    } catch {
      return { ok: false, reason: "not read (the answer was not JSON)" };
    }
  } catch (error) {
    const name = (error as Error).name;
    return {
      ok: false,
      reason: name === "TimeoutError" ? "not read (no answer in time)" : "not read (no answer from the route)",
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
}: {
  lat: number;
  lon: number;
  weatherOn: boolean;
  /** The cyan GBIF cell under the click, when there was one. */
  cell?: { n: number; t: string; c: string | null } | null;
  onClose: () => void;
}) {
  const [live, setLive] = useState<Read<unknown> | null>(null);
  // The score waits for the live read. Both routes share one server process,
  // and the score's request budget must not swallow live weather.
  const [liveDone, setLiveDone] = useState(false);
  const [prediction, setPrediction] = useState<Read<Prediction>>({ status: "loading" });
  const [brief, setBrief] = useState<BloomBrief | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLive({ status: "loading" });
    setLiveDone(false);
    setBrief(null);
    const url = `/api/live?lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}&mode=live`;
    void readJson(url, 12000).then((result) => {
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
    const url = `/api/predict?lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}`;
    void readJson(url, 24000).then((result) => {
      if (cancelled) return;
      if (!result.ok) {
        setPrediction({ status: "unread", reason: result.reason });
        return;
      }
      const body = result.body as Omit<Partial<Prediction>, "ok"> & { ok?: boolean };
      if (body?.ok === false || !body?.habitat) {
        setPrediction({ status: "unread", reason: "not read (the route returned no prediction)" });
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
  const hasBloom = bloom != null;
  const landOnly = bloomStatus === "not-water";

  useEffect(() => {
    if (!hasBloom) return;
    let cancelled = false;
    const params = new URLSearchParams({
      status: bloomStatus ?? "unread",
      lat: lat.toFixed(5),
      lon: lon.toFixed(5),
    });
    if (bloomNdci) params.set("ndci", bloomNdci);
    if (bloomDate) params.set("date", bloomDate);
    void readJson(`/api/bloom/brief?${params.toString()}`, 20000).then((result) => {
      if (cancelled || !result.ok || !isObject(result.body)) return;
      const body = result.body;
      if (typeof body.text !== "string") return;
      setBrief({
        text: body.text,
        source: body.source === "groq" ? "groq" : "template",
        note: typeof body.note === "string" ? body.note : "",
      });
    });
    return () => {
      cancelled = true;
    };
  }, [hasBloom, bloomStatus, bloomNdci, bloomDate, lat, lon]);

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
          <BloomNow bloom={bloom} status={bloomStatus} ndci={bloomNdci} date={bloomDate} brief={brief} loading={!live || live.status === "loading"} />

          {cell ? (
            <CellNote
              cell={cell}
              newest={species?.rows.find((row) => row.key === "newest")?.value ?? null}
              loading={!live || live.status === "loading"}
            />
          ) : null}

          {weatherOn ? (
            <WeatherNow
              group={weather}
              landOnly={landOnly}
              noBloomReading={bloomStatus == null || !["none", "low", "moderate", "high"].includes(bloomStatus)}
              loading={!live || live.status === "loading"}
            />
          ) : null}

          <PredictionBlock read={prediction} />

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
  status,
  ndci,
  date,
  brief,
  loading,
}: {
  bloom: Group | null;
  status: string | null;
  ndci: string | null;
  date: string | null;
  brief: BloomBrief | null;
  loading: boolean;
}) {
  if (loading) {
    return (
      <Section title="Bloom now" hint="read automatically">
        <p className="flex items-center gap-2 text-[10px] leading-snug text-mist/70">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-aqua" />
          Reading the newest clear scene for this point…
        </p>
      </Section>
    );
  }

  if (!bloom) {
    return (
      <Section title="Bloom now" hint="read automatically">
        <p className="break-words text-[10px] leading-snug text-mist/60">
          No bloom block came back for this point. No bloom value is shown rather than a guess.
        </p>
      </Section>
    );
  }

  const measured = status === "none" || status === "low" || status === "moderate" || status === "high";
  const stateWord =
    status === "high"
      ? "Strong bloom signal"
      : status === "moderate"
        ? "Elevated signal"
        : status === "low"
          ? "Low signal"
          : status === "none"
            ? "No bloom signal"
            : status === "not-water"
              ? "No water here"
              : status === "incomplete"
                ? "Scene not read"
                : "No reading";

  return (
    <Section title="Bloom now" hint="read automatically, AI summary">
      <div className="rounded-md border border-line/70 bg-deep/40 px-2.5 py-2">
        <div className="flex flex-wrap items-baseline gap-1.5">
          <span className={`h-2 w-2 shrink-0 rounded-full ${measured ? "bg-[#38bdf8]" : "bg-[#94a3b8]"}`} aria-hidden />
          <span className="text-[13px] font-semibold text-foam">{stateWord}</span>
          {measured && ndci ? <span className="tabular text-[10px] text-mist/70">NDCI {ndci}</span> : null}
          {date ? <span className="tabular ml-auto text-[9px] text-mist/50">{shortDate(date)}</span> : null}
        </div>

        <p className="mt-1.5 break-words text-[11px] leading-relaxed text-foam/90">
          {brief ? brief.text : "Writing the short summary…"}
        </p>

        {brief ? (
          <p className="mt-1 flex flex-wrap items-center gap-1 text-[9px] leading-snug text-mist/45">
            <span className={`h-1 w-1 rounded-full ${brief.source === "groq" ? "bg-[#38bdf8]" : "bg-[#94a3b8]"}`} />
            {brief.note}
          </p>
        ) : null}

        {measured ? (
          <p className="mt-1 break-words text-[9px] leading-snug text-mist/40">{plainBloomNote(bloom.note, measured)}</p>
        ) : null}
        {!measured ? (
          <p className="mt-1 break-words text-[9px] leading-snug text-mist/45">
            Grey means no data or cloud cover. It does not mean the water is clean.
          </p>
        ) : (
          <p className="mt-1 break-words text-[9px] leading-snug text-amber-200/70">
            A low or absent signal does not mean the water is safe.
          </p>
        )}
      </div>
    </Section>
  );
}

function plainBloomNote(note: string | null, measured: boolean): string {
  const clean = (note ?? "").replace(/https?:\/\/\S+/g, "").replace(/\s+/g, " ").trim();
  if (!measured && /(range request|failed|could not be read|timeout|incomplete|budget)/i.test(clean)) {
    return "The newest clear scene could not be read here. No value is shown rather than a guess.";
  }
  return clean || "No note came with the bloom block.";
}

function CellNote({
  cell,
  newest,
  loading,
}: {
  cell: { n: number; t: string; c: string | null };
  newest: string | null;
  loading: boolean;
}) {
  return (
    <Section title="Occurrence cell" hint="0.5° GBIF box">
      <div className="rounded-md border border-line/70 bg-deep/40 px-2.5 py-2 text-[10px] leading-snug">
        <p className="text-[11px] font-medium text-foam">Records in this box: {cell.n.toLocaleString("en-US")}</p>
        <p className="mt-1 break-words text-mist/70">
          Main taxon: {cell.t || "not named"}
          {cell.c ? ` · ${cell.c}` : ""}
        </p>
        <p className="mt-1 break-words text-mist/60">
          {newest
            ? `Newest observation near this point: ${shortDate(newest)}`
            : loading
              ? "Reading the newest observation…"
              : "No newest observation date near this point."}
        </p>
        <p className="mt-1 text-[9px] leading-snug text-mist/40">
          One dot is a 0.5° box with at least one target-genus record, not one record.
        </p>
      </div>
    </Section>
  );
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
        <span className="tabular text-right text-foam">{temp != null ? `${temp} °C` : "not read"}</span>
        <span className="text-mist/65">Rain now</span>
        <span className="tabular text-right text-foam">{rain != null ? `${rain} mm` : "not read"}</span>
        <span className="text-mist/65">Wind</span>
        <span className="tabular text-right text-foam">{wind != null ? `${wind} km/h` : "not read"}</span>
        <span className="text-mist/65">Observed</span>
        <span className="tabular text-right text-foam">{observed ? shortDate(observed) : "not read"}</span>
      </div>
      <p className="mt-1 break-words text-[9px] leading-snug text-mist/45">{group.note}</p>
      {landOnly ? (
        <p className="mt-1 break-words text-[10px] leading-snug text-amber-200/80">
          There is no water within the search radius of this point. The weather is still live here: rain on this land can carry
          algae and nutrients into streams, ponds and lakes after a storm.
        </p>
      ) : noBloomReading ? (
        <p className="mt-1 break-words text-[10px] leading-snug text-mist/70">
          No bloom reading was found for this point. The weather is still live: rain on land can carry algae and nutrients into
          streams, ponds and lakes, even when the nearest water is far away.
        </p>
      ) : null}
    </Section>
  );
}

function PredictionBlock({ read }: { read: Read<Prediction> }) {
  if (read.status === "loading") {
    return (
      <Section title="The /10 score" hint="computed in code">
        <p className="flex items-center gap-2 text-[10px] leading-snug text-mist/70">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#38bdf8]" />
          Reading the habitat score for this point…
        </p>
      </Section>
    );
  }

  if (read.status === "unread") {
    return (
      <Section title="The /10 score" hint="computed in code">
        <p className="break-words text-[10px] leading-snug text-mist/60">
          The score is {read.reason}. No score is shown rather than a made-up one.
        </p>
      </Section>
    );
  }

  const body = read.body;
  const habitat = body.habitat;
  const readout = body.readout ?? null;
  const top = body.taxa?.ranked?.[0] ?? null;
  const inputs = Array.isArray(body.inputs) ? body.inputs : [];
  const missing = Array.isArray(body.missing) ? body.missing : [];

  return (
    <>
      <Section title="The /10 score" hint="computed in code, never by Groq">
        <div className="flex items-end gap-2">
          <div className={`tabular text-4xl font-semibold leading-none ${scoreColour(habitat.band)}`}>
            {habitat.score10 == null ? "—" : habitat.score10.toFixed(1)}
          </div>
          <div className="pb-1 text-sm text-mist/70">/10</div>
          <div className="ml-auto pb-1">
            <Badge tone="neutral">{habitat.band ?? "no band"}</Badge>
          </div>
        </div>
        <p className="mt-1.5 break-words text-[11px] font-medium leading-snug text-foam">{habitat.sentence}</p>
        <p className="mt-1 text-[10px] leading-snug text-mist/60">{habitat.confidenceNote}</p>
        <div className="mt-1.5 grid grid-cols-2 gap-x-2 gap-y-1 text-[10px]">
          <span className="min-w-0 truncate text-mist/65">Water and habitat lane</span>
          <span className="tabular text-right text-aqua">
            {top ? `${top.score10.toFixed(1)}/10` : habitat.score10 == null ? "not read" : `${habitat.score10.toFixed(1)}/10`}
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
                  {input.observedAt ? `dated ${shortDate(input.observedAt)}` : "date not read"} · {input.source}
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
          : liveSpecies?.note ?? "Recent observation count is not read."}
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
          {read.status === "unread" ? "The species ranking was not read." : "No species lane for this point."}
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
                  <span className="tabular block text-[9px] leading-snug text-mist/45">
                    {row.date ? `dated ${shortDate(row.date)}` : "date not read"}
                    {row.source ? ` · ${row.source}` : ""}
                  </span>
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
