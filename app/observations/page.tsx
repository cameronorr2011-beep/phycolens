import { PlaceObservations, type PanelContext, type PanelObservation } from "@/components/PlaceObservations";
import { ensureObservationStore, listObservations } from "@/lib/observations/store";
import { observedPhrase } from "@/lib/observations/model";
import { latestImageryDate, chlorophyllAt, weatherAt } from "@/lib/observations/live";

export const dynamic = "force-dynamic";

const DEFAULT_PLACE = { lat: 43.1055, lon: -89.3953, label: "Lake Mendota, Madison, Wisconsin" };

function parsePoint(rawLat?: string, rawLon?: string): { lat: number; lon: number } {
  const lat = Number(rawLat);
  const lon = Number(rawLon);
  if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 85 && Math.abs(lon) <= 180) return { lat, lon };
  return { lat: DEFAULT_PLACE.lat, lon: DEFAULT_PLACE.lon };
}

/**
 * /observations?lat=&lon=&label=
 *
 * A standalone place page for the observation panel: the map chat can mount
 * <PlaceObservations /> wherever it wants, and this route is the place to look at
 * it without touching the map.
 */
export default async function ObservationsPage({
  searchParams,
}: {
  searchParams: Promise<{ lat?: string; lon?: string; label?: string }>;
}) {
  const params = await searchParams;
  const point = parsePoint(params.lat, params.lon);
  const label = params.label?.slice(0, 80) || (point.lat === DEFAULT_PLACE.lat && point.lon === DEFAULT_PLACE.lon ? DEFAULT_PLACE.label : `${point.lat.toFixed(3)}, ${point.lon.toFixed(3)}`);

  await ensureObservationStore();
  const rows = await listObservations({ lat: point.lat, lon: point.lon, radiusKm: 5, limit: 20 });
  const now = Date.now();

  const initial: PanelObservation[] = rows.map((o) => ({
    id: o.id,
    observedAt: o.observedAt,
    observedAgo: observedPhrase(o, now),
    note: o.note,
    appearance: o.appearance,
    bloomVisible: o.bloomVisible,
    waterName: o.waterName,
    measurements: o.measurements,
    photoUrl: o.photoId ? `/api/observations/photo/${o.photoId}` : null,
    review: { state: o.review.state, reasons: o.review.reasons },
    weather: (o.weather as PanelObservation["weather"]) ?? null,
  }));

  let initialContext: PanelContext | null = null;
  try {
    const [weather, chlorophyll, imagery] = await Promise.all([
      weatherAt(point.lat, point.lon, new Date().toISOString()),
      chlorophyllAt(point.lat, point.lon, new Date().toISOString(), 3),
      latestImageryDate(),
    ]);
    initialContext = {
      weather: weather
        ? { time: weather.time, airTempC: weather.airTempC, windKph: weather.windKph, waterTempC: weather.waterTempC, source: weather.source, fetchedAt: weather.fetchedAt }
        : null,
      chlorophyll: chlorophyll
        ? {
            available: chlorophyll.available,
            medianMgM3: chlorophyll.medianMgM3,
            date: chlorophyll.date,
            dataset: chlorophyll.dataset,
            resolutionKm: chlorophyll.resolutionKm,
            note: chlorophyll.note,
          }
        : null,
      imagery: imagery ? { layer: imagery.layer, date: imagery.date, url: imagery.url } : null,
    };
  } catch {
    initialContext = null;
  }

  return (
    <main className="grain min-h-screen w-full overflow-x-hidden bg-abyss px-3 py-4 sm:px-6">
      <div className="mx-auto w-full min-w-0 max-w-3xl">
        <PlaceObservations place={{ lat: point.lat, lon: point.lon, label }} initial={initial} initialContext={initialContext} />
        <p className="mt-4 text-[10px] leading-relaxed text-mist/70">
          Observation history is per place and append-only. Weather from Open-Meteo (CC BY 4.0), chlorophyll from NOAA CoastWatch ERDDAP, imagery dates from NASA
          GIBS. Water polygons from OpenStreetMap (ODbL).
        </p>
      </div>
    </main>
  );
}
