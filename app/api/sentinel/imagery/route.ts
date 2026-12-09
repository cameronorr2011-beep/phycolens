import { NextResponse } from "next/server";
import { DISPLAY_GAIN, findImageryScene, imageryCacheControl, imageryCapabilities } from "@/lib/imagery";
import { parseBBox } from "@/lib/sources";
import { fingerprint, rateLimit } from "@/lib/api";

export const dynamic = "force-dynamic";

/**
 * GET /api/sentinel/imagery?bbox=west,south,east,north[&days=][&maxCloud=][&to=]
 *
 * Describes the newest Sentinel-2 true-colour view of a box: which scene, its
 * acquisition date, how much of the box was actually clear sky, and the URL of
 * the rendered crop. Everything is keyless (Earth Search STAC + the public
 * sentinel-cogs bucket).
 *
 * `status: "no_scene"` is a normal 200: it means no recent cloud-free
 * acquisition covers this area, and the payload says which candidates were
 * rejected and why. Nothing older is shown instead.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const budget = rateLimit(`imagery:${await fingerprint(request, "imagery")}`, 30, 10 * 60 * 1000);
  if (!budget.ok) {
    return NextResponse.json(
      { error: "Too many imagery lookups from this client. Try again shortly." },
      { status: 429, headers: { "retry-after": String(budget.retryAfter) } },
    );
  }

  const parsed = parseBBox(url.searchParams.get("bbox"));
  if (!parsed.ok) return NextResponse.json({ error: parsed.message }, { status: 400 });

  const span = { lon: parsed.bbox.east - parsed.bbox.west, lat: parsed.bbox.north - parsed.bbox.south };
  if (span.lon > imageryCapabilities().maxBoxDeg || span.lat > imageryCapabilities().maxBoxDeg) {
    return NextResponse.json(
      {
        error: `The box is ${span.lon.toFixed(2)}° × ${span.lat.toFixed(2)}°; one Sentinel-2 scene covers about 1.1° × 1.1°, so the imagery layer is capped at ${imageryCapabilities().maxBoxDeg}°. Search a smaller area.`,
      },
      { status: 400 },
    );
  }

  const daysRaw = url.searchParams.get("days");
  const days = daysRaw == null || daysRaw === "" ? undefined : Number(daysRaw);
  if (days != null && (!Number.isFinite(days) || days < 1)) {
    return NextResponse.json({ error: "days must be a positive number of days." }, { status: 400 });
  }
  const cloudRaw = url.searchParams.get("maxCloud");
  const maxCloudPct = cloudRaw == null || cloudRaw === "" ? undefined : Number(cloudRaw);
  if (maxCloudPct != null && (!Number.isFinite(maxCloudPct) || maxCloudPct <= 0 || maxCloudPct > 100)) {
    return NextResponse.json({ error: "maxCloud must be a percentage between 1 and 100." }, { status: 400 });
  }

  const result = await findImageryScene(parsed.bbox, {
    days,
    maxCloudPct,
    to: url.searchParams.get("to") ?? undefined,
  });

  const sceneDate = result.status === "scene" ? result.scene.date : null;
  const ageDays =
    sceneDate == null ? null : Math.round(((Date.now() - Date.parse(`${sceneDate}T12:00:00Z`)) / 86_400_000) * 10) / 10;

  const freshness =
    sceneDate == null
      ? null
      : {
          capturedAt: result.status === "scene" ? result.scene.datetime : sceneDate,
          date: sceneDate,
          ageDays,
          staleAfterDays: imageryCapabilities().staleAfterDays,
          stale: ageDays != null && ageDays > imageryCapabilities().staleAfterDays,
          note:
            ageDays != null && ageDays > imageryCapabilities().staleAfterDays
              ? `The newest clear Sentinel-2 view of this area is ${ageDays} day(s) old; the layer is labelled as not current.`
              : "The newest clear Sentinel-2 view of this area is recent.",
        };

  return NextResponse.json(
    {
      imagery: result,
      freshness,
      keyless: true,
      display: {
        gain: DISPLAY_GAIN,
        note: `The PNG multiplies the 8-bit TCI values by ${DISPLAY_GAIN} for screen legibility and clips at 255. This is a display stretch, not calibrated reflectance; use /api/sentinel for indices from the radiance bands.`,
      },
      attribution: imageryCapabilities().attribution,
      providers: imageryCapabilities().providers,
      caps: {
        maxCloudPct: imageryCapabilities().maxCloudPct,
        defaultDays: imageryCapabilities().defaultDays,
        maxDays: imageryCapabilities().maxDays,
        minClearPctOverArea: imageryCapabilities().minClearPctOverArea,
        maxBoxDeg: imageryCapabilities().maxBoxDeg,
        staleAfterDays: imageryCapabilities().staleAfterDays,
      },
      fetchedAt: new Date().toISOString(),
    },
    { headers: { "cache-control": imageryCacheControl(ageDays) } },
  );
}
