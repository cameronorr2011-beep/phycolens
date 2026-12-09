import { NextResponse } from "next/server";
import { haversineKm } from "@/lib/geo";

export const dynamic = "force-dynamic";

interface KartaViewPhoto {
  id: string;
  lat: number;
  lon: number;
  heading: number | null;
  capturedAt: string | null;
  imageUrl: string;
  projection: string | null;
  distanceM: number | null;
  sequenceId: string | null;
  attribution: string;
  licence: string;
}

/** Optional dated street-level still near a fixed camera. KartaView is keyless. */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const lat = Number(url.searchParams.get("lat"));
  const lon = Number(url.searchParams.get("lon"));
  const radius = Math.min(500, Math.max(25, Number(url.searchParams.get("radius") ?? 150)));
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 85 || Math.abs(lon) > 180) {
    return NextResponse.json({ error: "lat and lon must be finite and inside the map bounds" }, { status: 400 });
  }

  const endpoint = new URL("https://api.kartaview.org/2.0/photo/");
  endpoint.searchParams.set("lat", String(lat));
  endpoint.searchParams.set("lng", String(lon));
  endpoint.searchParams.set("radius", String(radius));
  endpoint.searchParams.set("itemsPerPage", "8");

  try {
    const response = await fetch(endpoint, {
      headers: {
        "user-agent": "PhycoLens/1.0 (optional street-level photo; https://github.com/cameronorr2011-beep/phycolens)",
        accept: "application/json",
      },
      signal: AbortSignal.timeout(12_000),
      cache: "no-store",
    });
    if (!response.ok) {
      return NextResponse.json({ error: `KartaView answered HTTP ${response.status}` }, { status: 502 });
    }
    const payload = (await response.json()) as { result?: { data?: Record<string, unknown>[] } };
    const photos: KartaViewPhoto[] = (payload.result?.data ?? [])
      .map((row) => {
        const date = String(row.dateAdded ?? "");
        return {
          id: String(row.id ?? ""),
          lat: Number(row.lat ?? row.latitude),
          lon: Number(row.lng ?? row.lon ?? row.longitude),
          heading: Number.isFinite(Number(row.heading)) ? Number(row.heading) : null,
          capturedAt: date ? date.replace(" ", "T") + (date.includes("Z") ? "" : "Z") : null,
          imageUrl: String(row.imageProcUrl ?? row.fileurlProc ?? row.imageLthUrl ?? ""),
          projection: String(row.projection ?? row.imagePartProjection ?? "PLANE"),
          distanceM: null,
          sequenceId: row.sequenceId == null ? null : String(row.sequenceId),
          attribution: "KartaView contributors",
          licence: "CC BY-SA 4.0",
        };
      })
      .filter(
        (photo) =>
          photo.imageUrl.startsWith("https://") &&
          Number.isFinite(photo.lat) &&
          Number.isFinite(photo.lon),
      )
      .map((photo) => ({
        ...photo,
        // KartaView's `distance` field has been observed to be wrong (0 for a
        // photo thousands of km away). Recompute from the returned coordinates
        // and reject anything outside the requested radius.
        distanceM: Math.round(haversineKm(lat, lon, photo.lat, photo.lon) * 1000),
      }))
      .filter((photo) => photo.distanceM != null && photo.distanceM <= radius)
      .sort((a, b) => (a.distanceM ?? Infinity) - (b.distanceM ?? Infinity));

    return NextResponse.json(
      {
        photos,
        radius,
        attribution: "KartaView contributors",
        licence: "CC BY-SA 4.0",
        source: "KartaView public API · keyless",
      },
      { headers: { "cache-control": "public, max-age=300" } },
    );
  } catch (error) {
    const timedOut = (error as Error).name === "TimeoutError";
    return NextResponse.json(
      { error: timedOut ? "KartaView did not answer within 12 s" : "KartaView request failed" },
      { status: 504 },
    );
  }
}
