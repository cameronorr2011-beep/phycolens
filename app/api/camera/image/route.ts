import { CAMERA_BY_ID } from "@/lib/live-cameras";
import { curatedImage } from "@/lib/camera-check";

export const dynamic = "force-dynamic";

/**
 * Still/poster proxy for the curated feeds only.
 *
 * Several provider hosts send no CORS headers or require a normal User-Agent.
 * The route accepts a camera id, never a URL, so it cannot be used as an open
 * proxy. Bytes are returned as-is with a short browser cache.
 */
export async function GET(request: Request) {
  const id = new URL(request.url).searchParams.get("id") ?? "";
  if (!CAMERA_BY_ID[id]) {
    return Response.json({ error: "Unknown camera id" }, { status: 404 });
  }

  const result = await curatedImage(id);
  if (!result.ok) {
    return Response.json(
      { error: result.message, upstreamStatus: result.status },
      { status: 502, headers: { "cache-control": "no-store" } },
    );
  }

  const headers = new Headers({
    "content-type": result.type,
    "content-length": String(result.buffer.byteLength),
    "content-disposition": "inline",
    "x-content-type-options": "nosniff",
    "cache-control": "public, max-age=45, stale-while-revalidate=30",
    "x-upstream-status": String(result.status),
  });
  if (result.lastModified) headers.set("x-upstream-last-modified", result.lastModified);
  return new Response(result.buffer, { status: 200, headers });
}
