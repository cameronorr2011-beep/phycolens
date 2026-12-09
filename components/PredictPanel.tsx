"use client";

import { useState } from "react";
import type {
  Prediction,
  HabitatInput,
  TaxaPrediction,
  BloomBand,
  BloomNowSection,
  BloomHistorySection,
  SourceCheck,
  SourceSection,
} from "@/lib/predict/types";
import { Badge, Callout, Section, Stat } from "./ui";

export type PredictUiState =
  | { state: "idle" }
  | { state: "loading"; lat: number; lon: number }
  | { state: "error"; lat: number; lon: number; message: string }
  | {
      state: "ready";
      lat: number;
      lon: number;
      body: Prediction;
      /** Null while /api/bloom is still running; a section when it answers. */
      bloom: BloomNowSection | null;
      bloomError: string | null;
      /** Null while /api/sources is still running; a section when it answers. */
      sources: SourceSection | null;
      sourcesError: string | null;
      /** Bloom history for this water body: null while it is still being read. */
      history: BloomHistorySection | null;
      historyError: string | null;
      /** One line of progress while the months are read. */
      historyStage: string | null;
    };

const STATE_TONE: Record<HabitatInput["state"], "aqua" | "neutral" | "amber"> = {
  measured: "aqua",
  derived: "aqua",
  proxy: "amber",
  inferred: "amber",
  missing: "amber",
};

const fmt = (value: number | string | null, unit: string | null): string => {
  if (value == null) return "—";
  if (typeof value === "number") return unit === "°C" ? `${value.toFixed(1)} °C` : `${value}${unit ? ` ${unit}` : ""}`;
  return String(value);
};

const when = (iso: string | null): string => {
  if (!iso) return "no timestamp";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toISOString().slice(0, 10);
};

const SOURCE_DOT: Record<SourceCheck["status"], string> = {
  read: "bg-aqua",
  "no-value": "bg-mist/40",
  "not-read": "bg-line",
  failed: "bg-amber-400",
};

export default function PredictPanel({
  state,
  onClose,
  onFly,
  onJump,
}: {
  state: PredictUiState;
  onClose: () => void;
  onFly: (lat: number, lon: number) => void;
  onJump: (lat: number, lon: number) => void;
}) {
  const point = state.state === "idle" ? null : { lat: state.lat, lon: state.lon };

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <div className="flex items-start justify-between gap-2 border-b border-line/80 px-3 py-2.5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1">
            <Badge tone="aqua">this point</Badge>
            <Badge tone="neutral">/10</Badge>
          </div>
          <h2 className="mt-1 break-words text-sm font-semibold text-foam">
            {state.state === "ready" ? (state.body.point.label ?? "Predicted habitat") : "Predicted habitat"}
          </h2>
          <p className="tabular truncate text-[10px] text-mist/60">
            {point ? `${point.lat.toFixed(4)}, ${point.lon.toFixed(4)}` : "Click any point on the map"}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close prediction panel"
          className="shrink-0 rounded px-1.5 py-0.5 text-mist/70 hover:bg-line/40 hover:text-foam"
        >
          ✕
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
        {state.state === "idle" ? (
          <p className="px-3 py-5 text-[11px] leading-relaxed text-mist/70">
            Click anywhere on land or water. The engine checks JRC surface water at the point, OSM water nearby, temperature,
            terrain and cached GBIF records, then scores the habitat out of 10 and ranks the genera it can support.
          </p>
        ) : null}

        {state.state === "loading" ? (
          <div className="flex items-center gap-2 px-3 py-6 text-[11px] text-mist">
            <span className="h-2 w-2 animate-pulse rounded-full bg-aqua" />
            Checking water, temperature, terrain, cached records and the latest clear scene…
          </div>
        ) : null}

        {state.state === "error" ? (
          <div className="px-3 py-4">
            <Callout tone="warn">
              The prediction could not run: {state.message}. This is a lookup failure, not a finding about the point, so no
              score is shown.
            </Callout>
          </div>
        ) : null}

        {state.state === "ready" ? (
          <Ready
            body={state.body}
            bloom={state.bloom}
            bloomError={state.bloomError}
            sources={state.sources}
            sourcesError={state.sourcesError}
            history={state.history}
            historyError={state.historyError}
            historyStage={state.historyStage}
            onFly={onFly}
            onJump={onJump}
          />
        ) : null}
      </div>
    </div>
  );
}

function Ready({
  body,
  bloom,
  bloomError,
  sources,
  sourcesError,
  history,
  historyError,
  historyStage,
  onFly,
  onJump,
}: {
  body: Prediction;
  bloom: BloomNowSection | null;
  bloomError: string | null;
  sources: SourceSection | null;
  sourcesError: string | null;
  history: BloomHistorySection | null;
  historyError: string | null;
  historyStage: string | null;
  onFly: (lat: number, lon: number) => void;
  onJump: (lat: number, lon: number) => void;
}) {
  const { water, habitat, inputs, missing, prior, taxa, notes, methodology } = body;
  const [showAllTaxa, setShowAllTaxa] = useState(false);
  const ranked = showAllTaxa ? taxa.ranked : taxa.ranked.slice(0, 6);
  const noScore = habitat.score10 == null;

  return (
    <>
      {/* The score comes first and large. */}
      <div className="border-b border-line/60 px-3 py-3">
        <div className="flex items-end gap-2">
          <div className={`tabular text-4xl font-semibold leading-none ${scoreColor(habitat.band)}`}>
            {noScore ? "—" : habitat.score10!.toFixed(1)}
          </div>
          <div className="pb-1 text-sm text-mist/70">/10</div>
          <div className="ml-auto pb-1">
            <Badge tone={water.status === "no-water" || water.status === "incomplete" ? "amber" : "aqua"}>{water.label}</Badge>
          </div>
        </div>
        <p className="mt-1.5 break-words text-[11px] font-medium leading-snug text-foam">{habitat.sentence}</p>
        <p className="mt-1 text-[10px] leading-snug text-mist/60">{habitat.confidenceNote}</p>
      </div>

      {body.readout ? (
        <div className="border-b border-line/60 bg-deep/30 px-3 py-2.5">
          <div className="flex flex-wrap items-center gap-1.5 text-[9px] uppercase tracking-[0.14em] text-mist/50">
            <span className={`h-1 w-1 rounded-full ${body.readout.source === "groq" ? "bg-aqua" : "bg-mist/50"}`} />
            {body.readout.source === "groq"
              ? `AI mode on · written by ${body.readout.model}`
              : body.readout.cause === "ai-off"
                ? "AI mode off · deterministic template, no Groq request"
                : body.readout.cause === "rate-limited"
                  ? "AI mode on · template (hourly Groq limit reached)"
                  : body.readout.cause === "no-key"
                    ? "AI mode on · template (no Groq key set)"
                    : "AI mode on · template (Groq call failed)"}
          </div>
          <p className="mt-1 break-words text-[11px] leading-relaxed text-foam/90">{body.readout.text}</p>
          <p className="mt-1 text-[9px] leading-snug text-mist/40">
            Words only. Every score and input above is computed in code and does not change with the text.
          </p>
        </div>
      ) : null}

      <Section title="Bloom density and kind" hint="modelled from the inputs below, not measured">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={body.density.band === "dense" ? "aqua" : body.density.band === "moderate" ? "amber" : "neutral"}>
            {body.density.band ?? "no band"}
          </Badge>
          <span className="text-[10px] text-mist/70">{body.density.sentence}</span>
        </div>
        <div className="mt-2 rounded-md border border-line/60 bg-deep/40 px-2 py-1.5">
          <p className="text-[10px] text-mist/70">
            Kind: <span className="font-medium text-foam">{body.density.type.label ?? "not claimed"}</span>
            {body.density.type.genera.length ? <span className="text-mist/55"> · {body.density.type.genera.join(", ")}</span> : null}
          </p>
          <p className="mt-0.5 text-[9px] leading-snug text-mist/45">{body.density.type.note}</p>
        </div>
        <ul className="mt-2 space-y-1">
          {body.density.factors.map((factor) => (
            <li key={factor.key} className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="text-[10px] font-medium text-foam">{factor.label}</span>
                <span className="tabular ml-auto text-[9px] text-mist/50">
                  {factor.score == null ? "no value" : `${Math.round(factor.score * 100)}/100`}
                </span>
                <Badge tone={STATE_TONE[factor.state]}>{factor.state}</Badge>
              </div>
              <p className="break-words text-[9px] text-mist/65">{factor.value}</p>
              <p className="break-words text-[8px] leading-snug text-mist/35">{factor.source}</p>
            </li>
          ))}
        </ul>
        <p className="mt-2 text-[9px] leading-snug text-mist/45">{body.density.note}</p>
      </Section>

      <Section title="Water lookup" hint="three checks, in order">
        <ul className="space-y-1.5">
          {water.checks.map((check) => (
            <li key={check.id} className="min-w-0 text-[10px] leading-snug">
              <div className="flex items-center gap-1.5">
                <span
                  className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${
                    check.status === "water" ? "bg-aqua" : check.status === "failed" ? "bg-amber-400" : check.status === "not-run" ? "bg-line" : "bg-mist/40"
                  }`}
                />
                <span className="truncate font-medium text-foam">{check.label}</span>
                <span className="tabular ml-auto shrink-0 text-[9px] uppercase tracking-wide text-mist/50">{check.status}</span>
              </div>
              <p className="mt-0.5 break-words pl-3 text-mist/60">{check.detail}</p>
              <p className="tabular pl-3 text-[9px] text-mist/35">
                {check.source ?? "no source"} · {when(check.observedAt)}
              </p>
            </li>
          ))}
        </ul>
        <p className="mt-2 break-words text-[10px] leading-snug text-mist/70">{water.summary}</p>
        {water.nearest ? (
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <a
              href={water.nearest.osmUrl}
              target="_blank"
              rel="noreferrer"
              className="rounded-md border border-line bg-deep/60 px-2 py-1 text-[10px] text-sky/80 hover:border-sky/50"
            >
              Nearest water: {water.nearest.name ?? water.nearest.kind} ({water.nearest.distanceKm} km) →
            </a>
          </div>
        ) : null}
        {water.jumpLink && !water.nearest ? (
          <a href={water.jumpLink} target="_blank" rel="noreferrer" className="mt-2 inline-block text-[10px] text-sky/80 hover:underline">
            Open this point on OSM →
          </a>
        ) : null}
      </Section>

      <SourceBlock sources={sources} error={sourcesError} />

      <Section title="Every input and its weight" hint="missing inputs lower the score">
        <ul className="space-y-2">
          {inputs.map((input) => (
            <li key={input.key} className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="truncate text-[10px] font-medium text-foam">{input.label}</span>
                <span className="tabular ml-auto shrink-0 text-[9px] text-mist/50">{input.weight}%</span>
                <Badge tone={STATE_TONE[input.state]}>{input.state}</Badge>
              </div>
              <p className="tabular break-words text-[10px] text-mist/80">
                {fmt(input.value, input.unit)} — {input.display}
                {input.sub != null ? <span className="text-mist/40"> · contributes {(input.weight * input.sub).toFixed(1)}</span> : null}
              </p>
              <p className="break-words text-[9px] leading-snug text-mist/45">
                {input.source} · {when(input.observedAt)}
              </p>
            </li>
          ))}
        </ul>
        {missing.length ? (
          <div className="mt-2 rounded-md border border-amber-400/30 bg-amber-400/5 px-2 py-1.5">
            <p className="text-[10px] font-medium text-amber-200">Missing, and the score is lower for it</p>
            <ul className="mt-1 space-y-1">
              {missing.map((entry) => (
                <li key={entry.key} className="break-words text-[9px] leading-snug text-mist/60">
                  · {entry.label} ({entry.weight}% weight) — {entry.reason}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </Section>

      {prior ? (
        <Section title="GBIF records behind it" hint="cached index, no live call per click">
          <div className="grid grid-cols-2 gap-2">
            <Stat label="Within 250 km" value={prior.totalRecords.toLocaleString("en-US")} sub="target-genus records" />
            <Stat label="Genera with records" value={String(prior.taxa.length)} sub={`from ${prior.clusters} cached clusters`} />
          </div>
          <p className="tabular mt-1 text-[9px] text-mist/45">
            Index built {prior.generatedAt.slice(0, 10)} · clusters in range: {prior.fraction.within25Km} / {prior.fraction.within100Km} /{" "}
            {prior.fraction.within250Km} (25 / 100 / 250 km)
          </p>
          {prior.taxa.length ? (
            <ul className="mt-1.5 space-y-0.5">
              {prior.taxa.slice(0, 5).map((taxon) => (
                <li key={taxon.name} className="flex items-center justify-between gap-2 text-[10px] text-mist/70">
                  <span className="truncate">{taxon.name}</span>
                  <span className="tabular shrink-0">
                    {taxon.records} rec{taxon.nearestKm != null ? ` · ${Math.round(taxon.nearestKm)} km` : ""}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1 text-[10px] leading-snug text-mist/55">
              No cached target-genus record within 250 km. That is a gap in the index, not proof that the water is empty.
            </p>
          )}
        </Section>
      ) : null}

      <BloomNowBlock bloom={bloom} error={bloomError} />

      <BloomHistoryBlock history={history} error={historyError} stage={historyStage} />

      <Section title="Ranked taxa" hint="score out of 10, with the reason">
        {ranked.length ? (
          <>
            <ul className="space-y-1.5">
              {ranked.map((taxon) => (
                <TaxonRow key={`${taxon.gbifKey}-${taxon.name}`} taxon={taxon} />
              ))}
            </ul>
            {taxa.ranked.length > 6 ? (
              <button
                type="button"
                onClick={() => setShowAllTaxa((value) => !value)}
                className="mt-2 text-[10px] text-sky/80 hover:underline"
              >
                {showAllTaxa ? "Show top 6" : `Show all ${taxa.ranked.length}`}
              </button>
            ) : null}
          </>
        ) : (
          <p className="text-[10px] leading-snug text-mist/60">{taxa.note}</p>
        )}
        <p className="mt-2 text-[9px] leading-snug text-mist/40">{taxa.note}</p>
      </Section>

      <Section title="What this is not">
        <ul className="space-y-1 break-words text-[9px] leading-snug text-mist/55">
          {notes.map((note) => (
            <li key={note}>· {note}</li>
          ))}
          <li>· Model version {methodology.version}. Weights: {methodology.weights.map((w) => `${w.key} ${w.weight}`).join(", ")}.</li>
          <li>· No value is invented to fill a gap, and a failed lookup is never shown as a finding.</li>
        </ul>
      </Section>

      <div className="flex flex-wrap gap-1.5 px-3 pb-3">
        <button
          type="button"
          onClick={() => onFly(body.point.lat, body.point.lon)}
          className="rounded-md border border-line bg-deep/60 px-2 py-1 text-[10px] text-foam hover:border-aqua/60"
        >
          Fly here
        </button>
        {water.nearest ? (
          <button
            type="button"
            onClick={() => onJump(water.nearest!.lat, water.nearest!.lon)}
            className="rounded-md border border-line bg-deep/60 px-2 py-1 text-[10px] text-foam hover:border-aqua/60"
          >
            Jump to nearest water
          </button>
        ) : null}
        <a
          href={`/api/predict?lat=${body.point.lat}&lon=${body.point.lon}`}
          target="_blank"
          rel="noreferrer"
          className="rounded-md border border-line bg-deep/60 px-2 py-1 text-[10px] text-sky/80 hover:border-sky/50"
        >
          Raw JSON
        </a>
        <a
          href={`/api/sources?lat=${sources?.point.lat ?? body.point.lat}&lon=${sources?.point.lon ?? body.point.lon}&wet=${
            water.status === "on-water" || water.status === "near-water" ? 1 : 0
          }`}
          target="_blank"
          rel="noreferrer"
          className="rounded-md border border-line bg-deep/60 px-2 py-1 text-[10px] text-sky/80 hover:border-sky/50"
        >
          Source JSON
        </a>
      </div>
    </>
  );
}

/**
 * The three keyless sources, in the same check shape as the water lookup. A
 * timeout is "not read", an empty answer is "no value", and the source link is
 * the exact request URL, so a reader can check every number.
 */
function SourceBlock({ sources, error }: { sources: SourceSection | null; error: string | null }) {
  return (
    <Section title="Water, depth and life" hint="keyless public sources · read after the click">
      {error ? (
        <p className="break-words text-[10px] leading-snug text-amber-200/80">
          The source look-up failed: {error}. This is a lookup failure, not a finding about the water, so no value is shown.
        </p>
      ) : !sources ? (
        <p className="flex items-center gap-2 text-[10px] leading-snug text-mist/70">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-aqua" />
          Reading NOAA ERDDAP and iNaturalist…
        </p>
      ) : sources.checks.length === 0 ? (
        <p className="break-words text-[10px] leading-snug text-amber-200/80">{sources.summary}</p>
      ) : (
        <>
          <ul className="space-y-1.5">
            {sources.checks.map((check) => (
              <li key={check.id} className="min-w-0 text-[10px] leading-snug">
                <div className="flex items-center gap-1.5">
                  <span className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${SOURCE_DOT[check.status]}`} />
                  <span className="truncate font-medium text-foam">{check.label}</span>
                  <span className="tabular ml-auto shrink-0 text-[9px] uppercase tracking-wide text-mist/50">
                    {check.status === "no-value" ? "no value" : check.status === "not-read" ? "not read" : check.status}
                  </span>
                </div>
                <p className="mt-0.5 break-words pl-3 text-mist/60">{check.detail}</p>
                <p className="tabular pl-3 text-[9px] text-mist/35">
                  {check.url ? (
                    <a href={check.url} target="_blank" rel="noreferrer" className="text-sky/80 hover:underline">
                      {check.source}
                    </a>
                  ) : (
                    check.source
                  )}
                  {" · "}
                  {when(check.observedAt)}
                  {check.elapsedMs > 0 ? ` · read in ${(check.elapsedMs / 1000).toFixed(1)} s` : ""}
                </p>
              </li>
            ))}
          </ul>
          <p className="mt-2 break-words text-[10px] leading-snug text-mist/70">{sources.summary}</p>
          <p className="mt-1 break-words text-[9px] leading-snug text-mist/40">{sources.note}</p>
        </>
      )}
    </Section>
  );
}

const BLOOM_WORDS: Record<BloomBand, string> = {
  none: "no signal",
  low: "low",
  moderate: "moderate",
  high: "high",
};

/**
 * BLOOM NOW: the current NDCI, its scene and age, the water pixel count and the
 * four-week trend. All four cut points are drafts and the block says so. Empty
 * states name the reason and the number of days since the last clear scene.
 */
function BloomNowBlock({ bloom, error }: { bloom: BloomNowSection | null; error: string | null }) {
  if (error) {
    return (
      <Section title="Bloom now" hint="Sentinel-2 NDCI · 20 days">
        <p className="break-words text-[10px] leading-snug text-amber-200/80">
          The bloom look-up failed: {error}. This is a lookup failure, not a finding about the water, so no band is shown.
        </p>
      </Section>
    );
  }
  if (!bloom) {
    return (
      <Section title="Bloom now" hint="Sentinel-2 NDCI · 20 days">
        <p className="flex items-center gap-2 text-[10px] leading-snug text-mist/70">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-aqua" />
          Checking the latest clear Sentinel-2 scene…
        </p>
      </Section>
    );
  }

  if (!Array.isArray(bloom.notes) || typeof bloom.safety !== "string" || typeof bloom.summary !== "string" || !bloom.thresholds) {
    return (
      <Section title="Bloom now" hint="Sentinel-2 NDCI · 20 days">
        <p className="break-words text-[10px] leading-snug text-amber-200/80">
          The bloom route returned an answer this panel cannot read, so no band is shown. That is a lookup failure, not a finding
          about the water.
        </p>
      </Section>
    );
  }

  const band = bloom.band;
  const tone = band === "high" ? "rose" : band === "moderate" ? "amber" : band === "low" ? "community" : "neutral";
  const colour = band === "high" ? "text-rose" : band === "moderate" ? "text-amber-300" : band === "low" ? "text-sky" : "text-mist";
  const thresholds = bloom.thresholds;
  const trend = bloom.trend;

  return (
    <Section title="Bloom now" hint="Sentinel-2 NDCI · 20 days">
      {bloom.status === "measured" && bloom.ndci != null && bloom.scene ? (
        <>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className={`tabular text-3xl font-semibold leading-none ${colour}`}>{bloom.ndci.toFixed(3)}</span>
            <span className="pb-0.5 text-[10px] text-mist/60">NDCI</span>
            <Badge tone={tone}>{BLOOM_WORDS[band ?? "none"]}</Badge>
            <span className="ml-auto text-[9px] uppercase tracking-wide text-amber-200/70">draft</span>
          </div>
          <p className="tabular mt-1.5 break-words text-[10px] leading-snug text-mist/75">
            Scene {bloom.scene.date} · {bloom.scene.ageDays === 0 ? "today" : `${bloom.scene.ageDays} day${bloom.scene.ageDays === 1 ? "" : "s"} old`} · cloud{" "}
            {bloom.scene.cloudPct != null ? `${bloom.scene.cloudPct}%` : "not reported"}
          </p>
          <p className="tabular break-words text-[10px] leading-snug text-mist/75">
            {bloom.waterPixels.toLocaleString("en-US")} water px of {bloom.validPixels.toLocaleString("en-US")} valid · {bloom.windowKm} km window
          </p>
          <p className="mt-1 break-words text-[10px] leading-snug text-mist/70">
            {trend.direction === "unknown" || trend.delta == null
              ? "Trend: not shown — no comparable clear scene was read."
              : `Trend: ${trend.direction} ${trend.delta >= 0 ? "+" : ""}${trend.delta.toFixed(3)} vs ${trend.previousDate} (${trend.gapDays} days earlier).`}
          </p>
        </>
      ) : (
        <p className="break-words text-[10px] leading-snug text-mist/75">{bloom.summary}</p>
      )}

      <p className="mt-2 break-words text-[10px] leading-snug text-amber-200/80">{bloom.safety}</p>
      <p className="tabular mt-1 text-[9px] leading-snug text-mist/40">
        Bands: none &lt; {thresholds.low} · low {thresholds.low}–{thresholds.moderate} · moderate {thresholds.moderate}–{thresholds.high} · high ≥{" "}
        {thresholds.high}. Draft cuts — a human must review them.
      </p>
      {bloom.notes.length ? (
        <details className="mt-1">
          <summary className="cursor-pointer text-[9px] text-mist/40">how this was read</summary>
          <ul className="mt-1 space-y-0.5">
            {bloom.notes.map((note) => (
              <li key={note} className="break-words text-[9px] leading-snug text-mist/50">
                · {note}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </Section>
  );
}

/**
 * BLOOM HISTORY: how often this body of water looked elevated in the last 24
 * months, the counts behind the probability, and a short plain-words reading.
 * Every number comes from lib/bloom-history-stats.ts. Groq words them only.
 */
function BloomHistoryBlock({
  history,
  error,
  stage,
}: {
  history: BloomHistorySection | null;
  error: string | null;
  stage: string | null;
}) {
  const hint = "24 months · this water body";

  if (error) {
    return (
      <Section title="Bloom history" hint={hint}>
        <p className="break-words text-[10px] leading-snug text-amber-200/80">
          The bloom history could not be read: {error}. This is a lookup failure, not a finding about the water, so no probability is
          shown.
        </p>
      </Section>
    );
  }
  if (!history) {
    return (
      <Section title="Bloom history" hint={hint}>
        <p className="flex items-center gap-2 text-[10px] leading-snug text-mist/70">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-aqua" />
          Reading past Sentinel-2 scenes for this body of water…
        </p>
        {stage ? <p className="tabular mt-1 text-[9px] leading-snug text-mist/45">{stage}</p> : null}
      </Section>
    );
  }

  const h = history;
  const waterLine = h.waterName
    ? `${h.waterName}${h.waterKind ? ` · OSM ${h.waterKind}` : " · OSM water body"}`
    : h.openSea
      ? "Open sea at this point · OSM has no water-body name here"
      : "Water body at this point · no OSM name";
  const tone = h.status === "measured" ? "aqua" : h.status === "thin" ? "amber" : "neutral";
  const statusWord =
    h.status === "measured"
      ? "history read"
      : h.status === "thin"
        ? "too thin for a probability"
        : h.status === "not-water"
          ? "no water body"
          : "history incomplete";
  const cachedLine = h.cachedAt
    ? `Cached in this browser ${h.cachedAt.slice(0, 16).replace("T", " ")} UTC · kept for one day per 1 km area.`
    : "Kept in this browser for one day per 1 km area.";

  return (
    <Section title="Bloom history" hint={hint}>
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge tone={tone}>{statusWord}</Badge>
        {h.fromCache ? <Badge tone="neutral">from cache</Badge> : null}
        <span className="ml-auto text-[9px] uppercase tracking-wide text-amber-200/70">estimate</span>
      </div>
      <p className="mt-1 break-words text-[11px] font-medium leading-snug text-foam">{waterLine}</p>
      <p className="mt-0.5 break-words text-[10px] leading-snug text-mist/70">{h.summary}</p>

      {h.probability ? (
        <div className="mt-2 rounded-md border border-line/60 bg-deep/40 px-2 py-1.5">
          {h.probability.oneIn != null ? (
            <div className="flex items-baseline gap-1.5">
              <span className="tabular text-xl font-semibold leading-none text-aqua">≈1 in {h.probability.oneIn}</span>
              <span className="text-[9px] text-mist/60">clear looks were elevated</span>
            </div>
          ) : null}
          <p className="mt-1 break-words text-[10px] leading-snug text-foam/90">{h.probability.text}</p>
          <p className="tabular mt-0.5 text-[9px] leading-snug text-mist/45">Based on {h.clearScenes} clear scenes.</p>
        </div>
      ) : (
        <p className="mt-2 rounded-md border border-amber/30 bg-amber/10 px-2 py-1.5 text-[10px] leading-snug text-amber/90">
          {h.clearScenes < 8
            ? `Too few clear scenes (${h.clearScenes}) to give a probability. The counts below are all that is claimed.`
            : "No probability is given for this water body."}
        </p>
      )}

      <dl className="mt-2 grid grid-cols-2 gap-x-2 gap-y-1 text-[10px]">
        <dt className="text-mist/60">Clear scenes read</dt>
        <dd className="tabular text-right text-foam">{h.clearScenes}</dd>
        <dt className="text-mist/60">Elevated scenes</dt>
        <dd className="tabular text-right text-foam">{h.elevatedScenes}</dd>
        <dt className="text-mist/60">Share elevated</dt>
        <dd className="tabular text-right text-foam">
          {h.elevatedShare == null ? "—" : `${(h.elevatedShare * 100).toFixed(0)}%`}
        </dd>
        <dt className="text-mist/60">Median NDCI</dt>
        <dd className="tabular text-right text-foam">{h.medianNdci == null ? "—" : h.medianNdci.toFixed(3)}</dd>
        <dt className="text-mist/60">Highest NDCI</dt>
        <dd className="tabular text-right text-foam">{h.maxNdci == null ? "—" : h.maxNdci.toFixed(3)}</dd>
        <dt className="text-mist/60">Strongest {h.strongest?.kind === "season" ? "season" : "month"}</dt>
        <dd className="text-right text-foam">
          {h.strongest
            ? `${h.strongest.label} · mean ${h.strongest.meanNdci.toFixed(3)} over ${h.strongest.scenes} scenes`
            : "not enough clear scenes"}
        </dd>
        <dt className="text-mist/60">Last elevated scene</dt>
        <dd className="text-right text-foam">
          {h.lastElevated ? `${h.lastElevated.date} · NDCI ${h.lastElevated.ndci.toFixed(3)}` : "none in the window"}
        </dd>
        <dt className="text-mist/60">Months asked for</dt>
        <dd className="tabular text-right text-foam">
          {h.monthsTried} · {h.scenesTried} scene{h.scenesTried === 1 ? "" : "s"} read
        </dd>
      </dl>

      <div className="mt-2 rounded-md border border-line/60 bg-deep/30 px-2 py-1.5">
        <div className="flex flex-wrap items-center gap-1.5 text-[9px] uppercase tracking-[0.14em] text-mist/50">
          <span className={`h-1 w-1 rounded-full ${h.readout.source === "groq" ? "bg-aqua" : "bg-mist/50"}`} />
          {h.readout.source === "groq"
            ? `AI mode on · written by ${h.readout.model}`
            : h.readout.cause === "ai-off"
              ? "AI mode off · fixed sentence, no Groq request"
              : h.readout.cause === "rate-limited"
                ? "AI mode on · fixed sentence (hourly Groq limit reached)"
                : h.readout.cause === "no-key"
                  ? "AI mode on · fixed sentence (no Groq key set)"
                  : "AI mode on · fixed sentence (Groq call failed)"}
        </div>
        <p className="mt-1 break-words text-[10px] leading-relaxed text-foam/90">{h.readout.text}</p>
        <p className="mt-1 text-[9px] leading-snug text-mist/40">
          Words only. Every count, date and probability above is computed in code and does not change with the text.
        </p>
      </div>

      <p className="mt-2 break-words text-[10px] leading-snug text-amber-200/80">{h.safety}</p>
      <p className="tabular mt-1 text-[9px] leading-snug text-mist/40">
        Elevated ≥ {h.thresholds.low} · moderate ≥ {h.thresholds.moderate} · high ≥ {h.thresholds.high}. Same cut-offs as Bloom now.
      </p>
      <p className="mt-1 break-words text-[9px] leading-snug text-mist/45">{cachedLine}</p>
      {h.notes.length ? (
        <details className="mt-1">
          <summary className="cursor-pointer text-[9px] text-mist/40">how these numbers were read</summary>
          <ul className="mt-1 space-y-0.5">
            {h.notes.map((note) => (
              <li key={note} className="break-words text-[9px] leading-snug text-mist/50">
                · {note}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </Section>
  );
}

function scoreColor(band: Prediction["habitat"]["band"]): string {
  if (band === "exceptional") return "text-aqua";
  if (band === "high") return "text-emerald-300";
  if (band === "moderate") return "text-amber-300";
  if (band === "low") return "text-orange-300";
  return "text-mist/50";
}

function TaxonRow({ taxon }: { taxon: TaxaPrediction }) {
  return (
    <li className="min-w-0 rounded-md border border-line/60 bg-deep/40 px-2 py-1.5">
      <div className="flex items-baseline gap-1.5">
        <span className="truncate text-[11px] font-medium text-foam">{taxon.name}</span>
        <span className="tabular ml-auto shrink-0 text-[11px] font-semibold text-aqua">{taxon.score10.toFixed(1)}/10</span>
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
      <div className="tabular mt-0.5 flex flex-wrap gap-x-2 text-[8px] text-mist/35">
        <span>prior {taxon.basis.prior ?? "—"}</span>
        <span>salinity {taxon.basis.salinity ?? "—"}</span>
        <span>temp {taxon.basis.temperature ?? "—"}</span>
      </div>
    </li>
  );
}
