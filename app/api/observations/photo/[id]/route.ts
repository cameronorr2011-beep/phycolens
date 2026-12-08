import { NextResponse } from "next/server";
import { ensureObservationStore, getPhoto } from "@/lib/observations/store";

export const dynamic = "force-dynamic";

/**
 * GET /api/observations/photo/[id]
 *
 * The stored image, exactly as it was after metadata removal. Content-hashed
 * bytes never change, so this is immutable and cacheable forever.
 */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  await ensureObservationStore();
  const { id } = await context.params;
  if (!/^[a-z0-9-]{8,64}$/i.test(id)) return NextResponse.json({ error: "Bad photo id." }, { status: 400 });

  const photo = await getPhoto(id);
  if (!photo) return NextResponse.json({ error: "No such photo." }, { status: 404 });

  return new Response(photo.data as unknown as BodyInit, {
    headers: {
      "content-type": photo.mime,
      "content-length": String(photo.data.length),
      "cache-control": "public, max-age=31536000, immutable",
      etag: `"${photo.hash.slice(0, 32)}"`,
      "x-content-type-options": "nosniff",
    },
  });
}
