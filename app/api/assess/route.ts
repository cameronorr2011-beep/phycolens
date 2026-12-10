import { NextResponse } from "next/server";
import { assess } from "@/lib/scoring";
import { fetchEnvironment } from "@/lib/env";
import { fetchPar, parObservationTime, resolvePar } from "@/lib/par";
import { haversineKm, validLatLon } from "@/lib/geo";
import { ensureDb, getDb, type RatingRow, type RevisionRow, type SiteRow } from "@/lib/db";
import { toSite } from "@/lib/site-view";
import { optionalNarrative } from "@/lib/llm";
import { fingerprint, rateLimit } from "@/lib/api";
import type { Site } from "@/lib/types";

export const dynamic = "force-dynamic";

async function hydrate(row: SiteRow): Promise<Site> {
  const db = await getDb();
  const ratings = await db.all<RatingRow>("SELECT * FROM ratings WHERE site_id = ?", [row.id]);
  const revs = await db.all<RevisionRow>("SELECT * FROM revisions WHERE site_id = ?", [row.id]);
  return toSite(row, ratings, revs.length);
}

async function loadSite(slug: string): Promise<Site | null> {
  await ensureDb();
  const db = await getDb();
  const rows = await db.all<SiteRow>("SELECT * FROM sites WHERE slug = ?", [slug]);
  if (!rows[0]) return null;
  return hydrate(rows[0]);
}

/**
 * A typed coordinate that falls within a few km of a documented site should use
 * that site's measured salinity and record evidence instead of looking empty.
 */
async function loadNearbySite(lat: number, lon: number, maxKm: number): Promise<Site | null> {
  await ensureDb();
  const db = await getDb();
  const rows = await db.all<SiteRow>("SELECT * FROM sites WHERE status = 'published'");
  let best: { row: SiteRow; d: number } | null = null;
  for (const row of rows) {
    const d = haversineKm(lat, lon, row.lat, row.lon);
    if (d <= maxKm && (!best || d < best.d)) best = { row, d };
  }
  return best ? hydrate(best.row) : null;
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  // Every uncached point costs two upstream weather calls; keep one client from
  // turning the finder into a free proxy.
  const budget = rateLimit(`assess:${await fingerprint(request, "assess")}`, 90, 10 * 60 * 1000);
  if (!budget.ok) return NextResponse.json({ error: "Too many assessments from this client. Try again shortly." }, { status: 429 });
  const slug = url.searchParams.get("site");
  let site: Site | null = null;

  if (slug) {
    site = await loadSite(slug);
    if (!site) return NextResponse.json({ error: "Site not found." }, { status: 404 });
    if (site.status === "hidden") return NextResponse.json({ error: "This site is hidden by a moderator." }, { status: 403 });
  }

  let coords = site ? { lat: site.lat, lon: site.lon } : validLatLon(url.searchParams.get("lat"), url.searchParams.get("lon"));
  if (!coords && !site) {
    return NextResponse.json({ error: "Provide lat and lon, or a site slug." }, { status: 400 });
  }
  if (!site && coords) {
    const nearby = await loadNearbySite(coords.lat, coords.lon, 3);
    if (nearby) {
      site = nearby;
      coords = { lat: nearby.lat, lon: nearby.lon };
    }
  }
  const point = coords!;

  const elevRaw = url.searchParams.get("elevation");
  const elevation = elevRaw != null && elevRaw !== "" ? Number(elevRaw) : null;

  // PAR is the light input. It is a separate keyless NASA POWER read, and it
  // falls back to 0.45 × shortwave only when POWER does not answer.
  const [envResult, parFetched] = await Promise.all([fetchEnvironment(point.lat, point.lon), fetchPar(point.lat, point.lon)]);
  const par = resolvePar(
    parFetched,
    envResult.snapshot?.current.shortwaveWm2 ?? null,
    parObservationTime(envResult.snapshot?.observedAt ?? null, envResult.snapshot?.utcOffsetSeconds ?? null),
  );
  const assessment = assess({
    lat: point.lat,
    lon: point.lon,
    site,
    env: envResult.snapshot,
    elevationM: elevation != null && Number.isFinite(elevation) ? elevation : null,
    par,
  });

  if (url.searchParams.get("narrative") === "1") {
    // Only this branch can spend the owner's model credits, so it carries its
    // own budget on top of the cache in front of the rest of the route.
    const budget = rateLimit(`narrative:${await fingerprint(request, "narrative")}`, 20, 60 * 60 * 1000);
    if (!budget.ok) return NextResponse.json({ error: "Too many narrative requests from this client." }, { status: 429 });
    const prompt = [
      `Point: ${point.lat.toFixed(3)}, ${point.lon.toFixed(3)}${site ? ` (site: ${site.name})` : ""}.`,
      `Exploratory Habitat Suitability Index ${assessment.score}/10 (a weighted index, not a probability) — environment ${assessment.suitability.environment.index ?? "unavailable"}/10, occurrence ${assessment.suitability.occurrence.index ?? "unavailable"}/10, evidence confidence ${assessment.suitability.confidence.index ?? "unavailable"}/100.`,
      `Inputs: salinity ${assessment.inputs.salinityPsu ?? "unknown"} PSU (${assessment.inputs.salinitySource}); temperature ${assessment.inputs.temperatureC ?? "unknown"} °C (${assessment.inputs.temperatureSource}); PAR ${assessment.par.valueWm2 ?? "unavailable"} W/m² (${assessment.par.source}); pH data unavailable and not scored.`,
      `Candidate genera: ${assessment.candidates.slice(0, 3).map((c) => `${c.label} (${c.band})`).join("; ") || "none"}.`,
      `Highest risks: ${assessment.risks.slice(0, 2).map((r) => `${r.title} (${r.severity})`).join("; ")}.`,
    ].join("\n");
    assessment.narrative = await optionalNarrative(prompt);
  }

  return NextResponse.json(
    {
      assessment,
      site,
      environment: envResult.snapshot,
      environmentError: envResult.error,
    },
    { headers: { "cache-control": "public, max-age=60, s-maxage=120" } },
  );
}
