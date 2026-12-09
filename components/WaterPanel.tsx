"use client";

import type { WaterBody } from "@/lib/water-body";
import { formatArea, osmFacts } from "@/lib/water-body";
import { nearestEvidence, evidenceWithin } from "@/lib/evidence";
import { genusLabel } from "@/lib/genera";
import { formatCount } from "@/lib/format";
import { Badge, Callout, Section, Stat } from "./ui";

export type WaterUiState =
  | { state: "idle" }
  | { state: "loading"; lat: number; lon: number }
  | { state: "none"; lat: number; lon: number; message: string }
  | { state: "error"; lat: number; lon: number; message: string }
  | { state: "ready"; lat: number; lon: number; body: WaterBody };

export default function WaterPanel({
  state,
  onClose,
  onAssess,
  onFly,
}: {
  state: WaterUiState;
  onClose: () => void;
  onAssess: (lat: number, lon: number) => void;
  onFly: (lat: number, lon: number) => void;
}) {
  const point = state.state === "idle" ? null : { lat: state.lat, lon: state.lon };
  const nearby = point ? evidenceWithin(point.lat, point.lon, 300).slice(0, 4) : [];
  const nearest = point ? nearestEvidence(point.lat, point.lon, 300) : null;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-start justify-between border-b border-line/80 px-4 py-3">
        <div>
          <div className="flex items-center gap-1.5">
            <Badge tone="aqua">OSM water</Badge>
            <Badge tone="neutral">area</Badge>
          </div>
          <h2 className="mt-1 text-sm font-semibold text-foam">
            {state.state === "ready" ? state.body.name ?? state.body.kindLabel : "Water body"}
          </h2>
          <p className="tabular text-[10px] text-mist/60">
            {point ? `${point.lat.toFixed(4)}, ${point.lon.toFixed(4)}` : "Click a lake or sea on the map"}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close water panel"
          className="rounded px-1.5 py-0.5 text-mist/70 hover:bg-line/40 hover:text-foam"
        >
          ✕
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {state.state === "idle" ? (
          <div className="px-4 py-5 text-[11px] leading-relaxed text-mist/70">
            Click anywhere on the globe to look up the enclosing OSM water polygon and its area.
          </div>
        ) : null}

        {state.state === "loading" ? (
          <div className="flex items-center gap-2 px-4 py-6 text-[11px] text-mist">
            <span className="h-2 w-2 animate-pulse rounded-full bg-aqua" />
            Asking OpenStreetMap for the polygon…
          </div>
        ) : null}

        {state.state === "none" ? (
          <div className="px-4 py-4">
            <Callout tone="warn">
              No mapped water polygon at this point. {state.message} A click on land does not mean there is no water nearby —
              OSM mapping and the reverse lookup are incomplete.
            </Callout>
            <div className="mt-2 flex flex-wrap gap-1.5">
              <button type="button" onClick={() => onAssess(state.lat, state.lon)} className="rounded-md border border-line bg-deep/60 px-2.5 py-1.5 text-[11px] text-foam hover:border-aqua/60">
                Rate this point
              </button>
              <button type="button" onClick={() => onFly(state.lat, state.lon)} className="rounded-md border border-line bg-deep/60 px-2.5 py-1.5 text-[11px] text-foam hover:border-aqua/60">
                Fly here
              </button>
            </div>
          </div>
        ) : null}

        {state.state === "error" ? (
          <div className="px-4 py-4">
            <Callout tone="warn">
              Water lookup failed: {state.message}. No area is invented when the polygon is unavailable.
            </Callout>
            <div className="mt-2 flex flex-wrap gap-1.5">
              <button type="button" onClick={() => onAssess(state.lat, state.lon)} className="rounded-md border border-line bg-deep/60 px-2.5 py-1.5 text-[11px] text-foam hover:border-aqua/60">
                Rate this point
              </button>
            </div>
          </div>
        ) : null}

        {state.state === "ready" ? (
          <WaterDetails body={state.body} onAssess={onAssess} onFly={onFly} nearby={nearby} nearest={nearest} />
        ) : null}
      </div>
    </div>
  );
}

function WaterDetails({
  body,
  onAssess,
  onFly,
  nearby,
  nearest,
}: {
  body: WaterBody;
  onAssess: (lat: number, lon: number) => void;
  onFly: (lat: number, lon: number) => void;
  nearby: { cluster: { records: number; primaryGenus: string; latestYear: number | null; salinityObs: number; waterTempObs: number; datasetCount: number }; distanceKm: number }[];
  nearest: { cluster: { records: number; primaryGenus: string; latestYear: number | null }; distanceKm: number } | null;
}) {
  const facts = osmFacts(body.tags);
  const tags = Object.entries(body.tags).filter(([key, value]) => value && !["natural", "name"].includes(key)).slice(0, 10);

  return (
    <>
      <Section title="Geometry" hint="computed from the OSM polygon">
        <div className="grid grid-cols-2 gap-2">
          <Stat label="Area" value={formatArea(body.areaKm2)} sub="spherical excess, not a degree shoelace" />
          <Stat label="Type" value={body.kindLabel} sub={body.tags.water ? `water=${body.tags.water}` : "OSM tag"} />
          <Stat label="OSM object" value={body.osmId ? `${body.osmType}/${body.osmId}` : "not returned"} />
          <Stat label="Centroid" value={`${body.centroid[1].toFixed(3)}, ${body.centroid[0].toFixed(3)}`} />
        </div>
        <p className="mt-2 text-[9px] leading-snug text-mist/50">
          This is the mapped OSM polygon, not a surveyed boundary. Seasonal extent, reservoirs and coastal water can differ from
          the basemap or the current shoreline.
        </p>
      </Section>

      <Section title="OSM facts" hint="tags, not an assessment">
        {facts.length ? (
          <ul className="space-y-1">
            {facts.map((fact) => (
              <li key={fact.label} className="text-[10px] leading-snug text-mist/75">
                <span className="text-foam">{fact.label}:</span> {fact.value}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[10px] leading-snug text-mist/55">No salinity, tidal or seasonality tags are attached to this object.</p>
        )}
        {tags.length ? (
          <details className="mt-2">
            <summary className="text-[10px] text-mist/60 hover:text-foam">Raw tags ({tags.length})</summary>
            <ul className="mt-1 space-y-0.5">
              {tags.map(([key, value]) => (
                <li key={key} className="tabular truncate text-[9px] text-mist/45">
                  {key}={value}
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </Section>

      <Section title="Occurrence evidence" hint="GBIF/OBIS, 300 km bound">
        {nearest ? (
          <div className="space-y-2">
            <p className="text-[11px] leading-relaxed text-foam">
              {formatCount(nearest.cluster.records)} target-genus records in a cluster {nearest.distanceKm.toFixed(0)} km away
              {nearest.cluster.latestYear ? ` · latest ${nearest.cluster.latestYear}` : ""}.
            </p>
            <p className="text-[10px] leading-snug text-mist/60">
              Primary genus: {genusLabel(nearest.cluster.primaryGenus)}. Records show where people sampled, not where algae are
              abundant. This is not a bloom observation and not a rare-species claim.
            </p>
            {nearby.length > 1 ? (
              <div className="space-y-1">
                {nearby.slice(1).map((entry) => (
                  <div key={`${entry.cluster.primaryGenus}-${entry.distanceKm}`} className="flex items-center justify-between gap-2 text-[10px] text-mist/60">
                    <span className="truncate">{genusLabel(entry.cluster.primaryGenus)}</span>
                    <span className="tabular shrink-0">
                      {formatCount(entry.cluster.records)} rec · {entry.distanceKm.toFixed(0)} km
                    </span>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        ) : (
          <p className="text-[10px] leading-snug text-mist/60">
            No target-genus cluster within 300 km. That is a coverage gap in the occurrence index, not proof that none exist.
          </p>
        )}
      </Section>

      <Section title="What this does not tell you">
        <ul className="space-y-1 text-[10px] leading-snug text-mist/60">
          <li>· Area is geometry, not habitat quality. No nutrients, temperature, salinity or species are measured here.</li>
          <li>· OSM water coverage is crowd-sourced and incomplete; a small pond may be missing entirely.</li>
          <li>· The map imagery is an archive mosaic, not a current picture of this water body.</li>
        </ul>
      </Section>

      <div className="flex flex-wrap gap-1.5 px-4 pb-4">
        <button type="button" onClick={() => onAssess(body.centroid[1], body.centroid[0])} className="rounded-md bg-aqua px-2.5 py-1.5 text-[11px] font-semibold text-abyss hover:brightness-110">
          Rate this water body
        </button>
        <button type="button" onClick={() => onFly(body.centroid[1], body.centroid[0])} className="rounded-md border border-line bg-deep/60 px-2.5 py-1.5 text-[11px] text-foam hover:border-aqua/60">
          Fly to centroid
        </button>
        <a href={body.osmUrl} target="_blank" rel="noreferrer" className="rounded-md border border-line bg-deep/60 px-2.5 py-1.5 text-[11px] text-sky/80 hover:border-sky/50">
          Open on OSM
        </a>
      </div>
      <p className="border-t border-line/60 px-4 py-2 text-[9px] text-mist/40">
        {body.source} · live lookup, cached 10 minutes
      </p>
    </>
  );
}
