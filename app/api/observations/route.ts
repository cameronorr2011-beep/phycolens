import { NextResponse } from "next/server";
import { validLatLon } from "@/lib/geo";
import {
  cleanNote,
  observedPhrase,
  parseAppearance,
  parseMeasurements,
  parseObservedAt,
  parseQuoted,
  parseSeverity,
  placeKeyFor,
  timezoneOf,
  OBSERVATION_LIMITS,
  type Observation,
} from "@/lib/observations/model";
import { checkLimits, hashIp, honeypotTripped, spendChallenge } from "@/lib/observations/guard";
import { processPhoto } from "@/lib/observations/photos";
import { locateWater } from "@/lib/observations/locate";
import { chlorophyllAt, latestImageryDate, weatherAt } from "@/lib/observations/live";
import { runAutoChecks } from "@/lib/observations/checks";
import {
  ensureObservationStore,
  findNearDuplicate,
  findPhotoDuplicate,
  getObservation,
  insertObservation,
  listObservations,
  storePhoto,
  type StoredObservation,
} from "@/lib/observations/store";

export const dynamic = "force-dynamic";

function publicShape(o: StoredObservation, now = Date.now()) {
  return {
    id: o.id,
    waterId: o.waterId,
    waterName: o.waterName,
    placeKey: o.placeKey,
    lat: o.lat,
    lon: o.lon,
    observedAt: o.observedAt,
    observedAgo: observedPhrase(o, now),
    timezone: o.timezone,
    submittedAt: o.submittedAt,
    note: o.note,
    appearance: o.appearance,
    bloomVisible: o.bloomVisible,
    severity: o.severity,
    measurements: o.measurements,
    quoted: o.quoted,
    photoUrl: o.photoId ? `/api/observations/photo/${o.photoId}` : null,
    review: { state: o.review.state, reasons: o.review.reasons, evidence: o.review.evidence },
    weather: o.weather,
    chlorophyll: o.chlorophyll,
  };
}

/**
 * GET /api/observations?lat=&lon=[&radiusKm=] | ?place= | ?waterId=
 *
 * The dated observations for one place, newest first. This is history: nothing
 * is summarised into a single "current condition", and the reply says how old
 * each one is instead.
 */
export async function GET(request: Request) {
  await ensureObservationStore();
  const url = new URL(request.url);
  const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") ?? 20) || 20));
  const lat = Number(url.searchParams.get("lat"));
  const lon = Number(url.searchParams.get("lon"));
  const place = url.searchParams.get("place");
  const waterId = url.searchParams.get("waterId");

  let observations: StoredObservation[];
  if (place) observations = await listObservations({ placeKey: place, limit });
  else if (waterId) observations = await listObservations({ waterId, limit });
  else if (Number.isFinite(lat) && Number.isFinite(lon)) observations = await listObservations({ lat, lon, limit, radiusKm: Number(url.searchParams.get("radiusKm") ?? 10) || 10 });
  else {
    return NextResponse.json({ error: "Provide ?lat=&lon=, ?place= or ?waterId=." }, { status: 400 });
  }

  const now = Date.now();
  const anchor = observations[0] ?? null;
  const point = anchor ? { lat: anchor.lat, lon: anchor.lon } : Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : null;

  let context: Record<string, unknown> | null = null;
  if (point && url.searchParams.get("context") !== "0") {
    const [weather, chlorophyll, imagery] = await Promise.all([
      weatherAt(point.lat, point.lon, new Date().toISOString()),
      chlorophyllAt(point.lat, point.lon, new Date().toISOString(), 3),
      latestImageryDate().catch(() => null),
    ]);
    context = { weather, chlorophyll, imagery };
  }

  return NextResponse.json(
    {
      place: observations[0]?.placeKey ?? place ?? null,
      observations: observations.map((o) => publicShape(o, now)),
      context,
      meta: {
        count: observations.length,
        note: "Each entry is one person's dated observation. None of them is a permanent condition of the water.",
        sources: ["Open-Meteo (weather)", "NOAA CoastWatch ERDDAP (chlorophyll)", "NASA GIBS (imagery dates)"],
      },
    },
    { headers: { "cache-control": "no-store" } },
  );
}

/**
 * POST /api/observations — multipart form data.
 *
 * Every guard is applied here, in order: honeypot, proof of work (single use),
 * field validation, durable rate limits, photo processing, duplicate detection,
 * then the deterministic checks that decide auto-checked vs queued.
 */
export async function POST(request: Request) {
  await ensureObservationStore();

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ error: "Expected multipart/form-data." }, { status: 400 });
  }

  if (honeypotTripped(Object.fromEntries(form.entries()))) {
    // A person never fills the hidden field; returning an error tells a bot
    // nothing useful about which field gave it away.
    return NextResponse.json({ error: "This submission could not be accepted." }, { status: 400 });
  }

  const pow = await spendChallenge(request, form.get("token"), form.get("nonce"));
  if (!pow.ok) return NextResponse.json({ error: pow.error }, { status: 400 });

  const coords = validLatLon(form.get("lat"), form.get("lon"));
  if (!coords) return NextResponse.json({ error: "Provide numeric lat and lon (|lat| ≤ 85, |lon| ≤ 180)." }, { status: 400 });

  const observed = parseObservedAt(form.get("observedAt"));
  if (observed.error) return NextResponse.json({ error: observed.error }, { status: 400 });
  const observedAt = observed.iso as string;

  const note = cleanNote(form.get("note"));
  if (note.length < OBSERVATION_LIMITS.minNoteChars) {
    return NextResponse.json({ error: `Please describe what you saw in at least ${OBSERVATION_LIMITS.minNoteChars} characters.` }, { status: 400 });
  }

  const measurements = parseMeasurements({
    waterTempC: form.get("waterTempC"),
    airTempC: form.get("airTempC"),
    clarityM: form.get("clarityM"),
    chlorophyllUgL: form.get("chlorophyllUgL"),
  });
  if (measurements.errors.length) return NextResponse.json({ error: measurements.errors.join(" ") }, { status: 400 });

  const appearance = parseAppearance(form.get("appearance"));
  const severity = parseSeverity(form.get("severity"));
  const bloomRaw = form.get("bloomVisible");
  const bloomVisible = bloomRaw === "yes" || bloomRaw === "true" ? true : bloomRaw === "no" || bloomRaw === "false" ? false : null;
  const quotedRaw = form.get("quoted");
  let quoted: ReturnType<typeof parseQuoted> = [];
  if (typeof quotedRaw === "string" && quotedRaw.trim()) {
    try {
      quoted = parseQuoted(JSON.parse(quotedRaw));
    } catch {
      return NextResponse.json({ error: "quoted must be a JSON array of {label,url}." }, { status: 400 });
    }
  }

  const placeKey = placeKeyFor(coords.lat, coords.lon);
  const limits = await checkLimits(request, placeKey);
  if (!limits.ok) {
    return NextResponse.json({ error: limits.error }, { status: 429, headers: limits.retryAfter ? { "retry-after": String(limits.retryAfter) } : undefined });
  }

  // Photo: prove it is an image, strip metadata, cap size, hash the result.
  let photo: { id: string | null; hash: string; width: number; height: number; bytes: number; removed: string[] } | null = null;
  const file = form.get("photo");
  if (file && typeof file === "object" && "arrayBuffer" in file) {
    const processed = await processPhoto(await (file as File).arrayBuffer());
    if (!processed.ok) return NextResponse.json({ error: processed.error }, { status: 400 });
    photo = {
      id: null,
      hash: processed.hash,
      width: processed.width,
      height: processed.height,
      bytes: processed.bytes,
      removed: processed.removed,
    };
    const existing = await findPhotoDuplicate(processed.hash);
    const stored = await storePhoto({
      id: crypto.randomUUID(),
      mime: processed.mime,
      width: processed.width,
      height: processed.height,
      bytes: processed.bytes,
      hash: processed.hash,
      data: processed.data,
    });
    photo.id = stored.id;
    if (existing) {
      // Keep the observation — this is history, not a duplicate to drop — but
      // hand the reviewer the earlier sighting.
      (photo as any).duplicate = existing;
    }
  }

  const [waterPoint, weather, chlorophyll] = await Promise.all([
    locateWater(coords.lat, coords.lon).catch(() => null),
    weatherAt(coords.lat, coords.lon, observedAt).catch(() => null),
    chlorophyllAt(coords.lat, coords.lon, observedAt, 3).catch(() => null),
  ]);

  const nearDuplicate = await findNearDuplicate(coords.lat, coords.lon, appearance, 12);
  const submittedAt = new Date().toISOString();

  const review = runAutoChecks({
    lat: coords.lat,
    lon: coords.lon,
    observedAt,
    submittedAt,
    note,
    appearance,
    bloomVisible,
    severity,
    measurements: measurements.value,
    photo: photo ? { hash: photo.hash, width: photo.width, height: photo.height, bytes: photo.bytes, removed: photo.removed } : null,
    photoDuplicate: (photo as any)?.duplicate ?? null,
    nearDuplicate: nearDuplicate
      ? { id: nearDuplicate.id, lat: nearDuplicate.lat, lon: nearDuplicate.lon, observedAt: nearDuplicate.observedAt }
      : null,
    weather,
    chlorophyll,
    waterPoint,
  });

  const id = await insertObservation({
    waterId: waterPoint?.bodyId ? `openfreemap-osm:${waterPoint.bodyId}` : null,
    waterName: waterPoint?.bodyName ?? null,
    placeKey,
    lat: coords.lat,
    lon: coords.lon,
    observedAt,
    timezone: timezoneOf(form.get("timezone"), observedAt),
    note,
    appearance,
    bloomVisible,
    severity,
    measurements: measurements.value,
    quoted,
    photoId: photo?.id ?? null,
    photoHash: photo?.hash ?? null,
    submitterHash: await hashIp(request),
    reviewState: review.state,
    reviewReasons: review.reasons,
    evidence: review.evidence,
    weather,
    chlorophyll,
  });

  // Read back the row we just wrote. Asking for "the newest here" would be
  // wrong: a person can report something they saw an hour ago, so the newest
  // row by observed_at is not necessarily this submission.
  const stored = await getObservation(id);

  return NextResponse.json(
    {
      ok: true,
      id,
      review: {
        state: review.state,
        label:
          review.state === "auto-checked"
            ? "Stored and shown as unreviewed, auto-checked."
            : "Stored, but held for a person to review first.",
        reasons: review.reasons,
        evidence: review.evidence,
      },
      observation: stored ? publicShape(stored) : null,
      context: { water: waterPoint, weather, chlorophyll },
    },
    { status: 201, headers: { "cache-control": "no-store" } },
  );
}
