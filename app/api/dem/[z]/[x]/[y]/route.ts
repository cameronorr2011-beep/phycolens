import { NextResponse } from "next/server";

/**
 * Elevation tile proxy.
 *
 * The public AWS terrarium bucket serves tiles without an
 * `Access-Control-Allow-Origin` header, which stops MapLibre's raster-dem
 * loader from reading them (the terrain mesh then renders nothing). Fetching
 * the same bytes through our own origin fixes that and lets Cloudflare cache
 * the result close to the reader.
 */
const UPSTREAM = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium";
const MAX_Z = 13;

export async function GET(
  _request: Request,
  context: { params: Promise<{ z: string; x: string; y: string }> },
) {
  const { z, x, y } = await context.params;
  const zoom = Number(z);
  const col = Number(x);
  const row = Number(y);
  if (
    !Number.isInteger(zoom) ||
    !Number.isInteger(col) ||
    !Number.isInteger(row) ||
    zoom < 0 ||
    zoom > MAX_Z ||
    col < 0 ||
    row < 0
  ) {
    return new NextResponse("Invalid tile coordinates", { status: 400 });
  }
  const span = 2 ** zoom;
  // Slippy tiles wrap in x and clamp in y, as MapLibre expects.
  const wrappedX = ((col % span) + span) % span;
  if (row >= span) return new NextResponse("Invalid tile coordinates", { status: 400 });

  let upstream: Response;
  try {
    upstream = await fetch(`${UPSTREAM}/${zoom}/${wrappedX}/${row}.png`, {
      headers: { "user-agent": "PhycoLens/1.0 terrain-tile proxy" },
    });
  } catch {
    return new NextResponse("Elevation tile unavailable", { status: 502 });
  }
  if (!upstream.ok || !upstream.body) {
    return new NextResponse("Elevation tile unavailable", { status: 502 });
  }

  return new NextResponse(upstream.body, {
    headers: {
      "content-type": "image/png",
      "cache-control": "public, max-age=604800, s-maxage=2592000, immutable",
      "access-control-allow-origin": "*",
    },
  });
}
