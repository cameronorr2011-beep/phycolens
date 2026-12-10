import { NextResponse } from "next/server";
import { predictPoint } from "@/lib/predict/engine";
import { resolveTaxonName } from "@/lib/predict/resolve";
import { validLatLon } from "@/lib/geo";
import { pointReadout } from "@/lib/readout";
import { readoutMode, readoutPlan } from "@/lib/readout-policy";
import { fingerprint, rateLimit } from "@/lib/api";

export const dynamic = "force-dynamic";

/**
 * GET /api/predict?lat=&lon=[&taxon=Name]
 *
 * One click, one answer. The heavy parts (water, temperature, terrain) are
 * fetched once per point and each upstream carries its own timeout and its own
 * freshness date. Nothing here retries a failed check into a fake result.
 *
 * The route is cached for a minute at the edge: the same click twice does not
 * spend three upstream calls twice.
 *
 * `readout` is written by Groq from the finished facts when a key is set, and
 * by the deterministic template otherwise. It is words about the numbers; it
 * cannot change one.
 *
 * `?ai=0` turns the model off for this response: the route returns the
 * deterministic template and makes no Groq request. `?text=0` skips the
 * readout entirely, as before. A plain link with no parameters still uses the
 * model when a key is set, so existing links and tests keep working.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  if (url.searchParams.get("docs") === "1") {
    const { WEIGHTS, METHODOLOGY_VERSION } = await import("@/lib/predict/engine");
    return NextResponse.json({
      version: METHODOLOGY_VERSION,
      weights: WEIGHTS,
      doc: "/methodology#prediction",
      missingInputs: "Every input that has no value is listed with its weight; the score is computed over the full weight, so a missing input lowers it.",
      dryLand: "A point with no water at the point and none within 10 km gets no score and no taxa.",
      prior: "Cached occurrence clusters at build time; no GBIF call per click.",
    });
  }

  const coords = validLatLon(url.searchParams.get("lat"), url.searchParams.get("lon"));
  if (!coords) {
    return NextResponse.json({ ok: false, error: "Provide numeric lat and lon (|lat| ≤ 85, |lon| ≤ 180)." }, { status: 400 });
  }

  const started = Date.now();
  try {
    // The panel passes the NDCI it already read for this click, so the clarity
    // input is a real optical value rather than a permanent gap. A bad hint is
    // ignored, never trusted.
    const rawNdci = url.searchParams.get("ndci");
    const parsedNdci = rawNdci == null || rawNdci.trim() === "" ? Number.NaN : Number(rawNdci);
    const rawSceneDate = url.searchParams.get("sceneDate");
    const sceneDate = rawSceneDate && /^\d{4}-\d{2}-\d{2}$/.test(rawSceneDate) ? rawSceneDate : null;
    const hints =
      Number.isFinite(parsedNdci) && Math.abs(parsedNdci) <= 1 ? { ndci: parsedNdci, sceneDate } : {};
    const prediction = await predictPoint(coords.lat, coords.lon, hints);
    const taxon = url.searchParams.get("taxon");
    const resolved = taxon ? await resolveTaxonName(taxon) : null;

    let readout = null;
    const mode = readoutMode(url.searchParams.get("text"), url.searchParams.get("ai"));
    const plan = readoutPlan(mode);
    if (plan.includeReadout && mode === "template") {
      // AI mode is off. Return the template without touching Groq.
      readout = await pointReadout(prediction, false, "ai-off");
    } else if (plan.callModel) {
      // One readout per click is cheap, but keep one client from using the key
      // as a free text service. Over budget means template text, not an error.
      const budget = rateLimit(`predict-text:${await fingerprint(request, "predict-text")}`, 60, 60 * 60 * 1000);
      readout = await pointReadout(prediction, budget.ok, "rate-limited");
    }

    return NextResponse.json(
      { ...prediction, resolved, readout, elapsedMs: Date.now() - started },
      { headers: { "cache-control": "public, max-age=60, s-maxage=120, stale-while-revalidate=300" } },
    );
  } catch (error) {
    return NextResponse.json(
      {
        ok: false,
        error: `Prediction failed: ${(error as Error).message}`,
        point: { lat: coords.lat, lon: coords.lon },
      },
      { status: 502, headers: { "cache-control": "no-store" } },
    );
  }
}
