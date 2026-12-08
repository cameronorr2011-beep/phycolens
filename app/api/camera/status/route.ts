import { NextResponse } from "next/server";
import { checkCamera } from "@/lib/camera-check";
import { CAMERA_BY_ID } from "@/lib/live-cameras";

export const dynamic = "force-dynamic";

/** Re-check one curated camera by id. No URL is accepted from the caller. */
export async function GET(request: Request) {
  const id = new URL(request.url).searchParams.get("id") ?? "";
  if (!CAMERA_BY_ID[id]) {
    return NextResponse.json({ error: "Unknown camera id" }, { status: 404 });
  }
  try {
    const status = await checkCamera(id);
    return NextResponse.json(status, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return NextResponse.json(
      { error: "Camera check failed", detail: (error as Error).message },
      { status: 502, headers: { "cache-control": "no-store" } },
    );
  }
}
