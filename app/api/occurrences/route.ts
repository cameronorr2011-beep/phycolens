import { NextResponse } from "next/server";
import { fetchGbifOccurrences } from "@/lib/gbif-live";
import { bboxAreaKm2, bboxCenter, bboxSizeKm, parseBBox } from "@/lib/sources";
import { cleanOccurrences, effortAround } from "@/lib/occurrence-quality";
import { fingerprint, rateLimit } from "@/lib/api";
import { cacheControlFor, isFreshRequest, liveFreshness, lookupPrecomputed, precomputedSourceResult } from "@/lib/precomputed";
import type { PrecomputedHit } from "@/lib/precomputed";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function intParam(url: URL, name: string): number | null {
  const raw = url.searchParams.get(name);
  if (raw == null || raw === "") return null;
  const value = Number(raw);
  return Number.isFinite(value) ? Math.round(value) : null;
}

/**
 * GET /api/occurrences?bbox=west,south,east,north[&yearFrom=][&yearTo=][&maxRecords=][&fresh=1]
 *
 * GBIF occurrences for the searched box, restricted to the target genera in
 * data/target-taxa.json. When a precomputed box covers the searched area, the
 * precomputed counts answer instead — and the payload says so, and says that it
 * carries counts rather than records. `?fresh=1` (or a year/record-cap override)
 * goes live.
 *
 * Whatever the mode, a zero is explained: `emptyReason` names whether GBIF held
 * no records for these genera or the call could not return the ones it matched.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const budget = rateLimit(`occurrences:${await fingerprint(request, "occurrences")}`, 40, 10 * 60 * 1000);
  if (!budget.ok) {
    return NextResponse.json(
      { error: "Too many occurrence queries from this client. Try again shortly." },
      { status: 429, headers: { "retry-after": String(budget.retryAfter) } },
    );
  }

  const parsed = parseBBox(url.searchParams.get("bbox"));
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.message }, { status: 400 });
  }

  const yearFrom = intParam(url, "yearFrom");
  const yearTo = intParam(url, "yearTo");
  const maxRecords = intParam(url, "maxRecords");
  const liveOnly = [yearFrom != null ? "yearFrom" : null, yearTo != null ? "yearTo" : null, maxRecords != null ? "maxRecords" : null].filter(Boolean) as string[];
  const wantsLive = isFreshRequest(url.searchParams) || liveOnly.length > 0;

  if (!wantsLive) {
    const hit = await lookupPrecomputed({ bbox: parsed.bbox });
    if (hit) {
      return NextResponse.json(precomputedPayload(hit, parsed.bbox), {
        headers: { "cache-control": cacheControlFor(hit.freshness), "x-phycolens-answer": "precomputed" },
      });
    }
  }

  const result = await fetchGbifOccurrences({
    bbox: parsed.bbox,
    years: yearFrom != null || yearTo != null ? { from: yearFrom, to: yearTo } : null,
    maxRecords: maxRecords ?? undefined,
  });

  if (!result.ok) {
    return NextResponse.json(
      { error: result.error.message, code: result.error.kind, source: result.error.source, meta: result.meta, mode: "live" },
      { status: result.error.status, headers: result.error.retryAfterSeconds ? { "retry-after": String(result.error.retryAfterSeconds) } : undefined },
    );
  }

  const data = result.data;
  // Clean the records this call actually returned, then measure effort in the
  // cell and its eight neighbours. The counts below therefore answer "what is
  // usable evidence here", not "how many rows did GBIF send".
  const cleaned = cleanOccurrences(
    data.records.map((record) => ({
      src: "GBIF",
      genus: record.genus ?? record.targetKey,
      taxonRank: record.taxonRank,
      scientificName: record.scientificName,
      lat: record.lat,
      lon: record.lon,
      eventDate: record.eventDate,
      year: record.year,
      datasetKey: record.datasetKey,
      issues: record.issues,
    })),
  );
  const center = bboxCenter(parsed.bbox);
  const effort = effortAround(cleaned.records, center.lat, center.lon);
  const quality = {
    ...effort,
    rawRecords: data.records.length,
    cleanedRecords: cleaned.records.length,
    cleaning: cleaned.report,
    note:
      "Applied to the records returned by this call, not to GBIF's full match count. Effort is counted in the box centre's cell and its eight neighbours, so a record far from the centre is not counted.",
  };
  const emptyReason =
    data.count > 0
      ? null
      : data.matchedTotal > 0
        ? `GBIF matched ${data.matchedTotal} record(s) for these genera but this call returned none (${data.cap.note}). That is a retrieval limit, not an absence of records.`
        : `GBIF holds no georeferenced PRESENT record for the ${data.perTaxon.length} queried target genera inside this box. That is an absence of records, not evidence that the organisms are absent from the water.`;

  return NextResponse.json(
    {
      occurrences: data,
      meta: result.meta,
      warnings: [
        ...result.warnings,
        `Records cleaned: ${cleaned.report.kept} of ${cleaned.report.input} kept ` +
          `(${cleaned.report.dropped.coordinate} coordinate problems, ${cleaned.report.dropped.coarseRank} genus-or-higher, ` +
          `${cleaned.report.dropped.duplicate} duplicates in ${cleaned.report.duplicateGroups} taxon-cell-day groups).`,
      ],
      quality,
      mode: "live",
      emptyReason,
      freshness: liveFreshness([{ source: "gbif", fetchedAt: result.meta.fetchedAt, cached: result.meta.cached }], result.meta.fetchedAt),
      liveCache: {
        state: result.meta.cached ? "hit" : "miss",
        note: result.meta.cached
          ? "Served from this instance's in-memory cache; GBIF was not asked again for this box."
          : "Fetched from GBIF for this call.",
      },
      precomputedSkipped: wantsLive
        ? { reason: isFreshRequest(url.searchParams) ? "fresh=1 was requested." : `Live-only parameter(s) present: ${liveOnly.join(", ")}.` }
        : { reason: "No precomputed box covers this area." },
    },
    { headers: { "cache-control": "public, max-age=60, s-maxage=300, stale-while-revalidate=600", "x-phycolens-answer": "live" } },
  );
}

/**
 * Precomputed counts for a searched box. The live endpoint's field names are kept
 * (`occurrences.count`, `perTaxon`, `datasetCount`, …) so a client does not need a
 * second parser, while `recordsIncluded: false`, `recordsOmitted` and
 * `emptyReason` prevent the empty `records` array from reading as "nothing there".
 */
function precomputedPayload(hit: PrecomputedHit, requested: { west: number; south: number; east: number; north: number }) {
  const { box, entry, freshness } = hit;
  const occ = box.summary.occurrences;
  const km = bboxSizeKm(box.bbox);
  const count = occ?.count ?? 0;

  return {
    occurrences: {
      status: count > 0 ? ("records" as const) : ("no_records" as const),
      bbox: box.bbox,
      bboxKm: { widthKm: Math.round(km.widthKm * 10) / 10, heightKm: Math.round(km.heightKm * 10) / 10, areaKm2: Math.round(bboxAreaKm2(box.bbox)) },
      years: null,
      records: [] as unknown[],
      recordsIncluded: false,
      recordsOmitted: {
        reason: "Precomputed boxes store counts, per-taxon totals and dataset counts, not individual records.",
        recordsUrl: `/api/occurrences?bbox=${box.bboxParam}&fresh=1`,
      },
      count,
      matchedTotal: occ?.matchedTotal ?? 0,
      perTaxon: occ?.perTaxon ?? [],
      skippedTaxa: [],
      datasetCount: occ?.datasetCount ?? 0,
      earliestYear: occ?.earliestYear ?? null,
      latestYear: occ?.latestYear ?? null,
      capped: occ?.capped ?? false,
      capHit: occ?.capHit ?? null,
      requestCount: 0,
      cap: {
        maxRecords: 0,
        pageSize: 0,
        maxRequests: 0,
        maxBboxSpanDeg: 0,
        ttlSeconds: 0,
        note: `No GBIF request was made: these counts were written into ${entry.url ?? "the box file"} when the box was precomputed. Add ?fresh=1 for records.`,
      },
      order: "counts only",
      portalUrl: `https://www.gbif.org/occurrence/search?has_coordinate=true&has_geospatial_issue=false`,
      taxaFileGeneratedAt: null,
      fetchedAt: occ?.fetchedAt ?? null,
      requestedBoxInside: hit.coverage.insideFraction,
      requestedBbox: requested,
    },
    meta: {
      source: "gbif" as const,
      label: "GBIF occurrence API (precomputed)",
      url: entry.url ?? "",
      fetchedAt: occ?.fetchedAt ?? box.generatedAt,
      cached: true,
      ttlSeconds: 0,
      durationMs: 0,
    },
    warnings: [
      "Served from the precomputed box file; no GBIF request was made for this call.",
      ...(freshness.stale ? [`This answer is stale: ${freshness.staleReasons.join(" ")}`] : []),
      ...(count === 0 ? ["A count of zero means GBIF held no georeferenced record for these genera in this box when the box was built."] : []),
    ],
    mode: "precomputed" as const,
    emptyReason:
      count > 0
        ? null
        : "The precomputed count for this box is zero: GBIF held no georeferenced PRESENT record for these target genera inside it. That is an absence of records, not evidence that the organisms are absent from the water.",
    freshness,
    precomputed: {
      key: box.key,
      name: box.name,
      bbox: box.bbox,
      generatedAt: box.generatedAt,
      command: box.command,
      coverage: hit.coverage,
      servedAt: entry.url ?? "",
      source: precomputedSourceResult("gbif", "GBIF occurrence API (precomputed)", occ ?? null, occ?.fetchedAt ?? box.generatedAt, entry.url ?? "").meta,
    },
  };
}
