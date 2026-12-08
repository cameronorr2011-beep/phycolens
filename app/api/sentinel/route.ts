import { NextResponse } from "next/server";
import { fetchSentinelArea } from "@/lib/sentinel2";
import { parseBBox } from "@/lib/sources";
import { fingerprint, rateLimit } from "@/lib/api";
import { cacheControlFor, isFreshRequest, liveFreshness, lookupPrecomputed, precomputedSourceResult } from "@/lib/precomputed";
import type { PrecomputedHit } from "@/lib/precomputed";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * GET /api/sentinel?bbox=west,south,east,north[&from=YYYY-MM-DD][&to=YYYY-MM-DD][&maxCloud=][&fresh=1]
 *
 * Most recent low-cloud Sentinel-2 L2A scene covering the searched box, read
 * through HTTP range requests, with the NDWI water mask and NDCI bloom signal.
 * When no scene qualifies, the response says so and repeats the range searched.
 *
 * A precomputed box that covers the searched area answers first: the scene it
 * stored, with its acquisition date and age, and no COG read at all. The optical
 * answer is stale once the scene is older than 10 days, and `freshness` says so.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const budget = rateLimit(`sentinel:${await fingerprint(request, "sentinel")}`, 20, 10 * 60 * 1000);
  if (!budget.ok) {
    return NextResponse.json(
      { error: "Too many Sentinel-2 queries from this client. Try again shortly." },
      { status: 429, headers: { "retry-after": String(budget.retryAfter) } },
    );
  }

  const parsed = parseBBox(url.searchParams.get("bbox"));
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.message }, { status: 400 });
  }

  const maxCloudRaw = url.searchParams.get("maxCloud");
  const maxCloudPct = maxCloudRaw == null || maxCloudRaw === "" ? undefined : Number(maxCloudRaw);
  if (maxCloudPct != null && (!Number.isFinite(maxCloudPct) || maxCloudPct <= 0 || maxCloudPct > 100)) {
    return NextResponse.json({ error: "maxCloud must be a percentage between 1 and 100." }, { status: 400 });
  }

  const liveOnly = [url.searchParams.get("from") ? "from" : null, url.searchParams.get("to") ? "to" : null, maxCloudPct != null ? "maxCloud" : null].filter(Boolean) as string[];
  const wantsLive = isFreshRequest(url.searchParams) || liveOnly.length > 0;

  if (!wantsLive) {
    const hit = await lookupPrecomputed({ bbox: parsed.bbox });
    if (hit) {
      return NextResponse.json(precomputedPayload(hit), {
        headers: { "cache-control": cacheControlFor(hit.freshness), "x-phycolens-answer": "precomputed" },
      });
    }
  }

  const result = await fetchSentinelArea({
    bbox: parsed.bbox,
    from: url.searchParams.get("from"),
    to: url.searchParams.get("to"),
    maxCloudPct,
  });

  if (!result.ok) {
    return NextResponse.json(
      { error: result.error.message, code: result.error.kind, source: result.error.source, meta: result.meta, mode: "live" },
      { status: result.error.status, headers: result.error.retryAfterSeconds ? { "retry-after": String(result.error.retryAfterSeconds) } : undefined },
    );
  }

  return NextResponse.json(
    {
      sentinel2: result.data,
      meta: result.meta,
      warnings: result.warnings,
      mode: "live",
      why:
        result.data.status === "scene"
          ? null
          : `${result.data.message} Searched ${result.data.query.from} → ${result.data.query.to} under ${result.data.query.maxCloudPct}% cloud; no optical value is reported rather than a zero.`,
      freshness: liveFreshness([{ source: "sentinel2", fetchedAt: result.meta.fetchedAt, cached: result.meta.cached }], result.meta.fetchedAt),
      liveCache: {
        state: result.meta.cached ? "hit" : "miss",
        note: result.meta.cached
          ? "Served from this instance's in-memory cache; no COG range request was made for this call."
          : "Scene found and COG window read for this call.",
      },
      precomputedSkipped: wantsLive
        ? { reason: isFreshRequest(url.searchParams) ? "fresh=1 was requested." : `Live-only parameter(s) present: ${liveOnly.join(", ")}.` }
        : { reason: "No precomputed box covers this area." },
    },
    { headers: { "cache-control": "public, max-age=300, s-maxage=1800, stale-while-revalidate=3600", "x-phycolens-answer": "live" } },
  );
}

/**
 * The optical section of a precomputed box. The stored scene, pixel counts and
 * thresholds are returned unchanged; the STAC search parameters and per-candidate
 * attempt list are not stored, and the payload says so instead of inventing them.
 */
function precomputedPayload(hit: PrecomputedHit) {
  const { box, entry, freshness } = hit;
  const sentinel = box.summary.sentinel2;
  const status = sentinel?.status ?? (sentinel?.scene ? "scene" : "no_scene");
  const scene = sentinel?.scene ?? null;

  return {
    sentinel2: {
      status,
      query: null,
      queryUnavailable: "A precomputed box stores the chosen scene and its statistics, not the STAC search parameters or the list of scenes considered.",
      scene,
      scenesSearched: [],
      window: sentinel?.window ?? null,
      pixels: sentinel?.pixels ?? null,
      thresholds: sentinel?.thresholds ?? null,
      message: sentinel?.message ?? (scene ? `Scene ${scene.id} acquired ${scene.date}.` : "This box has no optical section."),
      cap: null,
      notes: ["Served from the precomputed box file; no STAC search and no COG read happened for this call."],
      fetchedAt: sentinel?.fetchedAt ?? null,
    },
    meta: precomputedSourceResult("sentinel2", "Sentinel-2 L2A (precomputed)", sentinel ?? null, sentinel?.fetchedAt ?? box.generatedAt, entry.url ?? "").meta,
    warnings: [
      "Served from the precomputed box file; Sentinel-2 was not queried for this call.",
      ...(freshness.stale ? [`This answer is stale: ${freshness.staleReasons.join(" ")}`] : []),
    ],
    mode: "precomputed" as const,
    why:
      status === "scene"
        ? null
        : `${sentinel?.message ?? "No qualifying scene was found when this box was built."} No optical value is reported rather than a zero.`,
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
