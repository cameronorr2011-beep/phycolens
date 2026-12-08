import { NextResponse } from "next/server";
import { fetchGbifOccurrences } from "@/lib/gbif-live";
import { parseBBox } from "@/lib/sources";
import { fingerprint, rateLimit } from "@/lib/api";

export const dynamic = "force-dynamic";

function intParam(url: URL, name: string): number | null {
  const raw = url.searchParams.get(name);
  if (raw == null || raw === "") return null;
  const value = Number(raw);
  return Number.isFinite(value) ? Math.round(value) : null;
}

/**
 * GET /api/occurrences?bbox=west,south,east,north[&yearFrom=][&yearTo=][&maxRecords=]
 *
 * Live GBIF occurrences for the searched box, restricted to the target genera in
 * data/target-taxa.json. The record cap, request budget and whether they were hit
 * are part of the response.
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
  const result = await fetchGbifOccurrences({
    bbox: parsed.bbox,
    years: yearFrom != null || yearTo != null ? { from: yearFrom, to: yearTo } : null,
    maxRecords: intParam(url, "maxRecords") ?? undefined,
  });

  if (!result.ok) {
    return NextResponse.json(
      { error: result.error.message, code: result.error.kind, source: result.error.source, meta: result.meta },
      { status: result.error.status, headers: result.error.retryAfterSeconds ? { "retry-after": String(result.error.retryAfterSeconds) } : undefined },
    );
  }

  return NextResponse.json(
    { occurrences: result.data, meta: result.meta, warnings: result.warnings },
    { headers: { "cache-control": "public, max-age=60, s-maxage=300, stale-while-revalidate=600" } },
  );
}
