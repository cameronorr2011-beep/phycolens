import { NextResponse } from "next/server";
import { getBriefing } from "@/lib/briefing";

export const dynamic = "force-dynamic";

/**
 * GET /api/briefing
 *
 * The one daily job behind both map toggles: today's weather line and the algal
 * hotspot list with a short reason per spot. The answer is built once a day for
 * a fixed set of water bodies, cached for 24 hours in D1, and served with a one
 * hour browser cache and a one day edge cache. Groq is not called per page load.
 *
 * A missing key or a failed model call is a plain reading and a note, never a
 * 500. There is no input a reader can get wrong here.
 */
export async function GET() {
  try {
    const briefing = await getBriefing();
    return NextResponse.json(briefing, {
      headers: {
        "cache-control": "public, max-age=3600, s-maxage=86400, stale-while-revalidate=3600",
      },
    });
  } catch {
    return NextResponse.json(
      {
        ok: true,
        date: new Date().toISOString().slice(0, 10),
        generatedAt: new Date().toISOString(),
        weather: "The daily briefing is unavailable. The live weather for any point still works.",
        spots: [],
        source: "plain",
        model: null,
        note: "No daily answer this time. Nothing is shown as a measured value.",
      },
      { headers: { "cache-control": "public, max-age=300" } },
    );
  }
}
