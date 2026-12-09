import { NextResponse } from "next/server";
import { fetchUsgsWater, USGS_CAPS } from "@/lib/usgs-water";
import { validLatLon } from "@/lib/geo";
import { fingerprint, rateLimit } from "@/lib/api";
import { cacheControlFor, isFreshRequest, liveFreshness, lookupPrecomputed, precomputedSourceResult } from "@/lib/precomputed";
import type { PrecomputedHit } from "@/lib/precomputed";
import { parseBBox } from "@/lib/water/bbox";
import { waterAt } from "@/lib/water";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const PARAMETER_LABELS: Record<string, string> = {
  "00010": "Water temperature",
  "63680": "Turbidity",
  "00300": "Dissolved oxygen",
  "00095": "Specific conductance",
};

/**
 * GET /api/water — one path, three questions, because every branch added one.
 *
 *   ?bbox=west,south,east,north   every water body the tiles publish in the box,
 *                                 each with its OSM class, JRC season class and
 *                                 months of water, and a dated Sentinel-2 status.
 *                                 Optional: max (≤200), enrich (≤20), days
 *                                 (≤365), cloud (max scene cloud %), zoom (0–14).
 *
 *   ?lat=&lon=[&radiusKm=][&fresh=1]  USGS gauges near a point and their recent
 *                                 water temperature, turbidity, dissolved oxygen
 *                                 and specific conductance. "No gauge within N km"
 *                                 is a normal 200 answer with status "no_gauge",
 *                                 not an error and not a zero — and `why` repeats
 *                                 that in one sentence a map can print. When a
 *                                 precomputed box contains the point, its water
 *                                 section answers first; `?fresh=1` (or a radius
 *                                 override) forces the live path.
 *
 * The forms are distinguished by which parameter is present, so an existing
 * caller of any contract keeps working unchanged. All of them report their caps
 * and leave an unanswerable field null rather than filling it in.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);

  const rawBbox = url.searchParams.get("bbox");
  if (rawBbox != null && rawBbox !== "") return waterBodies(url, rawBbox);

  if (url.searchParams.get("lat") != null || url.searchParams.get("lon") != null) return usgsGauges(request, url);

  return NextResponse.json(
    {
      error:
        "Provide ?bbox=west,south,east,north for water bodies, or ?lat=&lon=[&radiusKm=] for USGS gauges.",
    },
    { status: 400 },
  );
}

function intParam(url: URL, key: string, fallback: number, min: number, max: number): number {
  const raw = url.searchParams.get(key);
  if (raw == null || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

async function waterBodies(url: URL, rawBbox: string): Promise<Response> {
  const bbox = parseBBox(rawBbox);
  if (!bbox) {
    return NextResponse.json(
      { error: "Provide ?bbox=west,south,east,north with west < east and south < north (|lat| ≤ 85)." },
      { status: 400 },
    );
  }

  try {
    const result = await waterAt(bbox, {
      maxBodies: intParam(url, "max", 60, 1, 200),
      enrich: intParam(url, "enrich", 8, 0, 20),
      daysBack: intParam(url, "days", 120, 1, 365),
      maxCloudPct: intParam(url, "cloud", 40, 1, 100),
      zoom: url.searchParams.get("zoom") ? intParam(url, "zoom", 10, 0, 14) : undefined,
    });
    return NextResponse.json(result, {
      headers: {
        "cache-control": "public, max-age=60, s-maxage=600, stale-while-revalidate=3600",
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Water lookup failed.";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}

async function usgsGauges(request: Request, url: URL): Promise<Response> {
  const budget = rateLimit(`water:${await fingerprint(request, "water")}`, 40, 10 * 60 * 1000);
  if (!budget.ok) {
    return NextResponse.json(
      { error: "Too many water-data queries from this client. Try again shortly." },
      { status: 429, headers: { "retry-after": String(budget.retryAfter) } },
    );
  }

  const coords = validLatLon(url.searchParams.get("lat"), url.searchParams.get("lon"));
  if (!coords) {
    return NextResponse.json({ error: "Provide numeric lat and lon (|lat| ≤ 85, |lon| ≤ 180)." }, { status: 400 });
  }

  const radiusRaw = url.searchParams.get("radiusKm");
  const radiusKm = radiusRaw == null || radiusRaw === "" ? undefined : Number(radiusRaw);
  if (radiusKm != null && (!Number.isFinite(radiusKm) || radiusKm <= 0 || radiusKm > USGS_CAPS.maxRadiusKm)) {
    return NextResponse.json({ error: `radiusKm must be between 1 and ${USGS_CAPS.maxRadiusKm}.` }, { status: 400 });
  }

  const wantsLive = isFreshRequest(url.searchParams) || radiusKm != null;

  if (!wantsLive) {
    const hit = await lookupPrecomputed({ lat: coords.lat, lon: coords.lon });
    if (hit) {
      return NextResponse.json(precomputedPayload(hit), {
        headers: { "cache-control": cacheControlFor(hit.freshness), "x-phycolens-answer": "precomputed" },
      });
    }
  }

  const result = await fetchUsgsWater({ lat: coords.lat, lon: coords.lon, radiusKm });
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error.message, code: result.error.kind, source: result.error.source, meta: result.meta, mode: "live" },
      { status: result.error.status, headers: result.error.retryAfterSeconds ? { "retry-after": String(result.error.retryAfterSeconds) } : undefined },
    );
  }

  return NextResponse.json(
    {
      water: result.data,
      meta: result.meta,
      warnings: result.warnings,
      mode: "live",
      /** One sentence the map can print instead of a bare zero. */
      why:
        result.data.status === "measurements"
          ? null
          : result.data.status === "no_gauge"
            ? `No USGS gauge within ${result.data.query.radiusKm} km reports any of the four parameters. This is a coverage gap, not a measurement of zero.`
            : `${result.data.gauges.length} gauge(s) exist within ${result.data.query.radiusKm} km but none reports a current value for the four parameters. Missing, not zero.`,
      freshness: liveFreshness([{ source: "usgs", fetchedAt: result.meta.fetchedAt, cached: result.meta.cached }], result.meta.fetchedAt),
      liveCache: {
        state: result.meta.cached ? "hit" : "miss",
        note: result.meta.cached ? "Served from this instance's in-memory cache; USGS was not asked again for this point." : "Fetched from USGS for this call.",
      },
      precomputedSkipped: wantsLive
        ? { reason: isFreshRequest(url.searchParams) ? "fresh=1 was requested." : "radiusKm override present." }
        : { reason: "No precomputed box contains this point." },
    },
    { headers: { "cache-control": "public, max-age=120, s-maxage=300, stale-while-revalidate=600", "x-phycolens-answer": "live" } },
  );
}

/**
 * The water section of a precomputed box, in the live endpoint's field names.
 * `missingParameters` is rebuilt from the stored measurements so a client sees the
 * same "which of the four are missing and why" shape it gets live.
 */
function precomputedPayload(hit: PrecomputedHit) {
  const { box, entry, freshness } = hit;
  const water = box.summary.water;
  const measurements = water?.measurements ?? [];
  const present = new Set(measurements.map((m) => m.parameterCode));
  const message = water?.message ?? "This box has no water section.";
  const missingParameters = Object.entries(PARAMETER_LABELS)
    .filter(([code]) => !present.has(code))
    .map(([code, label]) => ({ code, label, reason: message }));

  const why =
    water?.status === "measurements"
      ? null
      : water?.status === "no_gauge"
        ? "No USGS gauge within the precomputed search radius reports any of the four parameters. This is a coverage gap, not a measurement of zero."
        : `${water?.gauges?.length ?? 0} gauge(s) exist near this box but none reported a current value. Missing, not zero.`;

  return {
    water: {
      status: water?.status ?? "no_gauge",
      query: { lat: box.centroid.lat, lon: box.centroid.lon, radiusKm: 25 },
      gauges: water?.gauges ?? [],
      measurements,
      parametersRequested: Object.entries(PARAMETER_LABELS).map(([code, label]) => ({ code, label, unit: "" })),
      missingParameters,
      message,
      coverage: {
        inUsgsCoverage: box.summary.missing.some((m) => m.source === "usgs") ? false : undefined,
        note: box.summary.missing.find((m) => m.source === "usgs")?.reason ?? "USGS answered when this box was built.",
      },
      cap: {
        radiusKm: 25,
        maxRadiusKm: USGS_CAPS.maxRadiusKm,
        maxGauges: USGS_CAPS.maxGauges,
        staleAfterHours: USGS_CAPS.staleAfterHours,
        ttlSeconds: 0,
        note: "Precomputed: the nearest gauges within 25 km when the box was built. Nothing is interpolated; add ?fresh=1 to re-read USGS now.",
      },
      fetchedAt: water?.fetchedAt ?? null,
    },
    meta: precomputedSourceResult("usgs", "USGS Water Data (precomputed)", water ?? null, water?.fetchedAt ?? box.generatedAt, entry.url ?? "").meta,
    warnings: [
      "Served from the precomputed box file; USGS was not asked for this call.",
      ...(freshness.stale ? [`This answer is stale: ${freshness.staleReasons.join(" ")}`] : []),
      ...(water?.status === "no_gauge" ? ["No gauge covers this box, so a zero here would be meaningless; none is reported."] : []),
    ],
    mode: "precomputed" as const,
    why,
    freshness,
    precomputed: {
      key: box.key,
      name: box.name,
      bbox: box.bbox,
      generatedAt: box.generatedAt,
      command: box.command,
      coverage: hit.coverage,
      servedAt: entry.url ?? "",
      stale: freshness.stale,
    },
  };
}
