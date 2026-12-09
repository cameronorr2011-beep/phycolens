import type { Db } from "@/lib/db";
import type { EditReview } from "./review";

export interface EditReviewRow {
  id: string;
  site_slug: string;
  revision: number | null;
  base_revision: number | null;
  editor: string | null;
  summary: string | null;
  verdict: string;
  review_json: string;
  proposed_json: string | null;
  text_key: string | null;
  created_at: string;
}

export interface SaveEditReviewInput {
  id: string;
  siteSlug: string;
  revision: number | null;
  baseRevision: number | null;
  editor: string;
  summary: string;
  review: EditReview;
  /** Full payload the edit would produce, kept so a moderator can accept it. */
  proposed: unknown;
  textKey: string;
  createdAt: string;
}

export async function saveEditReview(db: Db, input: SaveEditReviewInput): Promise<void> {
  await db.run(
    `INSERT INTO edit_reviews (id, site_slug, revision, base_revision, editor, summary, verdict, review_json, proposed_json, text_key, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    [
      input.id,
      input.siteSlug,
      input.revision,
      input.baseRevision,
      input.editor,
      input.summary,
      input.review.verdict,
      JSON.stringify(input.review),
      JSON.stringify(input.proposed),
      input.textKey,
      input.createdAt,
    ],
  );
}

export async function recentEditReviews(db: Db, limit = 40): Promise<EditReviewRow[]> {
  return db.all<EditReviewRow>("SELECT * FROM edit_reviews ORDER BY created_at DESC LIMIT ?", [limit]);
}

export async function getEditReview(db: Db, id: string): Promise<EditReviewRow | null> {
  const rows = await db.all<EditReviewRow>("SELECT * FROM edit_reviews WHERE id = ?", [id]);
  return rows[0] ?? null;
}

/** One accepted edit with the same text, used for the duplicate rule. */
export async function findAcceptedDuplicate(
  db: Db,
  textKey: string,
): Promise<{ id: string; summary: string | null; site_slug: string } | null> {
  const rows = await db.all<{ id: string; summary: string | null; site_slug: string }>(
    "SELECT id, summary, site_slug FROM edit_reviews WHERE text_key = ? AND verdict = 'accept' ORDER BY created_at DESC LIMIT 1",
    [textKey],
  );
  return rows[0] ?? null;
}

export async function setReviewDecision(db: Db, id: string, review: EditReview, revision: number | null): Promise<void> {
  await db.run(
    `UPDATE edit_reviews SET verdict = ?, review_json = ?${revision == null ? "" : ", revision = ?"} WHERE id = ?`,
    revision == null ? [review.verdict, JSON.stringify(review), id] : [review.verdict, JSON.stringify(review), revision, id],
  );
}

export function parseReview(row: EditReviewRow): EditReview | null {
  try {
    const parsed = JSON.parse(row.review_json) as EditReview;
    return parsed && typeof parsed.verdict === "string" ? parsed : null;
  } catch {
    return null;
  }
}
