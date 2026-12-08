import { modelConfidence, summariseRatings } from "./confidence";
import type { RatingRow, RevisionRow, SiteRow } from "./db";
import type { Site, SitePayload } from "./types";

export function parsePayload(row: SiteRow): SitePayload {
  try {
    const parsed = JSON.parse(row.payload) as SitePayload;
    return { ...parsed, name: parsed.name || row.name, kind: (parsed.kind as SitePayload["kind"]) || (row.kind as SitePayload["kind"]) };
  } catch {
    return { name: row.name, kind: row.kind as SitePayload["kind"], lat: row.lat, lon: row.lon };
  }
}

export function toSite(row: SiteRow, ratings: RatingRow[], revisionCount: number): Site {
  const payload = parsePayload(row);
  const ratingSummary = summariseRatings(ratings.map((r) => ({ plausibility: r.plausibility, strain_interest: r.strain_interest, rater_key: r.rater_key })));
  const confidence = modelConfidence({ ...payload, kind: (payload.kind ?? row.kind) as SitePayload["kind"] }, ratingSummary);

  return {
    ...payload,
    id: row.id,
    slug: row.slug,
    lat: row.lat,
    lon: row.lon,
    records: payload.records ?? row.records ?? 0,
    status: row.status === "hidden" ? "hidden" : "published",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    createdBy: row.created_by,
    currentRevision: row.current_revision,
    revisionCount,
    confidence,
    ratings: ratingSummary,
  };
}

export function revisionSummary(row: RevisionRow) {
  return {
    revision: row.rev,
    editor: row.editor,
    summary: row.summary,
    createdAt: row.created_at,
    status: row.status,
  };
}
