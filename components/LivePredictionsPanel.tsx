"use client";

/**
 * The Live Predictions panel.
 *
 * One panel serves the three map modes:
 *   live         — what is happening at this point now, each value with its date
 *   legacy       — the same values for a past date, each labelled Legacy + date
 *   predictions  — the /10 score, its two lanes, the reasons and the inputs
 *
 * Live and legacy values come from GET /api/live. The score and the AI readout
 * come from the existing /api/predict route, where every number is computed in
 * code and Groq only writes words. When /api/live is missing (404) or slow, the
 * check shows "not read" and the rest of the panel stays usable: no endless
 * spinner, no blank panel and no console error.
 */
import { useEffect, useState } from "react";
import type { Prediction } from "@/lib/predict/types";
import { Badge, Section } from "./ui";
import LiveModeSwitch, { type LiveMode } from "./LiveModeSwitch";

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
}

const REQUIRED_GROUPS: { id: string; title: string }[] = [
  { id: "bloom", title: "Current bloom" },
  { id: "weather", title: "Current weather" },
  { id: "species", title: "Newest species records" },
];

const GROUP_SPECS: { id: string; keys: string[] }[] = [
  { id: "bloom", keys: ["bloom", "blooms", "bloomNow", "currentBloom", "activeBloom", "scene"] },
  { id: "weather", keys: ["weather", "currentWeather", "air", "atmosphere", "temperature"] },
  { id: "species", keys: ["species", "records", "recentSpecies", "newestSpecies", "discoveries", "occurrences"] },
  { id: "marine", keys: ["marine", "sea", "ocean", "waves", "currents", "water"] },
  { id: "tide", keys: ["tide", "tides", "tideState"] },
  { id: "chlorophyll", keys: ["chlorophyll", "chla", "depth"] },
];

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

function isoDaysAgo(days: number): string {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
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
  if (key.includes("marine") || key.includes("water") || key.includes("sea") || key.includes("wave")) return "marine";
  if (key.includes("tide")) return "tide";
  if (key.includes("chloro") || key.includes("chla") || key.includes("depth")) return "chlorophyll";
  return "other";
}

/** Read whatever shape a young /api/live returns into named, dated groups. */
function readLive(body: unknown): Group[] {
  if (!isObject(body)) return [];
  const groups: Group[] = [];
  const seen = new Set<string>();

  const add = (id: string, title: string, entry: unknown, note: unknown) => {
    const rows = flatten(entry, firstText(body, DATE_KEYS), id === "group" ? title : id);
    groups.push({
      id,
      title,
      rows,
      note: text(note),
    });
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

  for (const spec of GROUP_SPECS) {
    if (seen.has(spec.id)) continue;
    const key = spec.keys.find((candidate) => body[candidate] != null);
    if (!key) continue;
    add(spec.id, pretty(key), body[key], isObject(body) ? body[`${key}Note`] : null);
  }

  if (!groups.length && Array.isArray(body.values)) {
    add("values", "Values", body.values, null);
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

export default function LivePredictionsPanel({
  lat,
  lon,
  mode,
  aiMode,
  onModeChange,
  onClose,
  onAiAvailability,
}: {
  lat: number;
  lon: number;
  mode: LiveMode;
  aiMode: boolean;
  onModeChange: (mode: LiveMode) => void;
  onClose: () => void;
  onAiAvailability?: (available: boolean) => void;
}) {
  const [live, setLive] = useState<Read<unknown> | null>(null);
  const [prediction, setPrediction] = useState<Read<Prediction>>({ status: "loading" });
  const [legacyDate, setLegacyDate] = useState(() => isoDaysAgo(365));
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (mode === "predictions") {
      setLive(null);
      return;
    }
    let cancelled = false;
    setLive({ status: "loading" });
    const date = mode === "legacy" ? legacyDate : isoDaysAgo(0);
    const url = `/api/live?lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}&mode=${mode}&date=${date}`;
    void readJson(url, 9000).then((result) => {
      if (cancelled) return;
      setLive(result.ok ? { status: "ready", body: result.body } : { status: "unread", reason: result.reason });
    });
    return () => {
      cancelled = true;
    };
  }, [lat, lon, mode, legacyDate, reload]);

  useEffect(() => {
    let cancelled = false;
    setPrediction({ status: "loading" });
    const url = `/api/predict?lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}&ai=${aiMode ? "1" : "0"}`;
    void readJson(url, 20000).then((result) => {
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
  }, [lat, lon, aiMode, reload]);

  useEffect(() => {
    if (!aiMode || prediction.status !== "ready") return;
    const cause = prediction.body.readout?.cause;
    if (cause) onAiAvailability?.(cause !== "no-key");
  }, [aiMode, prediction, onAiAvailability]);

  const point = `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
  const groups = live?.status === "ready" ? readLive(live.body) : [];
  const title = mode === "legacy" ? "Legacy at this point" : mode === "predictions" ? "Predicted habitat" : "Live at this point";
  const today = isoDaysAgo(0);

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <div className="flex items-start justify-between gap-2 border-b border-line/80 px-3 py-2.5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1">
            <Badge tone="aqua">Live Predictions</Badge>
            {mode === "legacy" ? <Badge tone="amber">Legacy</Badge> : null}
            {mode === "live" ? <Badge tone="neutral">Live</Badge> : null}
            {aiMode ? <Badge tone="neutral">AI {prediction.status === "ready" && prediction.body.readout?.cause === "no-key" ? "unavailable" : "on"}</Badge> : null}
          </div>
          <h2 className="mt-1 break-words text-sm font-semibold text-foam">{title}</h2>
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

      <LiveModeSwitch mode={mode} onChange={onModeChange} />

      {mode === "legacy" ? (
        <div className="flex flex-wrap items-center gap-2 border-b border-line/60 px-3 py-1.5">
          <label htmlFor="legacy-date" className="text-[9px] uppercase tracking-[0.14em] text-mist/50">
            Stands for date
          </label>
          <input
            id="legacy-date"
            type="date"
            value={legacyDate}
            max={today}
            onChange={(event) => setLegacyDate(event.target.value || isoDaysAgo(365))}
            className="tabular rounded border border-line bg-panel px-1.5 py-0.5 text-[10px] text-foam"
          />
          <span className="text-[9px] text-mist/45">Legacy · every value says which date it stands for</span>
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
        {mode !== "predictions" ? (
          <LiveValues
            mode={mode}
            read={live}
            groups={groups}
            legacyDate={legacyDate}
            onRetry={() => setReload((value) => value + 1)}
          />
        ) : null}

        <PredictionBlock read={prediction} aiMode={aiMode} showFull={mode === "predictions"} />

        <div className="border-t border-line/70 px-4 py-3 text-[9px] leading-snug text-mist/45">
          Live values: Open-Meteo, NOAA CO-OPS, Earth Search (Sentinel-2) and GBIF. Score and inputs: the habitat engine,
          computed in code. AI mode adds words only and never changes a score.
        </div>
      </div>
    </div>
  );
}

function LiveValues({
  mode,
  read,
  groups,
  legacyDate,
  onRetry,
}: {
  mode: LiveMode;
  read: Read<unknown> | null;
  groups: Group[];
  legacyDate: string;
  onRetry: () => void;
}) {
  if (!read || read.status === "loading") {
    return (
      <Section title={mode === "legacy" ? `Values for ${legacyDate}` : "Values now"} hint="keyless sources">
        <p className="flex items-center gap-2 text-[10px] leading-snug text-mist/70">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-aqua" />
          Reading weather, water, bloom and species records…
        </p>
      </Section>
    );
  }

  if (read.status === "unread") {
    return (
      <Section title={mode === "legacy" ? `Values for ${legacyDate}` : "Values now"} hint="keyless sources">
        <p className="break-words text-[10px] leading-snug text-mist/60">
          The live check is {read.reason}. The rows below say what was not read. The score and the mode switch still work.
        </p>
        <div className="mt-2 space-y-2">
          {REQUIRED_GROUPS.map((group) => (
            <GroupBlock key={group.id} group={{ id: group.id, title: group.title, rows: [notReadRow(group.title, null)], note: null }} mode={mode} />
          ))}
        </div>
        <button
          type="button"
          onClick={onRetry}
          className="mt-2 rounded-md border border-line bg-deep/60 px-2 py-1 text-[10px] text-foam hover:border-aqua/60"
        >
          Check again
        </button>
      </Section>
    );
  }

  const byId = new Map(groups.map((group) => [group.id, group]));
  const required = REQUIRED_GROUPS.map((group) => byId.get(group.id) ?? { id: group.id, title: group.title, rows: [notReadRow(group.title, null)], note: null });
  const extras = groups.filter((group) => !REQUIRED_GROUPS.some((requiredGroup) => requiredGroup.id === group.id));

  return (
    <Section
      title={mode === "legacy" ? `Values for ${legacyDate}` : "Values now"}
      hint={mode === "legacy" ? "every row states its date" : "each value has its own date"}
    >
      <div className="space-y-2.5">
        {[...required, ...extras].map((group) => (
          <GroupBlock key={group.id} group={group} mode={mode} />
        ))}
      </div>
    </Section>
  );
}

function GroupBlock({ group, mode }: { group: Group; mode: LiveMode }) {
  return (
    <div className="rounded-md border border-line/60 bg-deep/40 px-2 py-1.5">
      <div className="flex items-center gap-1.5">
        <span className="h-1 w-1 rounded-full bg-aqua" />
        <span className="text-[10px] font-medium uppercase tracking-[0.12em] text-mist/70">{group.title}</span>
      </div>
      <ul className="mt-1 space-y-1">
        {group.rows.map((row, index) => (
          <li key={`${row.key}-${index}`} className="min-w-0 text-[10px] leading-snug">
            <div className="flex items-start gap-1.5">
              <span className={`mt-1 inline-block h-1.5 w-1.5 shrink-0 rounded-full ${row.notRead ? "bg-line" : "bg-aqua"}`} />
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-baseline gap-x-1.5">
                  <span className="font-medium text-foam">{row.label}</span>
                  <span className={`tabular break-words ${row.notRead ? "text-mist/55" : "text-foam/90"}`}>{row.value}</span>
                </span>
                <span className="tabular block text-[9px] leading-snug text-mist/45">
                  {row.date
                    ? `${mode === "legacy" ? "stands for" : "dated"} ${shortDate(row.date)}`
                    : "date not read"}
                  {row.source ? ` · ${row.source}` : ""}
                </span>
              </span>
            </div>
          </li>
        ))}
      </ul>
      {group.note ? <p className="mt-1 break-words text-[9px] leading-snug text-mist/45">{group.note}</p> : null}
    </div>
  );
}

function PredictionBlock({
  read,
  aiMode,
  showFull,
}: {
  read: Read<Prediction>;
  aiMode: boolean;
  showFull: boolean;
}) {
  if (read.status === "loading") {
    return (
      <Section title="Habitat score" hint="computed in code">
        <p className="flex items-center gap-2 text-[10px] leading-snug text-mist/70">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-aqua" />
          Reading the habitat score for this point…
        </p>
      </Section>
    );
  }

  if (read.status === "unread") {
    return (
      <Section title="Habitat score" hint="computed in code">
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
      {showFull ? (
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
          </Section>

          <Section title="Two lanes" hint="each with its reasons">
            <div className="rounded-md border border-line/60 bg-deep/40 px-2 py-1.5">
              <div className="flex items-baseline gap-1.5">
                <span className="text-[10px] font-medium text-foam">Lane 1 · water and habitat</span>
                <span className="tabular ml-auto shrink-0 text-[11px] font-semibold text-aqua">
                  {habitat.score10 == null ? "not read" : `${habitat.score10.toFixed(1)}/10`}
                </span>
              </div>
              <p className="mt-0.5 break-words text-[9px] leading-snug text-mist/60">{habitat.sentence}</p>
              {missing.length ? (
                <p className="mt-0.5 break-words text-[9px] leading-snug text-amber-200/75">
                  {missing.length} input{missing.length === 1 ? "" : "s"} missing: {missing.map((entry) => entry.label).join(", ")}.
                </p>
              ) : null}
            </div>

            <div className="mt-1.5 rounded-md border border-line/60 bg-deep/40 px-2 py-1.5">
              <div className="flex items-baseline gap-1.5">
                <span className="min-w-0 truncate text-[10px] font-medium text-foam">
                  Lane 2 · species{top ? ` · ${top.name}` : ""}
                </span>
                <span className="tabular ml-auto shrink-0 text-[11px] font-semibold text-aqua">
                  {top ? `${top.score10.toFixed(1)}/10` : "not read"}
                </span>
              </div>
              {top ? (
                <ul className="mt-0.5 space-y-0.5">
                  {top.reasons.slice(0, 4).map((reason) => (
                    <li key={reason} className="break-words text-[9px] leading-snug text-mist/60">
                      · {reason}
                    </li>
                  ))}
                  {(Array.isArray(top.gaps) ? top.gaps : []).map((gap) => (
                    <li key={gap} className="break-words text-[9px] leading-snug text-amber-200/70">
                      · missing: {gap}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-0.5 text-[9px] leading-snug text-mist/55">{body.taxa?.note ?? "No species lane for this point."}</p>
              )}
            </div>
          </Section>

          <Section title="Inputs used" hint="each with its own date">
            {inputs.length ? (
              <ul className="space-y-1.5">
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
            ) : (
              <p className="text-[10px] text-mist/55">The score returned no input list, so no input is claimed.</p>
            )}
          </Section>
        </>
      ) : null}

      {readout ? (
        <Section title="Readout" hint={aiMode ? "AI mode on" : "AI mode off · template"}>
          <div className="rounded-md border border-line/60 bg-deep/30 px-2 py-1.5">
            <div className="flex flex-wrap items-center gap-1.5 text-[9px] uppercase tracking-[0.14em] text-mist/50">
              <span className={`h-1 w-1 rounded-full ${readout.source === "groq" ? "bg-aqua" : "bg-mist/50"}`} />
              {readout.source === "groq"
                ? `Groq words · ${readout.model ?? "model"}`
                : readout.cause === "no-key"
                  ? "AI mode unavailable · no Groq key set · template text"
                  : readout.cause === "ai-off"
                    ? "AI mode off · template text"
                    : readout.cause === "rate-limited"
                      ? "AI mode on · template text (hourly limit reached)"
                      : "AI mode on · template text (Groq did not answer)"}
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

function scoreColour(band: Prediction["habitat"]["band"]): string {
  if (band === "exceptional") return "text-aqua";
  if (band === "high") return "text-emerald-300";
  if (band === "moderate") return "text-amber-300";
  if (band === "low") return "text-orange-300";
  return "text-mist/50";
}
