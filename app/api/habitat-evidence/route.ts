import { NextResponse } from "next/server";
import { assessHabitat } from "@/lib/habitat-evidence";
import { parseBBox } from "@/lib/sources";
import { validLatLon } from "@/lib/geo";
import { USGS_CAPS } from "@/lib/usgs-water";
import { fingerprint, rateLimit } from "@/lib/api";
import { cacheControlFor, describePrecomputed, isFreshRequest, liveFreshness, lookupPrecomputed, precomputedSourceResult } from "@/lib/precomputed";
import type { PrecomputedHit } from "@/lib/precomputed";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Parameters that change the answer, so a precomputed box cannot serve them. */
const LIVE_ONLY_PARAMS = ["bbox", "from", "to", "maxCloud", "radiusKm", "maxRecords"];

/**
 * GET /api/habitat-evidence?lat=&lon[&bbox=][&radiusKm=][&from=][&to=][&maxCloud=][&fresh=1]
 *
 * The one call the UI needs: which of GBIF, USGS and Sentinel-2 answered, the
 * values they returned with their timestamps, what is missing, and a confidence
 * that counts the sources that actually produced values.
 *
 * A precomputed box that covers the point answers first, at the cost of one file
 * read. `?fresh=1`, or any parameter that changes the question (a different box,
 * a date range, another cloud limit), goes to the live path exactly as before.
 * Both paths say which they are in `mode` and `freshness`.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const budget = rateLimit(`habitat:${await fingerprint(request, "habitat")}`, 20, 10 * 60 * 1000);
  if (!budget.ok) {
    return NextResponse.json(
      { error: "Too many habitat-evidence requests from this client. Try again shortly." },
      { status: 429, headers: { "retry-after": String(budget.retryAfter) } },
    );
  }

  const coords = validLatLon(url.searchParams.get("lat"), url.searchParams.get("lon"));
  if (!coords) {
    return NextResponse.json({ error: "Provide numeric lat and lon (|lat| ≤ 85, |lon| ≤ 180)." }, { status: 400 });
  }

  let bbox = null;
  const bboxRaw = url.searchParams.get("bbox");
  if (bboxRaw) {
    const parsed = parseBBox(bboxRaw);
    if (!parsed.ok) return NextResponse.json({ error: parsed.message }, { status: 400 });
    bbox = parsed.bbox;
  }

  const radiusRaw = url.searchParams.get("radiusKm");
  const radiusKm = radiusRaw == null || radiusRaw === "" ? undefined : Number(radiusRaw);
  if (radiusKm != null && (!Number.isFinite(radiusKm) || radiusKm <= 0 || radiusKm > USGS_CAPS.maxRadiusKm)) {
    return NextResponse.json({ error: `radiusKm must be between 1 and ${USGS_CAPS.maxRadiusKm}.` }, { status: 400 });
  }

  const maxCloudRaw = url.searchParams.get("maxCloud");
  const maxCloudPct = maxCloudRaw == null || maxCloudRaw === "" ? undefined : Number(maxCloudRaw);
  if (maxCloudPct != null && (!Number.isFinite(maxCloudPct) || maxCloudPct <= 0 || maxCloudPct > 100)) {
    return NextResponse.json({ error: "maxCloud must be a percentage between 1 and 100." }, { status: 400 });
  }

  const liveOnly = LIVE_ONLY_PARAMS.filter((name) => {
    const value = url.searchParams.get(name);
    return value != null && value !== "";
  });
  const wantsLive = isFreshRequest(url.searchParams) || liveOnly.length > 0;

  if (!wantsLive) {
    const hit = await lookupPrecomputed({ lat: coords.lat, lon: coords.lon });
    if (hit) {
      return NextResponse.json(precomputedPayload(hit), {
        headers: { "cache-control": cacheControlFor(hit.freshness), "x-phycolens-answer": "precomputed" },
      });
    }
  }

  const result = await assessHabitat({
    lat: coords.lat,
    lon: coords.lon,
    bbox,
    radiusKm,
    from: url.searchParams.get("from"),
    to: url.searchParams.get("to"),
    maxCloudPct,
  });

  if (!result.ok) {
    return NextResponse.json(
      { error: result.error.message, code: result.error.kind, source: result.error.source, mode: "live" },
      { status: result.error.status },
    );
  }

  const cached = result.sources.occurrences.meta.cached && result.sources.water.meta.cached && result.sources.sentinel2.meta.cached;

  return NextResponse.json(
    {
      ...result,
      mode: "live",
      freshness: liveFreshness(
        [
          { source: "gbif", fetchedAt: result.sources.occurrences.meta.fetchedAt, cached: result.sources.occurrences.meta.cached },
          { source: "usgs", fetchedAt: result.sources.water.meta.fetchedAt, cached: result.sources.water.meta.cached },
          { source: "sentinel2", fetchedAt: result.sources.sentinel2.meta.fetchedAt, cached: result.sources.sentinel2.meta.cached },
        ],
        result.location.searchedAt,
      ),
      liveCache: {
        state: cached ? "hit" : "miss",
        note: cached
          ? "All three sources were served from this instance's in-memory cache; no upstream request and no COG read happened for this call."
          : "At least one source was fetched live for this call.",
      },
      precomputedSkipped: wantsLive
        ? { reason: isFreshRequest(url.searchParams) ? "fresh=1 was requested." : `Live-only parameter(s) present: ${liveOnly.join(", ")}.` }
        : { reason: "No precomputed box covers this point." },
    },
    { headers: { "cache-control": "public, max-age=120, s-maxage=600, stale-while-revalidate=1200", "x-phycolens-answer": "live" } },
  );
}

/**
 * A precomputed box reshaped into the live payload's field names, so a client can
 * read either answer the same way. Every difference is stated rather than hidden:
 * the envelope marks itself precomputed, lists what it does not carry, and repeats
 * the staleness verdict.
 */
function precomputedPayload(hit: PrecomputedHit) {
  const { box, entry, coverage, freshness } = hit;
  const summary = box.summary;
  const fileUrl = entry.url ?? "";

  const statusOf = (source: "gbif" | "usgs" | "sentinel2"): "data" | "answered_no_data" => {
    if (source === "gbif") return summary.occurrences.count > 0 ? "data" : "answered_no_data";
    if (source === "usgs") return summary.water.measurements.length > 0 ? "data" : "answered_no_data";
    return summary.sentinel2.status === "scene" ? "data" : "answered_no_data";
  };

  const outcomes = (["gbif", "usgs", "sentinel2"] as const).map((source) => {
    const missing = summary.missing.find((m) => m.source === source);
    return {
      source,
      label:
        source === "gbif" ? "GBIF occurrence API (precomputed)" : source === "usgs" ? "USGS Water Data (precomputed)" : "Sentinel-2 L2A (precomputed)",
      status: statusOf(source),
      summary: missing?.reason ?? (source === "gbif" ? `${summary.occurrences.count} occurrence record(s) counted when this box was built.` : source === "usgs" ? summary.water.message : `Scene ${summary.sentinel2.scene?.id ?? "?"} read when this box was built.`),
      fetchedAt: source === "gbif" ? summary.occurrences.fetchedAt : source === "usgs" ? summary.water.fetchedAt : summary.sentinel2.fetchedAt,
      cached: true,
      error: null,
    };
  });

  return {
    ok: true as const,
    mode: "precomputed" as const,
    location: summary.location,
    dateRange: null,
    sources: {
      occurrences: precomputedSourceResult("gbif", "GBIF occurrence API (precomputed)", summary.occurrences, summary.occurrences.fetchedAt, fileUrl),
      water: precomputedSourceResult("usgs", "USGS Water Data (precomputed)", summary.water, summary.water.fetchedAt, fileUrl),
      sentinel2: precomputedSourceResult("sentinel2", "Sentinel-2 L2A (precomputed)", summary.sentinel2, summary.sentinel2.fetchedAt, fileUrl),
    },
    outcomes,
    answered: summary.answered,
    missing: summary.missing,
    values: summary.values,
    confidence: summary.confidence,
    caps: summary.caps,
    caveats: [
      describePrecomputed(hit),
      "Add ?fresh=1 for a live call; this response made no upstream request.",
      "Precomputed occurrence data carries counts and per-taxon totals, not individual records; call /api/occurrences?fresh=1 for records.",
      "A missing value is missing, not zero.",
      ...(freshness.stale ? [`This answer is stale: ${freshness.staleReasons.join(" ")}`] : []),
    ],
    precomputed: {
      key: box.key,
      name: box.name,
      bbox: box.bbox,
      generatedAt: box.generatedAt,
      command: box.command,
      coverage,
      stale: freshness.stale,
      servedAt: fileUrl,
    },
    freshness,
  };
}
