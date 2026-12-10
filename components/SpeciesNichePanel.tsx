"use client";

import type { NichePayload, NicheSpecies } from "@/lib/niche";
import { DownloadLinks } from "./ui";

interface Props {
  options: NicheSpecies[];
  selectedId: string;
  onSelect: (id: string) => void;
  layerOn: boolean;
  onToggleLayer: () => void;
  data: NichePayload | null;
  loading: boolean;
  error: string | null;
  onClose: () => void;
}

const SPECIES_OPTIONS = "Species";
const GENUS_OPTIONS = "Genus";

/**
 * Species niche panel. One species at a time, two separate things on the map:
 * the environment layer (5° cells, WOA18 salinity and temperature plus the
 * solar season) and the cleaned occurrence records. The layer has its own
 * switch and starts off. Nothing here changes the headline index.
 */
export default function SpeciesNichePanel({
  options,
  selectedId,
  onSelect,
  layerOn,
  onToggleLayer,
  data,
  loading,
  error,
  onClose,
}: Props) {
  const selected = options.find((entry) => entry.id === selectedId) ?? options[0] ?? null;
  const summary = data?.summary ?? null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-start justify-between gap-2 border-b border-line/80 px-4 py-3">
        <div className="min-w-0">
          <div className="text-[10px] uppercase tracking-[0.16em] text-violet">Species niche</div>
          <h2 className="mt-0.5 truncate text-sm font-semibold text-foam">{selected?.label ?? "Pick a species"}</h2>
          <p className="text-[10px] text-mist/60">Ocean climate fit, kept apart from records</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close species panel"
          className="shrink-0 rounded px-1.5 py-0.5 text-mist/70 hover:bg-line/40 hover:text-foam"
        >
          ✕
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        <label className="block text-[10px] uppercase tracking-[0.14em] text-mist/70" htmlFor="niche-species">
          Species or genus
        </label>
        <select
          id="niche-species"
          value={selectedId}
          onChange={(event) => onSelect(event.target.value)}
          className="mt-1 w-full rounded-lg border border-line bg-deep/70 px-2.5 py-2 text-[12px] text-foam outline-none focus:border-aqua/60"
        >
          <optgroup label={SPECIES_OPTIONS}>
            {options
              .filter((entry) => entry.kind === "species")
              .map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.label}
                </option>
              ))}
          </optgroup>
          <optgroup label={GENUS_OPTIONS}>
            {options
              .filter((entry) => entry.kind === "genus")
              .map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.label}
                </option>
              ))}
          </optgroup>
        </select>

        <button
          type="button"
          role="switch"
          aria-checked={layerOn}
          onClick={onToggleLayer}
          className={`mt-2.5 flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left transition ${
            layerOn ? "border-violet/60 bg-violet/10" : "border-line bg-deep/40 hover:border-violet/40"
          }`}
        >
          <span className="min-w-0">
            <span className="block text-[11px] font-medium text-foam">Show suitability layer</span>
            <span className="block text-[10px] leading-snug text-mist/60">
              Off by default. Cells show where the climate fits this species.
            </span>
          </span>
          <span
            className={`relative h-5 w-9 shrink-0 rounded-full border transition ${
              layerOn ? "border-violet/70 bg-violet/40" : "border-line bg-deep"
            }`}
            aria-hidden
          >
            <span
              className={`absolute top-0.5 h-3.5 w-3.5 rounded-full bg-foam transition-all ${layerOn ? "left-[18px]" : "left-0.5"}`}
            />
          </span>
        </button>

        {data ? (
          <DownloadLinks
            className="mt-2"
            label="Download layer"
            links={[
              {
                label: "CSV",
                href: `/api/export/niche?species=${encodeURIComponent(data.species.id)}&format=csv`,
                title: "Every 5° cell with its fit and water fraction, with provenance, as CSV",
              },
              {
                label: "GeoJSON",
                href: `/api/export/niche?species=${encodeURIComponent(data.species.id)}&format=geojson`,
                title: "Every 5° cell with its fit and water fraction, with provenance, as GeoJSON",
              },
            ]}
          />
        ) : null}

        {error ? (
          <p className="mt-3 rounded-lg border border-rose/40 bg-rose/10 px-3 py-2 text-[11px] leading-snug text-rose">
            {error}
          </p>
        ) : null}

        {loading && !data ? (
          <p className="mt-3 flex items-center gap-2 text-[11px] text-mist">
            <span className="h-2 w-2 animate-pulse rounded-full bg-violet" /> Reading the climate grid and the cleaned records…
          </p>
        ) : null}

        {summary ? (
          <>
            <section className="mt-3 rounded-lg border border-line/80 bg-deep/40 p-3">
              <h3 className="text-[10px] font-semibold uppercase tracking-[0.14em] text-mist">In plain words</h3>
              <p className="mt-1.5 text-[12px] leading-relaxed text-foam/90">{summary.text}</p>
            </section>

            <dl className="mt-3 grid grid-cols-3 gap-2 text-center">
              <div className="rounded-lg border border-line/70 bg-deep/40 px-1.5 py-2">
                <dt className="text-[9px] uppercase tracking-wider text-mist/60">Ocean area fit</dt>
                <dd className="tabular text-sm text-foam">
                  {summary.suitableAreaPct == null ? "—" : `${Math.round(summary.suitableAreaPct)}%`}
                </dd>
              </div>
              <div className="rounded-lg border border-line/70 bg-deep/40 px-1.5 py-2">
                <dt className="text-[9px] uppercase tracking-wider text-mist/60">Cells fitting</dt>
                <dd className="tabular text-sm text-foam">
                  {summary.suitableCells}
                  <span className="text-[9px] text-mist/50">/{summary.cellsAssessed}</span>
                </dd>
              </div>
              <div className="rounded-lg border border-line/70 bg-deep/40 px-1.5 py-2">
                <dt className="text-[9px] uppercase tracking-wider text-mist/60">Records agree</dt>
                <dd className="tabular text-sm text-foam">
                  {summary.agreementPct == null ? "—" : `${summary.agreementPct}%`}
                </dd>
              </div>
            </dl>
            <p className="mt-1.5 text-[9px] leading-snug text-mist/50">
              The share is water-weighted: each 5° square counts for cos(latitude) × its water part only, so a mostly-land square counts less. A faint square is the grid fading, not a coastline.
            </p>

            <div className="mt-3 rounded-lg border border-line/70 bg-deep/40 p-2.5">
              <div className="text-[9px] uppercase tracking-[0.14em] text-mist/60">Map key</div>
              <ul className="mt-1 space-y-1 text-[10px] leading-tight text-mist/80">
                <li className="flex items-center gap-1.5">
                  <span className="h-2.5 w-3.5 rounded-sm border border-[#22c55e]/70 bg-[#22c55e]/30" aria-hidden />
                  Environment fits (fit ≥ 0.5)
                </li>
                <li className="flex items-center gap-1.5">
                  <span className="h-2.5 w-3.5 rounded-sm border border-[#22c55e]/40 bg-[#22c55e]/10" aria-hidden />
                  Marginal (0.3–0.5)
                </li>
                <li className="flex items-center gap-1.5">
                  <span className="h-2.5 w-3.5 rounded-sm border border-[#22c55e]/20 bg-[#22c55e]/5" aria-hidden />
                  Fainter square = less water (grid fade, not a coastline)
                </li>
                <li className="flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full bg-[#c084fc]" aria-hidden />
                  Cleaned occurrence records
                </li>
              </ul>
            </div>

            {summary.bestKnown.length ? (
              <section className="mt-3">
                <h3 className="text-[10px] font-semibold uppercase tracking-[0.14em] text-mist">Best-known places</h3>
                <ul className="mt-1 space-y-0.5 text-[11px] text-mist/80">
                  {summary.bestKnown.map((place) => (
                    <li key={place.label} className="flex items-baseline justify-between gap-2">
                      <span className="min-w-0 truncate">{place.label}</span>
                      <span className="tabular shrink-0 text-mist/60">{place.records} cleaned</span>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}

            <section className="mt-3 border-t border-line/60 pt-2">
              <h3 className="text-[10px] font-semibold uppercase tracking-[0.14em] text-mist">Niche used</h3>
              <p className="mt-1 text-[10px] leading-snug text-mist/70">
                Salinity {summary.niche.salinityPsu[0]}–{summary.niche.salinityPsu[1]} PSU · temperature {summary.niche.tempC[0]}–
                {summary.niche.tempC[1]} °C · solar season at that latitude. Fit is the lowest of the three.
              </p>
              <p className="mt-1 text-[10px] leading-snug text-mist/55">{selected?.note}</p>
              <p className="mt-1 text-[10px] leading-snug text-mist/55">
                The layer is sea-surface only, so a freshwater genus cannot be judged by its sea fit.
              </p>
            </section>

            <details className="mt-2.5 rounded-lg border border-line/60 bg-deep/30 px-2.5 py-2">
              <summary className="cursor-pointer text-[10px] uppercase tracking-[0.12em] text-mist/70">
                Where these numbers come from
              </summary>
              <div className="mt-1.5 space-y-1 text-[10px] leading-snug text-mist/60">
                <p>
                  Layer: {data?.grid.product}. {data?.grid.statistic}. Published by {data?.grid.publisher}.
                </p>
                <p>
                  Records: GBIF + OBIS harvest, {data?.recordsRaw ?? 0} raw rows for this selection, {data?.recordsKept ?? 0} kept after
                  cleaning duplicates, genus-only rows and bad coordinates.
                </p>
                <ul className="list-disc space-y-0.5 pl-4">
                  {(data?.notes ?? []).map((note) => (
                    <li key={note}>{note}</li>
                  ))}
                </ul>
                <p className="tabular break-words text-[9px] text-mist/40">
                  {data?.grid.sourceUrls.salinity} · {data?.grid.sourceUrls.temperature}
                </p>
              </div>
            </details>
          </>
        ) : null}
      </div>
    </div>
  );
}
