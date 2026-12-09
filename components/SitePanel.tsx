"use client";

import { useState } from "react";
import type { AssessmentResponse, EnvironmentSnapshot, Site } from "@/lib/types";
import { Badge, Bar, Callout, ConfidenceBreakdown, KindBadge, Section, Stat, Tabs } from "./ui";
import Sparkline from "./Sparkline";
import AssessmentView from "./AssessmentView";
import RatingWidget from "./RatingWidget";

const TABS = [
  { id: "overview", label: "Overview" },
  { id: "live", label: "Live" },
  { id: "score", label: "Score" },
  { id: "risk", label: "Risk" },
  { id: "history", label: "History" },
];

function fmt(v: number | null | undefined, unit: string, digits = 1): string {
  return v == null ? "—" : `${v.toFixed(digits)} ${unit}`;
}

function LiveGrid({ env }: { env: EnvironmentSnapshot }) {
  const c = env.current;
  return (
    <div className="grid grid-cols-2 gap-2">
      <div className="rounded-lg border border-line/70 bg-deep/50 p-2">
        <Stat label="Air temperature" value={fmt(c.airTempC, "°C")} />
      </div>
      <div className="rounded-lg border border-line/70 bg-deep/50 p-2">
        <Stat label="Water (SST)" value={env.marineAvailable ? fmt(c.waterTempC, "°C") : "inland"} sub={env.marineAvailable ? "Open-Meteo Marine" : "no marine grid"} />
      </div>
      <div className="rounded-lg border border-line/70 bg-deep/50 p-2">
        <Stat label="Wind" value={c.windKph != null ? `${c.windKph.toFixed(0)} km/h` : "—"} sub={c.windDirDeg != null ? `${Math.round(c.windDirDeg)}°` : undefined} />
      </div>
      <div className="rounded-lg border border-line/70 bg-deep/50 p-2">
        <Stat label="Precipitation" value={fmt(c.precipMm, "mm")} sub="current hour" />
      </div>
      <div className="rounded-lg border border-line/70 bg-deep/50 p-2">
        <Stat label="Humidity" value={c.humidityPct != null ? `${c.humidityPct.toFixed(0)} %` : "—"} />
      </div>
      <div className="rounded-lg border border-line/70 bg-deep/50 p-2">
        <Stat label="Cloud cover" value={c.cloudPct != null ? `${c.cloudPct.toFixed(0)} %` : "—"} />
      </div>
      <div className="rounded-lg border border-line/70 bg-deep/50 p-2">
        <Stat label="UV index" value={fmt(c.uvIndex, "", 1)} sub={env.today?.uvMax != null ? `max ${env.today.uvMax.toFixed(1)} today` : undefined} />
      </div>
      <div className="rounded-lg border border-line/70 bg-deep/50 p-2">
        <Stat label="Shortwave" value={c.shortwaveWm2 != null ? `${c.shortwaveWm2.toFixed(0)} W/m²` : "—"} />
      </div>
    </div>
  );
}

export default function SitePanel({
  site,
  result,
  loading,
  refreshing,
  onClose,
  onRefresh,
  onEdit,
  onHistory,
  onRecenter,
  onRated,
  onOpenRevision,
}: {
  site: Site;
  result: AssessmentResponse | null;
  loading: boolean;
  refreshing: boolean;
  onClose: () => void;
  onRefresh: () => void;
  onEdit: () => void;
  onHistory: () => void;
  onRecenter: () => void;
  onRated: (site: Site) => void;
  onOpenRevision: (revision: number) => void;
}) {
  const [tab, setTab] = useState("overview");
  const env = result?.environment ?? null;
  const assessment = result?.assessment ?? null;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 border-b border-line/80 px-4 pb-2 pt-3">
        <div className="mb-1 flex items-center gap-2">
          <div className="mx-auto h-1 w-10 rounded-full bg-line lg:hidden" />
          <div className="hidden flex-1 lg:block" />
          <button type="button" onClick={onClose} aria-label="Close panel" className="absolute right-2 top-1 z-30 rounded px-1.5 py-0.5 text-mist/70 hover:bg-line/40 hover:text-foam lg:static">
            ✕
          </button>
        </div>
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="mb-1 flex flex-wrap items-center gap-1.5">
              <KindBadge kind={site.kind} unreviewed={site.unreviewed} />
              {site.reviewPending ? (
                <span title="This edit is live but has not been reviewed by a moderator yet.">
                  <Badge tone="amber">pending review</Badge>
                </span>
              ) : null}
              <Badge tone="neutral">rev {site.currentRevision}</Badge>
            </div>
            <h2 className="truncate text-[15px] font-semibold leading-tight text-foam">{site.name}</h2>
            <p className="tabular text-[10px] text-mist/70">
              {site.lat.toFixed(3)}, {site.lon.toFixed(3)} · {String(site.waterType ?? "unknown")}
            </p>
          </div>
          <div className="flex shrink-0 items-end gap-2.5 text-right">
            <div>
              <div className="tabular text-xl font-semibold leading-none text-foam">
                {assessment ? assessment.score.toFixed(1) : "—"}
                <span className="text-[10px] font-normal text-mist/55">/10</span>
              </div>
              <div className="text-[9px] uppercase tracking-wider text-mist/60">thrive</div>
            </div>
            <div>
              <div className="tabular text-sm font-semibold leading-none text-aqua">{site.confidence.overall}</div>
              <div className="text-[9px] uppercase tracking-wider text-mist/60">confidence</div>
            </div>
          </div>
        </div>
      </div>

      <div className="shrink-0">
        <Tabs tabs={TABS} active={tab} onChange={setTab} />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {loading ? (
          <div className="flex items-center gap-2 px-4 py-6 text-[11px] text-mist">
            <span className="h-2 w-2 animate-pulse rounded-full bg-aqua" /> Loading site and live conditions…
          </div>
        ) : null}

        {tab === "overview" ? (
          <>
            <Section title="Thrive score" hint="model-inferred /10">
              {assessment ? (
                <div className="space-y-2">
                  <div className="rounded-lg border border-aqua/25 bg-aqua/[0.06] p-2.5">
                    <div className="flex items-baseline justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-[11px] font-medium text-foam">{assessment.verdict}</div>
                        <p className="mt-0.5 text-[9px] leading-snug text-mist/70">
                          location {Math.round(assessment.location.score * 100)}% · strain {Math.round(assessment.strain.score * 100)}% · deterministic
                          v{assessment.methodologyVersion}
                        </p>
                      </div>
                      <div className="tabular shrink-0 text-lg font-semibold text-aqua">{assessment.score.toFixed(1)}</div>
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <Stat
                      label="Salinity"
                      value={assessment.inputs.salinityPsu != null ? `${assessment.inputs.salinityPsu} PSU` : "unknown"}
                      sub={assessment.inputs.salinitySource}
                    />
                    <Stat
                      label="Temperature"
                      value={assessment.inputs.temperatureC != null ? `${assessment.inputs.temperatureC} °C` : "unknown"}
                      sub={assessment.inputs.temperatureSource}
                    />
                    <Stat
                      label="Occurrences"
                      value={assessment.evidence ? `${assessment.evidence.records} records` : "none within 300 km"}
                      sub={
                        assessment.evidence
                          ? `${assessment.evidence.datasets} datasets · ${assessment.evidence.distanceKm === 0 ? "at this cluster" : `${assessment.evidence.distanceKm} km away`}`
                          : "sampling gap"
                      }
                    />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <p className="text-[8px] leading-snug text-mist/45">
                      Every weight, raw input and evidence class is on the Score tab; nutrients and accessibility are labelled proxies.
                    </p>
                    <button
                      type="button"
                      onClick={() => setTab("score")}
                      className="rounded border border-line px-2 py-1 text-[9px] text-mist hover:border-aqua/50 hover:text-foam"
                    >
                      All 10 inputs →
                    </button>
                  </div>
                </div>
              ) : (
                <Callout tone="warn">The /10 score needs the site assessment. It is unavailable for this habitat right now; no generic number is substituted.</Callout>
              )}
            </Section>

            <Section title="Evidence" hint="two separate scores">
              <div className="space-y-2">
                <ConfidenceBreakdown
                  label="Model confidence — strength of the data"
                  score={site.confidence.model}
                  parts={site.confidence.modelParts}
                  tone="amber"
                  capNote={site.confidence.capNote}
                />
                <ConfidenceBreakdown
                  label="Community confidence — independent corroboration"
                  score={site.confidence.community}
                  parts={site.confidence.communityParts}
                  tone="sky"
                />
                <p className="text-[9px] leading-snug text-mist/45">
                  overall = 0.65 × model + 0.35 × community. Full formulas on the methodology page.
                </p>
              </div>
            </Section>

            <Section title="Occurrence record">
              <div className="grid grid-cols-3 gap-2">
                <Stat label="Records" value={site.records ?? 0} />
                <Stat label="Datasets" value={site.datasetCount ?? 0} />
                <Stat label="Years" value={site.firstYear && site.latestYear ? `${site.firstYear}–${site.latestYear}` : "—"} />
                <Stat label="Salinity obs" value={site.salinityObs ?? 0} />
                <Stat label="Temp obs" value={site.tempObs ?? 0} />
                <Stat label="Radius" value={site.radiusKm != null ? `${site.radiusKm} km` : "point"} />
              </div>
              {site.observedSalinityPsu != null ? (
                <p className="mt-2 text-[10px] text-mist/60">
                  Observed salinity median {site.observedSalinityPsu} PSU{site.salinityBasis ? ` · ${site.salinityBasis}` : ""}
                </p>
              ) : null}
            </Section>

            <Section title="Habitat">
              {site.habitat ? <p className="text-[11px] font-medium text-foam">{site.habitat}</p> : null}
              {site.description ? <p className="mt-1 text-[11px] leading-relaxed text-mist/80">{site.description}</p> : null}
              {site.speciesObserved ? (
                <p className="mt-2 text-[11px] leading-relaxed text-mist/80">
                  <span className="text-mist/60">Species observed: </span>
                  {site.speciesObserved}
                </p>
              ) : null}
              {site.editorialNote ? <p className="mt-2 text-[10px] leading-snug text-violet/80">{site.editorialNote}</p> : null}
              {Object.keys(site.genera ?? {}).length ? (
                <p className="mt-2 text-[10px] text-mist/60">
                  Target genera present:{" "}
                  {Object.entries(site.genera ?? {})
                    .sort((a, b) => b[1] - a[1])
                    .map(([g, n]) => `${g} (${n})`)
                    .join(", ")}
                </p>
              ) : null}
            </Section>

            <Section title="Sources" hint="each site cites what it is based on">
              {site.sources?.length ? (
                <ul className="space-y-1">
                  {site.sources.map((s) => (
                    <li key={s.url}>
                      <a href={s.url} target="_blank" rel="noreferrer" className="text-[10px] leading-snug text-sky/80 underline decoration-sky/30 hover:text-sky">
                        {s.label}
                      </a>
                    </li>
                  ))}
                </ul>
              ) : (
                <Callout tone="warn">No source attached yet. Edit the site to add the dataset or reference this record is based on.</Callout>
              )}
              {site.links?.length ? (
                <ul className="mt-2 space-y-1">
                  {site.links.map((l) => (
                    <li key={l.url}>
                      <a href={l.url} target="_blank" rel="noreferrer" className="text-[10px] text-sky/80 underline decoration-sky/30">
                        {l.label}
                      </a>
                    </li>
                  ))}
                </ul>
              ) : null}
              {site.photos?.length ? (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {site.photos.map((p) => (
                    <a key={p} href={p} target="_blank" rel="noreferrer" className="text-[10px] text-sky/80 underline">
                      photo link
                    </a>
                  ))}
                </div>
              ) : null}
            </Section>

            <Section title="Rate this site" hint="feeds community confidence">
              <RatingWidget site={site} onRated={onRated} />
            </Section>

            <Section title="Edit this page">
              <div className="flex flex-wrap gap-1.5">
                <button type="button" onClick={onEdit} className="rounded-md border border-line bg-deep/60 px-2.5 py-1.5 text-[11px] text-foam hover:border-aqua/60">
                  Edit site
                </button>
                <button type="button" onClick={onHistory} className="rounded-md border border-line bg-deep/60 px-2.5 py-1.5 text-[11px] text-foam hover:border-aqua/60">
                  History & diffs
                </button>
                <button type="button" onClick={onRecenter} className="rounded-md border border-line bg-deep/60 px-2.5 py-1.5 text-[11px] text-foam hover:border-aqua/60">
                  Fly here
                </button>
              </div>
              <p className="mt-1.5 text-[10px] leading-snug text-mist/50">
                Everything is versioned: every save appends a revision with your name and a diff, and any revision can be restored.
              </p>
            </Section>
          </>
        ) : null}

        {tab === "live" ? (
          <>
            <Section title="Current conditions" hint={env ? `${env.timezoneAbbr ?? ""} local` : undefined}>
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="text-[10px] text-mist/60">
                  {env
                    ? `updated ${env.observedAt?.replace("T", " ") ?? "—"} · fetched ${new Date(env.fetchedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
                    : result?.environmentError ?? "no live data"}
                </span>
                <button type="button" onClick={onRefresh} disabled={refreshing} className="rounded border border-line px-2 py-0.5 text-[10px] text-mist hover:border-aqua/50 hover:text-foam disabled:opacity-50">
                  {refreshing ? "refreshing…" : "refresh"}
                </button>
              </div>
              {env ? <LiveGrid env={env} /> : <Callout tone="warn">{result?.environmentError ?? "Live environmental data is unavailable for this point."}</Callout>}
            </Section>

            {env ? (
              <Section title="Last 24 hours" hint="hourly, stationless reanalysis/forecast">
                <div className="space-y-2">
                  {env.history ? <Sparkline values={env.history.airTempC} label="Air temperature" unit="°C" color="#35e0c4" /> : null}
                  {env.history && env.history.waterTempC.length ? <Sparkline values={env.history.waterTempC} label="Sea-surface temperature" unit="°C" color="#7dd3fc" /> : null}
                </div>
              </Section>
            ) : null}

            {env ? (
              <Section title="Daylight and sun">
                <div className="grid grid-cols-2 gap-2">
                  <Stat label="Sunrise" value={env.today?.sunrise?.split("T")[1] ?? "—"} />
                  <Stat label="Sunset" value={env.today?.sunset?.split("T")[1] ?? "—"} />
                  <Stat label="Daylight" value={env.today?.daylightHours != null ? `${env.today.daylightHours} h` : "—"} />
                  <Stat label="Sunshine" value={env.today?.sunshineHours != null ? `${env.today.sunshineHours} h` : "—"} sub="today" />
                  <Stat label="UV max" value={env.today?.uvMax != null ? env.today.uvMax.toFixed(1) : "—"} />
                  <Stat label="Temp min/max" value={env.today?.tMinC != null && env.today?.tMaxC != null ? `${env.today.tMinC.toFixed(0)}/${env.today.tMaxC.toFixed(0)} °C` : "—"} />
                </div>
              </Section>
            ) : null}

            {env?.notes.length ? (
              <Section title="Data notes">
                <ul className="space-y-1">
                  {env.notes.map((n) => (
                    <li key={n} className="text-[10px] leading-snug text-mist/60">
                      · {n}
                    </li>
                  ))}
                </ul>
              </Section>
            ) : null}

            <Section title="Sources">
              <ul className="space-y-1">
                {(env?.sources ?? []).map((s) => (
                  <li key={s.url}>
                    <a href={s.url} target="_blank" rel="noreferrer" className="break-all text-[10px] leading-snug text-sky/70 underline decoration-sky/20">
                      {s.label}
                    </a>
                  </li>
                ))}
                {!env?.sources.length ? <li className="text-[10px] text-mist/50">No live sources loaded.</li> : null}
              </ul>
            </Section>
          </>
        ) : null}

        {tab === "score" ? (
          <>
            {assessment ? <AssessmentView assessment={assessment} showRisks={false} /> : <div className="px-4 py-4 text-[11px] text-mist">Score unavailable for this site.</div>}
            {site.confidence.capNote ? (
              <div className="px-4 pb-4">
                <Callout tone="warn">{site.confidence.capNote}</Callout>
              </div>
            ) : null}
          </>
        ) : null}

        {tab === "risk" ? (
          <div className="px-4 py-3">
            {assessment ? (
              <>
                <p className="mb-2 text-[10px] leading-snug text-mist/60">
                  Rules applied to this habitat&apos;s salinity, pH and temperature. General engineering guidance — inspect the actual site before specifying materials.
                </p>
                <ul className="space-y-1.5">
                  {assessment.risks.map((r) => (
                    <li key={r.key} className="rounded-lg border border-line/70 bg-deep/50 p-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-medium text-foam">{r.title}</span>
                        <span
                          className={`rounded border px-1.5 py-0.5 text-[9px] uppercase tracking-wider ${
                            r.severity === "high" ? "border-rose/40 bg-rose/10 text-rose" : r.severity === "moderate" ? "border-amber/40 bg-amber/10 text-amber" : "border-line text-mist"
                          }`}
                        >
                          {r.severity}
                        </span>
                      </div>
                      <p className="mt-1 text-[10px] leading-relaxed text-mist/75">{r.detail}</p>
                      <p className="mt-1 text-[9px] text-mist/45">{r.basis}</p>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="text-[11px] text-mist">Risk guidance needs the site assessment.</p>
            )}
          </div>
        ) : null}

        {tab === "history" ? (
          <div className="px-4 py-3">
            <div className="mb-2 flex items-center justify-between">
              <div>
                <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-mist">Revision history</h3>
                <p className="text-[10px] text-mist/60">
                  {site.revisionCount} revision{site.revisionCount === 1 ? "" : "s"} · latest is revision {site.currentRevision}
                </p>
              </div>
              <button type="button" onClick={onHistory} className="rounded border border-line px-2 py-1 text-[10px] text-mist hover:border-aqua/50">
                open diffs
              </button>
            </div>
            <div className="space-y-1">
              {Array.from({ length: Math.min(site.revisionCount, 12) }, (_, i) => site.currentRevision - i).map((rev) => (
                <button
                  key={rev}
                  type="button"
                  onClick={() => {
                    onHistory();
                    onOpenRevision(rev);
                  }}
                  className="flex w-full items-center justify-between rounded border border-line/60 bg-deep/40 px-2 py-1.5 text-left text-[10px] text-mist hover:border-aqua/50 hover:text-foam"
                >
                  <span>revision {rev}</span>
                  <span className="text-mist/50">view diff</span>
                </button>
              ))}
            </div>
            <p className="mt-2 text-[10px] leading-snug text-mist/50">
              Reverting does not delete history: it appends a new revision that restores the older content, so every change stays auditable.
            </p>
          </div>
        ) : null}

        <div className="h-4" />
      </div>
    </div>
  );
}
