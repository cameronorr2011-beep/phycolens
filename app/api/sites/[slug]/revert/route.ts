import { NextResponse } from "next/server";
import { ensureDb, getDb, type RatingRow, type RevisionRow, type SiteRow } from "@/lib/db";
import { toSite } from "@/lib/site-view";
import { editorName, fingerprint, moderatorKeyMatches, rateLimit } from "@/lib/api";
import { buildEditReviewInput, moderatorReview, reviewDeclineMessage, reviewEdit } from "@/lib/edits/review";
import { saveEditReview } from "@/lib/edits/store";
import type { SitePayload } from "@/lib/types";

export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ slug: string }> }) {
  await ensureDb();
  const db = await getDb();
  const { slug } = await context.params;

  const limit = rateLimit(`revert:${await fingerprint(request, "revert")}`, 10, 60 * 60 * 1000);
  if (!limit.ok) return NextResponse.json({ error: "Too many reverts from this client." }, { status: 429 });

  let body: any;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const rows = await db.all<SiteRow>("SELECT * FROM sites WHERE slug = ?", [slug]);
  const row = rows[0];
  if (!row) return NextResponse.json({ error: "Site not found." }, { status: 404 });
  // Reverting is a write: a moderator-hidden site must stay frozen, as PATCH does.
  if (row.status === "hidden") return NextResponse.json({ error: "This site is hidden by a moderator." }, { status: 403 });

  const target = Number(body.revision);
  if (!Number.isInteger(target)) return NextResponse.json({ error: "revision must be an integer." }, { status: 400 });

  const revRows = await db.all<RevisionRow>("SELECT * FROM revisions WHERE site_id = ? AND rev = ?", [row.id, target]);
  const revRow = revRows[0];
  if (!revRow) return NextResponse.json({ error: `Revision ${target} does not exist for this site.` }, { status: 404 });

  const editor = editorName(body.editor);
  const now = new Date().toISOString();
  const nextRev = row.current_revision + 1;
  const snapshot = JSON.parse(revRow.snapshot_json) as SitePayload;
  const summary = typeof body.summary === "string" && body.summary.trim() ? body.summary.trim().slice(0, 300) : `Reverted to revision ${target}`;

  // A revert is an edit too. It goes through the same review, but not the
  // duplicate rule: restoring older content is the point of a revert.
  const reviewInput = await buildEditReviewInput({ ...snapshot, summary });
  const trusted = moderatorKeyMatches(request);
  const review = trusted
    ? moderatorReview("Revert submitted with the moderator key; the machine review was skipped.")
    : await reviewEdit(reviewInput, null);
  const reviewId = crypto.randomUUID();

  if (review.verdict === "decline") {
    await saveEditReview(db, {
      id: reviewId,
      siteSlug: slug,
      revision: null,
      baseRevision: row.current_revision,
      editor,
      summary,
      review,
      proposed: { ...snapshot, editor },
      textKey: reviewInput.textKey,
      createdAt: now,
    });
    return NextResponse.json({ error: reviewDeclineMessage(review), review, declined: true }, { status: 422 });
  }

  const held = review.verdict === "hold";
  const payload: SitePayload = {
    ...snapshot,
    editor,
    reviewPending: held,
    reviewPendingRevision: held ? nextRev : null,
    reviewPendingAt: held ? now : null,
  };

  const update = await db.run(
    `UPDATE sites SET payload = ?, name = ?, lat = ?, lon = ?, current_revision = ?, updated_at = ? WHERE id = ? AND current_revision = ?`,
    [JSON.stringify(payload), payload.name ?? row.name, typeof payload.lat === "number" ? payload.lat : row.lat, typeof payload.lon === "number" ? payload.lon : row.lon, nextRev, now, row.id, row.current_revision],
  );
  if (update.changes === 0) return NextResponse.json({ error: "Concurrent edit detected. Reload and try again." }, { status: 409 });

  await db.batch([
    {
      sql: `INSERT INTO revisions (id, site_id, rev, editor, summary, snapshot_json, status, created_at) VALUES (?,?,?,?,?,?,?,?)`,
      params: [crypto.randomUUID(), row.id, nextRev, editor, summary, JSON.stringify(payload), "current", now],
    },
    {
      sql: `UPDATE revisions SET status = 'superseded' WHERE site_id = ? AND rev < ? AND status = 'current'`,
      params: [row.id, nextRev],
    },
  ]);

  await saveEditReview(db, {
    id: reviewId,
    siteSlug: slug,
    revision: nextRev,
    baseRevision: row.current_revision,
    editor,
    summary,
    review,
    proposed: payload,
    textKey: reviewInput.textKey,
    createdAt: now,
  });

  const ratings = await db.all<RatingRow>("SELECT * FROM ratings WHERE site_id = ?", [row.id]);
  const allRevs = await db.all<RevisionRow>("SELECT * FROM revisions WHERE site_id = ? ORDER BY rev DESC", [row.id]);
  const freshRows = await db.all<SiteRow>("SELECT * FROM sites WHERE id = ?", [row.id]);
  return NextResponse.json({ site: toSite(freshRows[0], ratings, allRevs.length), revision: nextRev, review });
}
