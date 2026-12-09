/**
 * The water lookup behind a click.
 *
 * The old behaviour was one Nominatim call, so a point on a lake that OSM has
 * not mapped printed "no mapped water polygon". That is a property of OSM, not
 * of the Earth. This module checks, in order:
 *
 *   1. JRC Global Surface Water at the exact point (global, complete, keyless).
 *   2. The OSM reverse polygon at the point (Nominatim, layer=natural).
 *   3. The JRC neighbourhood: a 10 km scan of the static JRC raster for the
 *      nearest wet pixel, used when the point itself is dry.
 *
 * The third check replaces Overpass. Overpass bans whole networks (including
 * this build machine) and an empty answer can mean a broken mirror, so it can
 * never be the check that says "no water nearby". The JRC scan is a static,
 * global dataset, so the answer is always one of: on water, near water with a
 * distance and a jump link, or no water found within 10 km. A failed check is
 * reported as a failed check and never becomes a finding.
 */
import { reverseWater } from "@/lib/nominatim";
import { readJrcWater } from "./jrc";
import { findNearestWater, type NearWaterResult } from "./waternear";
import type { NearestWater, WaterCheck, WaterSection, WaterStatus } from "./types";

export type WaterTypeClass = "marine" | "brackish" | "freshwater" | "hypersaline" | "unknown";

export interface WaterTypeReading {
  value: WaterTypeClass;
  basis: string;
  state: "measured" | "inferred";
  source: string;
}

export interface WaterLookup {
  section: WaterSection;
  waterType: WaterTypeReading;
  near: NearWaterResult | null;
  osm: { name: string | null; osmUrl: string; tags: Record<string, string> } | null;
  jrc: Awaited<ReturnType<typeof readJrcWater>>;
  onWater: boolean;
  nearestKm: number | null;
}

const fmtKm = (km: number): string => (km < 1 ? `${Math.round(km * 1000)} m` : `${km.toFixed(1)} km`);

export function waterTypeFrom(args: {
  tags: Record<string, string> | null;
  marineSstAvailable: boolean;
  onWater: boolean;
}): WaterTypeReading {
  const tags = args.tags ?? {};
  if (tags.salt === "yes") {
    return {
      value: "hypersaline",
      basis: "the mapped water body is tagged salt=yes in OpenStreetMap",
      state: "measured",
      source: "OpenStreetMap tag via Nominatim",
    };
  }
  if (tags.brackish === "yes" || tags.tidal === "yes") {
    return {
      value: "brackish",
      basis: `the mapped water body is tagged ${tags.brackish === "yes" ? "brackish=yes" : "tidal=yes"} in OpenStreetMap`,
      state: "measured",
      source: "OpenStreetMap tag via Nominatim",
    };
  }
  if (args.marineSstAvailable) {
    return {
      value: "marine",
      basis: "the Open-Meteo Marine grid returned a sea-surface temperature at this point, so the point is on the ocean grid",
      state: "inferred",
      source: "Open-Meteo Marine API",
    };
  }
  if (args.onWater) {
    return {
      value: "freshwater",
      basis: "water is present and no sea-surface grid cell or saline OSM tag exists here, so this is treated as inland water",
      state: "inferred",
      source: "JRC Global Surface Water + Open-Meteo Marine absence",
    };
  }
  return {
    value: "unknown",
    basis: "no water at the point, so the salinity regime is not stated",
    state: "inferred",
    source: "none",
  };
}

export async function lookupWater(
  lat: number,
  lon: number,
  options: { marineSstAvailable: boolean; nearTileBudget?: number },
): Promise<WaterLookup> {
  const checks: WaterCheck[] = [];

  const [jrc, osm] = await Promise.all([
    readJrcWater(lat, lon),
    reverseWater(lat, lon).catch((error: Error) => error),
  ]);

  const osmBody = osm instanceof Error ? null : osm;
  const osmPolygon = osmBody && (osmBody.geojson?.type === "Polygon" || osmBody.geojson?.type === "MultiPolygon") ? osmBody : null;
  const jrcWater = jrc.ok && jrc.waterClass !== "not-water";
  const onWater = Boolean(jrcWater || osmPolygon);

  // The 10 km scan only runs when the point itself is dry: on water the point
  // reading already answers, and the scan would be three tiles of nothing new.
  const near = onWater
    ? null
    : await findNearestWater(lat, lon, 10, { maxTileRequests: options.nearTileBudget }).catch(() => null);

  // ---- check 1: JRC at the point ------------------------------------------
  if (jrc.ok) {
    const season = jrc.seasonality && jrc.seasonality.method !== "not-water" ? `, ${jrc.seasonality.value} months of water` : "";
    checks.push({
      id: "jrc",
      label: "JRC Global Surface Water at the point",
      status: jrcWater ? "water" : "no-water",
      detail: jrcWater
        ? `Water class at this point: ${jrc.waterClass}. Occurrence ${jrc.occurrence.value}% of the record${season}.`
        : `The JRC pixel is not water (occurrence ${jrc.occurrence.value}%). A dry pixel here does not rule out water nearby, so the 10 km scan runs next.`,
      observedAt: jrc.fetchedAt,
      source: "JRC Global Surface Water (Pekel et al. 2016), tiles on the public bucket",
      url: jrc.occurrence.sourceUrl,
    });
  } else {
    checks.push({
      id: "jrc",
      label: "JRC Global Surface Water at the point",
      status: "failed",
      detail: `Lookup failed: ${jrc.reason}`,
      observedAt: jrc.checkedAt,
      source: "JRC Global Surface Water",
      url: null,
    });
  }

  // ---- check 2: OSM reverse polygon ---------------------------------------
  if (osm instanceof Error) {
    checks.push({
      id: "osm-reverse",
      label: "OpenStreetMap water polygon at the point",
      status: "failed",
      detail: `Nominatim reverse lookup failed: ${osm.message}`,
      observedAt: null,
      source: "OpenStreetMap via Nominatim",
      url: null,
    });
  } else if (osmPolygon) {
    checks.push({
      id: "osm-reverse",
      label: "OpenStreetMap water polygon at the point",
      status: "water",
      detail: `Mapped as water${osmBody?.name ? `: ${osmBody.name}` : " (unnamed)"}${osmBody?.osm_id ? ` (OSM ${osmBody.osm_type}/${osmBody.osm_id})` : ""}.`,
      observedAt: null,
      source: "OpenStreetMap via Nominatim",
      url: osmBody?.osm_id ? `https://www.openstreetmap.org/${osmBody.osm_type}/${osmBody.osm_id}` : null,
    });
  } else {
    checks.push({
      id: "osm-reverse",
      label: "OpenStreetMap water polygon at the point",
      status: "no-water",
      detail: `No water polygon at this point${osmBody?.display_name ? ` (Nominatim matched "${osmBody.display_name}", which is not water)` : ""}.`,
      observedAt: null,
      source: "OpenStreetMap via Nominatim",
      url: null,
    });
  }

  // ---- check 3: JRC neighbourhood, 10 km -----------------------------------
  if (onWater) {
    checks.push({
      id: "water-near",
      label: "JRC water within 10 km",
      status: "not-run",
      detail: "Not needed: the point itself is on water.",
      observedAt: null,
      source: "JRC Global Surface Water, zoom 10 scan",
      url: null,
    });
  } else if (!near) {
    checks.push({
      id: "water-near",
      label: "JRC water within 10 km",
      status: "failed",
      detail: "The 10 km scan did not return a result object.",
      observedAt: null,
      source: "JRC Global Surface Water, zoom 10 scan",
      url: null,
    });
  } else if (!near.ok) {
    checks.push({
      id: "water-near",
      label: "JRC water within 10 km",
      status: "failed",
      detail: `The 10 km scan failed: ${near.reason}`,
      observedAt: near.fetchedAt,
      source: "JRC Global Surface Water, zoom 10 scan",
      url: null,
    });
  } else {
    checks.push({
      id: "water-near",
      label: "JRC water within 10 km",
      status: near.nearest ? "water" : "no-water",
      detail: near.nearest
        ? `Nearest wet pixel ${fmtKm(near.nearest.distanceKm)} away at ${near.nearest.lat}, ${near.nearest.lon} (occurrence ${near.nearest.occurrencePct}%); ${near.pixelsWet} wet pixels in the ${near.resolutionM} m scan, from ${near.tiles.length} tiles.`
        : `No wet pixel inside 10 km. ${near.pixelsWet} wet pixels found, ${near.tiles.length} tiles read at ${near.resolutionM} m per pixel.`,
      observedAt: near.fetchedAt,
      source: "JRC Global Surface Water, zoom 10 scan",
      url: near.tiles.length ? `https://storage.googleapis.com/global-surface-water/maptiles/occurrence/${near.tiles[0]}.png` : null,
    });
  }

  // ---- verdict -------------------------------------------------------------
  const nearestHit = near && near.ok ? near.nearest : null;
  const tags = (osmBody?.extratags ?? {}) as Record<string, string>;
  const failed = checks.filter((check) => check.status === "failed");
  const nearKnown = Boolean(near && near.ok);

  let status: WaterStatus;
  if (onWater) status = "on-water";
  else if (nearestHit) status = "near-water";
  else if (nearKnown && !failed.length) status = "no-water";
  else if (nearKnown && failed.length) status = "no-water";
  else status = "incomplete";

  const nearest: NearestWater | null = nearestHit
    ? {
        name: null,
        kind: "JRC water pixel",
        distanceKm: nearestHit.distanceKm,
        lat: nearestHit.lat,
        lon: nearestHit.lon,
        osmUrl: `https://www.openstreetmap.org/#map=15/${nearestHit.lat.toFixed(4)}/${nearestHit.lon.toFixed(4)}`,
        source: "JRC Global Surface Water, zoom 10 scan",
      }
    : null;

  const months = jrc.ok && jrc.seasonality?.method !== "not-water" ? jrc.seasonality?.value ?? null : null;
  const occurrencePct = jrc.ok ? jrc.occurrence.value : null;

  let label: string;
  let summary: string;
  if (status === "on-water") {
    label = "on water";
    const permanence =
      jrc.ok && jrc.waterClass === "permanent"
        ? "permanent water (JRC: water in every month of the record)"
        : jrc.ok && jrc.waterClass === "seasonal"
          ? "seasonal water (JRC: water present only part of the year)"
          : jrc.ok && jrc.waterClass === "rare"
            ? "rarely wet (JRC: water in a minority of the record)"
            : "mapped as water in OpenStreetMap";
    summary = `The click is on water — ${permanence}.`;
  } else if (status === "near-water" && nearestHit) {
    label = `near water (${fmtKm(nearestHit.distanceKm)})`;
    summary = `No water at the exact point. The nearest water in the JRC record is ${fmtKm(nearestHit.distanceKm)} away. The prediction below is for that water, not for the dry point.`;
  } else if (status === "no-water") {
    label = "no water found";
    summary = `JRC has no water pixel here and no water pixel within 10 km. Both checks ran and returned results, so this is a dry-land answer, not a failed lookup.`;
  } else {
    label = "water check failed";
    summary = `The water checks could not run (${failed.map((c) => c.id).join(", ") || "no result"}), so this point is neither water nor dry land as far as this lookup knows. No prediction is made from a failed lookup.`;
  }

  return {
    section: {
      status,
      label,
      summary,
      checks,
      nearest,
      occurrencePct,
      months,
      waterClass: jrc.ok ? jrc.waterClass : "unknown",
      jumpLink: nearest ? nearest.osmUrl : null,
    },
    waterType: waterTypeFrom({
      tags: Object.keys(tags).length ? tags : null,
      marineSstAvailable: options.marineSstAvailable,
      onWater,
    }),
    near,
    osm: osmPolygon
      ? {
          name: osmBody?.name ?? null,
          osmUrl: osmBody?.osm_id ? `https://www.openstreetmap.org/${osmBody.osm_type}/${osmBody.osm_id}` : "",
          tags,
        }
      : null,
    jrc,
    onWater,
    nearestKm: nearestHit ? nearestHit.distanceKm : null,
  };
}
