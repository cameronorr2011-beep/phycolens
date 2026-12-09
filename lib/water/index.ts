/**
 * The single function the map UI is meant to call later.
 *
 * Give it a bbox, get back every water body the tiles know about, each with
 *   - a class from OSM (lake / river / pond / ocean, and `intermittent`),
 *   - JRC months-of-water and a permanent/seasonal/ephemeral class (1984–2020),
 *   - a current status from Sentinel-2 NDWI with the scene date attached,
 *   - its own provenance record.
 *
 * Nothing here invents a water body: bodies come from the tile geometry, and
 * an observation is `null` when the source has no data for that spot.
 */
import { bboxCenter, bboxSpanDeg, normalizeBBox } from "./bbox";
import { findBestScene, findSceneForPoint, sampleNdwi, type SceneRef } from "./sentinel";
import { sampleJrc, JRC_GSW } from "./jrc";
import { listWaterBodies, OPENFREEMAP, type OsmSourceConfig } from "./osm-tiles";
import type {
  BBox,
  CapReport,
  CurrentObservation,
  JrcObservation,
  WaterAtBBoxResult,
  WaterBody,
  WaterSourceSummary,
} from "./types";

export interface WaterQueryOptions {
  /** Cap on bodies returned. Default 60. */
  maxBodies?: number;
  /** Cap on tile GETs. Default 16. */
  maxTiles?: number;
  /** Force a tile zoom instead of choosing one from the bbox. */
  zoom?: number;
  /** How many bodies get JRC + Sentinel-2 lookups. Default 8. */
  enrich?: number;
  /** Sentinel-2 lookback window. Default 120 days. */
  daysBack?: number;
  /** Reject scenes cloudier than this. Default 40. */
  maxCloudPct?: number;
  source?: OsmSourceConfig;
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      out[index] = await fn(items[index], index);
    }
  });
  await Promise.all(workers);
  return out;
}

function toCurrent(scene: SceneRef, ndwi: Awaited<ReturnType<typeof sampleNdwi>>): CurrentObservation {
  return {
    status: ndwi.status,
    reason: ndwi.reason,
    waterShare: ndwi.waterShare,
    sclWaterShare: ndwi.sclWaterShare,
    ndwiMean: ndwi.ndwiMean,
    usablePixels: ndwi.usablePixels,
    sceneId: scene.id,
    collection: scene.collection,
    acquiredAt: scene.acquiredAt,
    cloudCoverPct: scene.cloudCoverPct,
    provenance: ndwi.provenance,
  };
}

export async function waterAt(bboxInput: BBox, opts: WaterQueryOptions = {}): Promise<WaterAtBBoxResult> {
  const bbox = normalizeBBox(bboxInput);
  if (!bbox) throw new Error("Invalid bbox: need west < east, south < north, |lat| ≤ 85.");
  if (bboxSpanDeg(bbox) > 10) throw new Error("bbox spans more than 10°; request a smaller area.");

  const notes: string[] = [];
  const listing = await listWaterBodies(bbox, {
    maxTiles: opts.maxTiles ?? 16,
    maxBodies: opts.maxBodies ?? 60,
    zoom: opts.zoom,
    source: opts.source ?? OPENFREEMAP,
  });
  notes.push(...listing.notes);

  const enrichCount = Math.min(opts.enrich ?? 8, listing.bodies.length);
  const scenesUsed = new Map<string, SceneRef>();
  const targets = listing.bodies.slice(0, enrichCount);
  const cap: CapReport = { ...listing.cap };

  await mapLimit(targets, 3, async (body) => {
    const tasks: Promise<void>[] = [];

    tasks.push(
      sampleJrc(body.centroid.lat, body.centroid.lon)
        .then((jrc: JrcObservation | null) => {
          body.jrc = jrc;
          if (!jrc) body.notes.push("JRC Global Surface Water has no water for this spot (or the tile was unreadable).");
        })
        .catch((err) => {
          body.notes.push(`JRC lookup failed: ${err instanceof Error ? err.message : String(err)}`);
        }),
    );

    tasks.push(
      findSceneForPoint(body.centroid.lat, body.centroid.lon, {
        daysBack: opts.daysBack ?? 120,
        maxCloudPct: opts.maxCloudPct ?? 40,
      })
        .then((picked) => {
          if (!picked.scene || !picked.observation) {
            body.notes.push(
              `No Sentinel-2 scene under ${opts.maxCloudPct ?? 40}% cloud in the last ${opts.daysBack ?? 120} days covers this point; current status is unknown, not "dry".`,
            );
            return;
          }
          body.current = toCurrent(picked.scene, picked.observation);
          scenesUsed.set(picked.scene.id, picked.scene);
        })
        .catch((err) => {
          body.notes.push(`Sentinel-2 lookup failed: ${err instanceof Error ? err.message : String(err)}`);
        }),
    );

    await Promise.all(tasks);
    if (body.intermittent) body.notes.push("OSM tags this water as intermittent (seasonal/occasional).");
    if (body.jrc && body.jrc.seasonClass === "none" && body.waterClass !== "ocean") {
      body.notes.push(
        "JRC's 30 m grid found no water at this centroid — expected for channels and small ponds narrower than one Landsat pixel; it is not evidence that the feature is dry.",
      );
    }
    const inside =
      body.centroid.lon >= bbox.west &&
      body.centroid.lon <= bbox.east &&
      body.centroid.lat >= bbox.south &&
      body.centroid.lat <= bbox.north;
    if (!inside) {
      body.notes.push("Body extends past the requested bbox; area and centroid cover the whole fetched geometry.");
    }
  });

  if (listing.bodies.length > enrichCount) {
    cap.hit = true;
    if (!cap.kind) {
      cap.kind = "enrichment";
      cap.limit = enrichCount;
    }
    const detail = `Class and current-status lookups were run for the ${enrichCount} largest bodies only; the other ${listing.bodies.length - enrichCount} carry tile geometry but no JRC/Sentinel-2 observation.`;
    cap.detail = cap.detail ? `${cap.detail.replace(/\.?$/, ".")} ${detail}` : detail;
  }

  // A desert playa can have no OSM polygon at all. Rather than return an empty
  // list and imply "no water", probe the middle of the bbox with both sources.
  let centerProbe: WaterAtBBoxResult["centerProbe"] | undefined;
  let centerScene: SceneRef | null = null;
  if (listing.bodies.length === 0) {
    const center = bboxCenter(bbox);
    const picked = await findBestScene(bbox, {
      daysBack: opts.daysBack ?? 120,
      maxCloudPct: opts.maxCloudPct ?? 40,
    }).catch(() => ({ scene: null, preview: null, tried: 0 }));
    const jrc = await sampleJrc(center.lat, center.lon).catch(() => null);
    const ndwi = picked.preview;
    centerScene = picked.scene;
    centerProbe = {
      centroid: center,
      jrc,
      current: picked.scene && ndwi ? toCurrent(picked.scene, ndwi) : null,
      note: "No OSM water polygon here, so this is a point probe at the bbox centre rather than a body.",
    };
    notes.push(centerProbe.note);
  }

  const sceneList = [...scenesUsed.values()];
  if (centerScene) sceneList.push(centerScene);
  const primaryScene = sceneList[0] ?? null;
  if (sceneList.length > 1) {
    notes.push(
      `Bodies were observed on ${sceneList.length} different Sentinel-2 scenes (${sceneList.map((s) => s.id).join(", ")}); each body carries its own scene id and date.`,
    );
  }
  if (sceneList.length === 0) {
    notes.push(
      `No Sentinel-2 scene under ${opts.maxCloudPct ?? 40}% cloud in the last ${opts.daysBack ?? 120} days covers this bbox; current status is unknown, not "dry".`,
    );
  }

  const sources: WaterSourceSummary[] = [
    {
      id: listing.source.config.id,
      name: listing.source.config.name,
      role: "Water inventory + names + OSM intermittent flag",
      resolutionM: null,
      dateRange: "continuously updated OSM extract",
      licence: listing.source.config.licence,
      url: listing.source.tiles,
    },
    {
      id: JRC_GSW.collection,
      name: JRC_GSW.name,
      role: "Seasonal vs permanent water, months of water",
      resolutionM: JRC_GSW.resolutionM,
      dateRange: "1984-03-01 to 2020-12-31",
      licence: JRC_GSW.licence,
      url: JRC_GSW.stacUrl,
    },
    {
      id: "sentinel-2-l2a",
      name: "Sentinel-2 L2A (Earth Search STAC)",
      role: "Whether water is present now (NDWI), with scene date",
      resolutionM: 10,
      dateRange: primaryScene ? primaryScene.acquiredAt : `no usable scene in the last ${opts.daysBack ?? 120} days`,
      licence: "Copernicus Sentinel data — free and open, attribution required",
      url: primaryScene?.stacUrl ?? "https://earth-search.aws.element84.com/v1",
    },
  ];

  return {
    bbox,
    zoom: listing.zoom,
    tilesFetched: listing.tilesFetched,
    bodies: listing.bodies as WaterBody[],
    cap,
    enriched: enrichCount,
    sources,
    currentScene: primaryScene
      ? {
          id: primaryScene.id,
          collection: primaryScene.collection,
          acquiredAt: primaryScene.acquiredAt,
          cloudCoverPct: primaryScene.cloudCoverPct,
          url: primaryScene.stacUrl,
        }
      : null,
    centerProbe,
    notes,
    generatedAt: new Date().toISOString(),
  };
}

export { listWaterBodies, resolveTileSource, OPENFREEMAP, VERSATILES } from "./osm-tiles";
export { sampleJrc, findJrcItem, getSasToken, JRC_GSW } from "./jrc";
export { findLatestScene, findBestScene, findSceneForPoint, searchScenes, sampleNdwi, currentWaterAt, EARTH_SEARCH } from "./sentinel";
export * from "./types";
