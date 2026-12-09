import { NextResponse } from "next/server";
import { validLatLon } from "@/lib/geo";
import { readLive, type LiveMode } from "@/lib/live";

export const dynamic = "force-dynamic";

const BAD_POINT = "Provide numeric lat and lon (|lat| ≤ 85, |lon| ≤ 180).";

function realDate(value: string | null): string | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString().slice(0, 10) === value ? value : null;
}

/**
 * GET /api/live?lat=&lon=&mode=live|legacy&date=YYYY-MM-DD
 *
 * One clicked point, live readings for the Live Predictions panel.
 *
 * `mode=live` answers as close to now as each keyless source allows and ignores
 * `date`. `mode=legacy` reads `date` and answers what was true then where a
 * source keeps history; a source with no archive returns null with a note.
 *
 * Every group runs with its own ~4 s timeout, so a slow source is a note and not
 * a failed click. Upstream failures are answers, never a 500. Bad input is a 400
 * with a plain message, the same wording /api/bloom and /api/predict use.
 *
 * The body shape is fixed and is documented in AGENT-INBOX-BUFFY-20.md:
 * groups are always an array, each has title, values (object) and note (string),
 * and every value carries the real date it stands for.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const coords = validLatLon(url.searchParams.get("lat"), url.searchParams.get("lon"));
  if (!coords) {
    return NextResponse.json({ ok: false, error: BAD_POINT }, { status: 400 });
  }

  const modeParam = url.searchParams.get("mode") ?? "live";
  if (modeParam !== "live" && modeParam !== "legacy") {
    return NextResponse.json({ ok: false, error: "mode must be live or legacy." }, { status: 400 });
  }
  const mode: LiveMode = modeParam;

  let date: string | null = null;
  if (mode === "legacy") {
    date = realDate(url.searchParams.get("date"));
    if (!date) {
      return NextResponse.json({ ok: false, error: "legacy needs a real date (YYYY-MM-DD)." }, { status: 400 });
    }
    if (Date.parse(`${date}T23:59:59Z`) > Date.now()) {
      return NextResponse.json({ ok: false, error: "legacy needs a past date, not a future one." }, { status: 400 });
    }
  }

  try {
    const answer = await readLive(coords.lat, coords.lon, mode, date);
    return NextResponse.json(answer, { headers: { "cache-control": "public, max-age=60" } });
  } catch (error) {
    // A bug or an unexpected failure still answers 200 with the fixed shape, so
    // the panel keeps the map usable. An upstream failure never becomes a 500.
    void error;
    return NextResponse.json(
      { ok: true, mode, lat: coords.lat, lon: coords.lon, groups: [] },
      { headers: { "cache-control": "no-store" } },
    );
  }
}
