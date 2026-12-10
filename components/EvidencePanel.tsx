"use client";

import { useMemo } from "react";
import { EVIDENCE, EVIDENCE_META } from "@/lib/evidence";
import { GENERA, genusLabel } from "@/lib/genera";
import { otherCountryRecords } from "@/lib/other-cultures";
import speciesIndexFile from "@/data/species/index.json";
import taxaFile from "@/data/target-taxa.json";
import { formatCount } from "@/lib/format";
import { Badge, Callout, DownloadLinks } from "./ui";

interface ResolvedTaxon {
  source: string;
  name: string;
  total: number;
  datasetCount: number;
  usageKey: number | null;
  rank: string;
}

interface TargetTaxon {
  key: string;
  label: string;
  resolved: ResolvedTaxon[];
}

const TAXA = (taxaFile as unknown as { taxa: TargetTaxon[]; generatedAt: string }).taxa;
const TAXA_GENERATED = (taxaFile as unknown as { generatedAt: string }).generatedAt;
const SPECIES_INDEX = speciesIndexFile as unknown as {
  taxa: { targetKey: string; globalGeoreferencedRecords: number | null; countryCount: number }[];
};

/**
 * The GBIF/OBIS evidence view.
 *
 * Every number here is an aggregate of harvested occurrence records. There is
 * no modelled "thrives" score in this panel on purpose: record density is
 * sampling effort as much as biology, and the panel says so. No rare-species
 * claim is possible because no occurrence dataset of that kind is connected.
 */
export default function EvidencePanel({
  selectedIndex,
  onSelect,
  onClose,
  colorByGenus,
  onToggleColors,
  genusFilter,
  onGenusFilter,
  area,
  onClearArea,
}: {
  selectedIndex: number | null;
  onSelect: (index: number) => void;
  onClose: () => void;
  colorByGenus: boolean;
  onToggleColors: () => void;
  genusFilter: string;
  onGenusFilter: (value: string) => void;
  area?: { label: string; indices: number[]; nearestKm?: number | null; approximate?: boolean } | null;
  onClearArea?: () => void;
}) {
  const selected = selectedIndex != null ? EVIDENCE[selectedIndex] : null;

  const rows = useMemo(() => {
    const base = area
      ? area.indices.map((index) => ({ cluster: EVIDENCE[index], index })).filter((row) => Boolean(row.cluster))
      : EVIDENCE.map((cluster, index) => ({ cluster, index }));
    const filtered = genusFilter ? base.filter((row) => row.cluster.primaryGenus === genusFilter) : base;
    return [...filtered].sort((a, b) => b.cluster.records - a.cluster.records);
  }, [genusFilter, area]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-start justify-between border-b border-line/80 px-4 py-3">
        <div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge tone="aqua">{area ? "search area" : "GBIF + OBIS"}</Badge>
            <Badge tone="amber">
              {area ? `${area.indices.length} habitat${area.indices.length === 1 ? "" : "s"}` : `${formatCount(EVIDENCE_META.totalRecords)} records`}
            </Badge>
            <Badge tone="neutral">{area ? "no rank cut" : `${EVIDENCE_META.count} clusters`}</Badge>
          </div>
          <h2 className="mt-1 text-sm font-semibold text-foam">
            {area ? `Every recorded habitat touching ${area.label}` : "Where the target genera were recorded"}
          </h2>
          <p className="text-[10px] text-mist/60">
            {area
              ? `${area.indices.length === 1 ? "The" : "All"} ${area.indices.length} cluster${area.indices.length === 1 ? "" : "s"} whose footprint touches this ${area.approximate ? "search box (bbox approximation)" : "area"} · sorted by records, every one listed`
              : `Harvested ${EVIDENCE_META.generatedAt.slice(0, 10)} · ${EVIDENCE_META.clusterRadiusKm} km clusters`}
          </p>
          <DownloadLinks
            className="mt-1.5"
            links={[
              {
                label: "CSV",
                href: "/api/export/occurrences?format=csv",
                title: "The 0.5° occurrence cells behind this map, with record counts and provenance, as CSV",
              },
              {
                label: "GeoJSON",
                href: "/api/export/occurrences?format=geojson",
                title: "The 0.5° occurrence cells behind this map, with record counts and provenance, as GeoJSON",
              },
            ]}
          />
          {area && onClearArea ? (
            <button type="button" onClick={onClearArea} className="mt-1 text-[9px] text-sky/70 underline decoration-sky/30 hover:text-sky">
              Clear area filter · show all {EVIDENCE_META.count}
            </button>
          ) : null}
        </div>
        <button type="button" onClick={onClose} aria-label="Close evidence panel" className="rounded px-1.5 py-0.5 text-mist/70 hover:bg-line/40 hover:text-foam">
          ✕
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {selected ? (
          <ClusterDetail cluster={selected} onFly={() => onSelect(selectedIndex as number)} />
        ) : (
          <div className="px-4 py-3">
            <Callout tone="info">
              {area ? (
                <>
                  This is {area.indices.length === 1 ? "the one harvested cluster" : `every one of the ${area.indices.length} harvested clusters`} whose measured
                  footprint intersects {area.label}
                  {area.approximate ? "'s search box (Nominatim bounding box, not the place boundary)" : ""}. No top-N cut and no rank threshold: green dots on the map are this exact set. If the count is zero, the
                  nearest cluster is{" "}
                  {area.nearestKm != null ? `${Math.round(area.nearestKm).toLocaleString("en-US")} km away` : "not available"} — a sampling gap, not proof
                  that nothing lives there.
                </>
              ) : (
                <>
                  This layer is real occurrence evidence, not a habitat score. It shows where ten target genera have been recorded; the absence of a pin is a
                  sampling gap, not proof that a genus is absent.
                </>
              )}
            </Callout>
          </div>
        )}

        <section className="border-t border-line/70 px-4 py-3">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <h3 className="text-[10px] font-semibold uppercase tracking-[0.14em] text-mist">Target taxa</h3>
            <span className="text-[9px] text-mist/45">10 genera · GBIF + OBIS</span>
          </div>
          <div className="overflow-x-auto rounded-lg border border-line/70">
            <table className="w-full border-collapse text-left text-[9px]">
              <thead>
                <tr className="bg-deep/70 text-[8px] uppercase tracking-wider text-mist/60">
                  <th className="px-2 py-1.5 font-medium">Genus</th>
                  <th className="px-2 py-1.5 text-right font-medium">GBIF total</th>
                  <th className="px-2 py-1.5 text-right font-medium">Datasets</th>
                  <th className="px-2 py-1.5 text-right font-medium">OBIS total</th>
                </tr>
              </thead>
              <tbody>
                {TAXA.map((taxon) => {
                  const gbif = taxon.resolved.filter((row) => row.source === "GBIF");
                  const obis = taxon.resolved.filter((row) => row.source === "OBIS");
                  const gbifTotal = gbif.reduce((sum, row) => sum + (row.total || 0), 0);
                  const gbifDatasets = gbif.reduce((sum, row) => sum + (row.datasetCount || 0), 0);
                  const obisTotal = obis.reduce((sum, row) => sum + (row.total || 0), 0);
                  return (
                    <tr key={taxon.key} className="border-t border-line/40">
                      <td className="px-2 py-1.5 text-foam">{taxon.label}</td>
                      <td className="tabular px-2 py-1.5 text-right text-mist/80">{formatCount(gbifTotal)}</td>
                      <td className="tabular px-2 py-1.5 text-right text-mist/60">{gbifDatasets}</td>
                      <td className="tabular px-2 py-1.5 text-right text-mist/80">{formatCount(obisTotal)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="mt-1 text-[8px] leading-snug text-mist/40">
            Totals are archive-wide counts resolved by <code>scripts/fetch-occurrences.mjs</code>, not the number mapped. The map harvest took up to 300
            records per taxon per source ({TAXA_GENERATED.slice(0, 10)}).
          </p>
        </section>

        <section className="border-t border-line/70 px-4 py-3">
          <div className="mb-2 flex flex-wrap items-center gap-1.5">
            <label htmlFor="evidence-genus" className="text-[9px] uppercase tracking-wider text-mist/55">
              Genus
            </label>
            <select
              id="evidence-genus"
              value={genusFilter}
              onChange={(event) => onGenusFilter(event.target.value)}
              className="rounded border border-line bg-panel px-1.5 py-1 text-[10px] text-foam"
            >
              <option value="">all ten genera</option>
              {GENERA.map((genus) => (
                <option key={genus.id} value={genus.id}>
                  {genus.label}
                </option>
              ))}
            </select>

          </div>

          <div className="space-y-1">
            {rows.map(({ cluster, index }) => {
              return (
                <button
                  key={`${cluster.lat}-${cluster.lon}-${cluster.primaryGenus}`}
                  type="button"
                  onClick={() => onSelect(index)}
                  className={`flex w-full items-center gap-2 rounded-md border px-2 py-1.5 text-left transition ${
                    selectedIndex === index ? "border-aqua/50 bg-aqua/10" : "border-line/50 bg-deep/30 hover:border-aqua/40"
                  }`}
                >
                  {area ? <span className="h-2 w-2 shrink-0 rounded-full bg-[#22c55e] shadow-[0_0_8px_rgba(34,197,94,0.6)]" aria-hidden /> : null}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[10px] text-foam">
                      {[cluster.region, cluster.country].filter(Boolean).join(", ") || "Open water"} · {genusLabel(cluster.primaryGenus)}
                    </span>
                    <span className="tabular block text-[8px] text-mist/50">
                      {cluster.latestYear ? `${cluster.earliestYear ?? "?"}–${cluster.latestYear}` : "year not reported"} · {cluster.datasetCount} datasets ·{" "}
                      {cluster.lat.toFixed(2)}, {cluster.lon.toFixed(2)}
                    </span>
                  </span>
                  <span className="tabular shrink-0 text-[11px] text-amber">{formatCount(cluster.records)}</span>
                </button>
              );
            })}
          </div>

          {rows.length === 0 ? (
            <p className="py-2 text-[10px] text-mist/55">
              {area
                ? genusFilter
                  ? "No cluster in this area has this primary genus. That is a sampling gap, not evidence of absence."
                  : "No harvested cluster footprint touches this search area. That is a sampling gap, not evidence of absence."
                : "No cluster has this primary genus."}
            </p>
          ) : null}
        </section>

        <section className="border-t border-line/70 px-4 py-3">
          <h3 className="mb-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-mist">What is not covered</h3>
          <ul className="space-y-1 text-[9px] leading-snug text-mist/55">
            <li>· The harvest is capped at 300 records per taxon per source. Clusters show where records exist, not a complete census.</li>
            <li>· A cluster centre is a group of records, not a sampling station or a confirmed population.</li>
            <li>· Records measure sampling effort: well-studied coasts look richer regardless of biology.</li>
            <li>· No rare-species, IUCN, abundance or bloom dataset is connected. No such claim is made.</li>
            <li>· Occurrence records are not measurements of salinity, temperature or nutrients; only the attached observations are shown.</li>
          </ul>
        </section>
      </div>
    </div>
  );
}

/**
 * The same genus, recorded in other countries. Built from the committed
 * GBIF + OBIS cluster index, with the species profile totals as context. No
 * record is invented and an empty answer says so.
 */
function OtherCultures({ cluster }: { cluster: (typeof EVIDENCE)[number] }) {
  const result = otherCountryRecords(cluster, EVIDENCE, 10);
  const genus = result.genus ? genusLabel(result.genus) : "this genus";
  const profiles = result.genus
    ? SPECIES_INDEX.taxa.filter((entry) => entry.targetKey === result.genus)
    : [];
  const globalRecords = profiles.reduce((sum, entry) => sum + (entry.globalGeoreferencedRecords ?? 0), 0);
  const profileCountries = profiles.reduce((max, entry) => Math.max(max, entry.countryCount), 0);

  return (
    <section className="mt-2 border-t border-line/60 pt-2">
      <div className="flex items-baseline justify-between gap-2">
        <h4 className="text-[9px] font-semibold uppercase tracking-[0.14em] text-aqua/80">Microalgae from other cultures</h4>
        <span className="shrink-0 text-[8px] text-mist/40">GBIF + OBIS</span>
      </div>
      <p className="mt-0.5 text-[9px] leading-snug text-mist/50">
        The same genus, {genus}, as recorded in other countries. The target set is genus-level.
      </p>

      {result.originUnknown ? (
        <p className="mt-1.5 text-[9px] leading-snug text-mist/60">
          This record names no country, so a same-genus comparison by country cannot be made.
        </p>
      ) : result.entries.length === 0 ? (
        <p className="mt-1.5 text-[9px] leading-snug text-mist/60">
          No other country has a GBIF/OBIS record of {genus} in this index. That is a gap in the record set, not proof that it is
          absent.
        </p>
      ) : (
        <>
          <ul className="mt-1.5 space-y-1">
            {result.entries.map((entry) => (
              <li
                key={`${entry.country}-${entry.region ?? ""}-${entry.latestYear ?? ""}-${entry.records}`}
                className="rounded-md border border-line/40 bg-deep/30 px-2 py-1"
              >
                <div className="flex items-baseline gap-1.5">
                  <span className="truncate text-[10px] text-foam">{entry.country}</span>
                  {entry.region ? <span className="truncate text-[9px] text-mist/45">{entry.region}</span> : null}
                  <span className="tabular ml-auto shrink-0 text-[9px] text-amber">{formatCount(entry.records)}</span>
                </div>
                <p className="tabular text-[8px] text-mist/50">
                  {entry.source} · {entry.latestYear ? `latest record ${entry.latestYear}` : "no date in the record"}
                  {entry.earliestYear && entry.earliestYear !== entry.latestYear ? ` · from ${entry.earliestYear}` : ""}
                </p>
              </li>
            ))}
          </ul>
          <p className="mt-1 text-[8px] leading-snug text-mist/40">
            Showing {result.entries.length} of {result.total} record groups in {result.countries.length} other countr
            {result.countries.length === 1 ? "y" : "ies"}. A count is records, not abundance.
            {globalRecords > 0
              ? ` Species profiles: ${formatCount(globalRecords)} georeferenced GBIF records for this target genus, in at least ${profileCountries} countries (top-country facet, a lower bound).`
              : ""}
          </p>
        </>
      )}
    </section>
  );
}

function ClusterDetail({ cluster, onFly }: { cluster: (typeof EVIDENCE)[number]; onFly: () => void }) {
  const genera = Object.entries(cluster.genera).sort((a, b) => b[1] - a[1]);
  const totalGenera = genera.reduce((sum, [, count]) => sum + count, 0);

  return (
    <section className="border-b border-line/70 px-4 py-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge tone="amber">data-derived</Badge>
            <Badge tone="neutral">cluster</Badge>
          </div>
          <h3 className="mt-1 text-sm font-semibold text-foam">
            {[cluster.region, cluster.country].filter(Boolean).join(", ") || "Open-water cluster"}
          </h3>
          <p className="tabular text-[10px] text-mist/60">
            {cluster.lat.toFixed(4)}, {cluster.lon.toFixed(4)} · footprint {cluster.radiusKm} km
          </p>
        </div>
        <button type="button" onClick={onFly} className="shrink-0 rounded-md border border-line bg-deep/60 px-2 py-1 text-[10px] text-foam hover:border-aqua/60">
          Fly here
        </button>
      </div>

      <dl className="mt-2 grid grid-cols-3 gap-2 text-[10px]">
        <div>
          <dt className="text-[8px] uppercase tracking-wider text-mist/50">Records</dt>
          <dd className="tabular text-sm text-amber">{formatCount(cluster.records)}</dd>
        </div>
        <div>
          <dt className="text-[8px] uppercase tracking-wider text-mist/50">Datasets</dt>
          <dd className="tabular text-sm text-foam">{cluster.datasetCount}</dd>
        </div>
        <div>
          <dt className="text-[8px] uppercase tracking-wider text-mist/50">Years</dt>
          <dd className="tabular text-sm text-foam">
            {cluster.latestYear ? `${cluster.earliestYear ?? "?"}–${cluster.latestYear}` : "—"}
          </dd>
        </div>
        <div>
          <dt className="text-[8px] uppercase tracking-wider text-mist/50">Sources</dt>
          <dd className="text-foam">
            {Object.entries(cluster.sources)
              .map(([source, count]) => `${source} ${formatCount(count)}`)
              .join(" · ") || "—"}
          </dd>
        </div>
        <div>
          <dt className="text-[8px] uppercase tracking-wider text-mist/50">Salinity obs</dt>
          <dd className="text-foam">{cluster.salinityObs || 0}</dd>
        </div>
        <div>
          <dt className="text-[8px] uppercase tracking-wider text-mist/50">Temp obs</dt>
          <dd className="text-foam">{cluster.waterTempObs || 0}</dd>
        </div>
      </dl>

      <div className="mt-2">
        <div className="mb-1 text-[8px] uppercase tracking-wider text-mist/50">Genus composition</div>
        <div className="space-y-1">
          {genera.map(([genus, count]) => (
            <div key={genus} className="flex items-center gap-2">
              <span className="w-24 shrink-0 truncate text-[9px] text-mist/75">{genusLabel(genus)}</span>
              <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-line/60">
                <div className="h-full rounded-full bg-amber/80" style={{ width: `${(count / Math.max(1, totalGenera)) * 100}%` }} />
              </div>
              <span className="tabular w-8 text-right text-[9px] text-mist/70">{count}</span>
            </div>
          ))}
        </div>
      </div>

      <p className="mt-2 text-[9px] leading-snug text-mist/45">
        Aggregate of real harvested records. A cluster centre is not a station, a bloom, or proof of a species at this exact point. Attached salinity and
        temperature medians appear only when OBIS supplied observations.
      </p>

      <OtherCultures cluster={cluster} />
    </section>
  );
}
