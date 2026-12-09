import { NextResponse } from "next/server";
import { CogError } from "@/lib/cog";
import { fetchItem, IMAGERY_CAPS, renderTrueColour } from "@/lib/imagery";
import { parseBBox } from "@/lib/sources";
import { fingerprint, rateLimit } from "@/lib/api";

export const dynamic = "force-dynamic";

/**
 * GET /api/sentinel/imagery/png?bbox=west,south,east,north&item=<STAC item id>[&size=]
 *
 * The rendered true-colour crop itself, as PNG. The item id is resolved through
 * Earth Search (never taken as a URL), and only the range requests needed for
 * the box are made against the public COG.
 *
 * Cached for a day at the edge and in memory: a scene's pixels never change, so
 * the same crop is never decoded twice in a process.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const budget = rateLimit(`imagery-png:${await fingerprint(request, "imagery-png")}`, 120, 10 * 60 * 1000);
  if (!budget.ok) {
    return NextResponse.json(
      { error: "Too many imagery tiles from this client. Try again shortly." },
      { status: 429, headers: { "retry-after": String(budget.retryAfter) } },
    );
  }

  const parsed = parseBBox(url.searchParams.get("bbox"));
  if (!parsed.ok) return NextResponse.json({ error: parsed.message }, { status: 400 });

  const item = url.searchParams.get("item");
  if (!item) return NextResponse.json({ error: "Provide item=<STAC item id> from /api/sentinel/imagery." }, { status: 400 });

  const span = { lon: parsed.bbox.east - parsed.bbox.west, lat: parsed.bbox.north - parsed.bbox.south };
  if (span.lon > IMAGERY_CAPS.maxBoxDeg || span.lat > IMAGERY_CAPS.maxBoxDeg) {
    return NextResponse.json({ error: `The box is larger than the ${IMAGERY_CAPS.maxBoxDeg}° imagery cap.` }, { status: 400 });
  }

  const sizeRaw = url.searchParams.get("size");
  const size = sizeRaw == null || sizeRaw === "" ? IMAGERY_CAPS.size : Number(sizeRaw);
  if (!Number.isFinite(size)) return NextResponse.json({ error: "size must be a number of pixels." }, { status: 400 });

  try {
    const scene = await fetchItem(item);
    const rendered = await renderTrueColour(scene, parsed.bbox, size);
    // Copy into an ArrayBuffer-backed view so the Blob body is a plain byte array.
    const body = new Uint8Array(rendered.png.byteLength);
    body.set(rendered.png);
    return new Response(new Blob([body], { type: "image/png" }), {
      headers: {
        "content-type": "image/png",
        "content-length": String(rendered.png.length),
        // The pixels of a given acquisition never change.
        "cache-control": "public, max-age=86400, s-maxage=604800, stale-while-revalidate=604800",
        "x-imagery-item": scene.id,
        "x-imagery-date": scene.date,
        "x-imagery-cloud-pct": scene.cloudPct == null ? "" : String(scene.cloudPct),
        "x-imagery-valid-pct": String(rendered.validPct),
        "x-imagery-source-res-m": String(rendered.sourceRes),
        "x-imagery-cache": rendered.cached ? "hit" : "miss",
      },
    });
  } catch (err) {
    const status = err instanceof CogError && err.kind === "fetch" ? 502 : 500;
    const message = err instanceof Error ? err.message : "the true-colour crop could not be rendered";
    return NextResponse.json({ error: message, item }, { status });
  }
}
