import { NextResponse } from "next/server";
import { LIVE_CAMERAS, type CameraLiveness, type LiveBatchResponse } from "@/lib/live-cameras";
import { checkCamera } from "@/lib/camera-check";

export const dynamic = "force-dynamic";

/**
 * Two cameras per invocation: the Sites runtime allows only a handful of
 * subrequests, and an HLS check costs three. The browser merges the chunks.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const total = LIVE_CAMERAS.length;
  const offset = Math.max(0, Math.min(total, Number(url.searchParams.get("offset")) || 0));
  const limit = Math.max(1, Math.min(2, Number(url.searchParams.get("limit")) || 2));
  const chunk = LIVE_CAMERAS.slice(offset, offset + limit);
  const checkedAt = new Date().toISOString();

  const results: CameraLiveness[] = [];
  const failures: { id: string; reason: string }[] = [];

  await Promise.all(
    chunk.map(async (camera) => {
      try {
        const status = await checkCamera(camera.id);
        if (status) results.push(status);
        else failures.push({ id: camera.id, reason: "Camera id is not in the curated list" });
      } catch (error) {
        failures.push({ id: camera.id, reason: (error as Error).message });
        results.push({
          id: camera.id,
          checked: false,
          state: "unchecked",
          checkedAt,
          reason: (error as Error).message,
          httpStatus: null,
        });
      }
    }),
  );

  const body: LiveBatchResponse = {
    checkedAt,
    count: results.filter((entry) => entry.state === "live").length,
    checked: results.filter((entry) => entry.checked).length,
    total,
    offset,
    nextOffset: offset + chunk.length < total ? offset + chunk.length : null,
    cameras: results,
    failures,
  };

  return NextResponse.json(body, { headers: { "cache-control": "no-store" } });
}
