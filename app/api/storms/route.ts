import { NextResponse } from "next/server";
import { readStorms } from "@/lib/live/layers";

export const dynamic = "force-dynamic";

/**
 * GET /api/storms
 *
 * Active tropical systems from NOAA NHC's public, keyless CurrentStorms.json.
 * The feed covers the Atlantic, eastern Pacific and central Pacific. A failed
 * read says so and never pretends the ocean is quiet.
 */
export async function GET() {
  const report = await readStorms();
  return NextResponse.json({ ok: true, ...report }, { headers: { "cache-control": "public, max-age=600" } });
}
