import { NextResponse } from "next/server";
import { ensureDb, getDb, type RatingRow, type RevisionRow, type SiteRow } from "@/lib/db";
import { toSite } from "@/lib/site-view";
import { editorName, fingerprint, moderatorKeyMatches, rateLimit, sanitiseSiteInput } from "@/lib/api";
import { buildEditReviewInput, moderatorReview, reviewDeclineMessage, reviewEdit } from "@/lib/edits/review";
import { findAcceptedDuplicate, saveEditReview } from "@/lib/edits/store";
import type { SitePayload } from "@/lib/types";

export const dynamic = "force-dynamic";

async function loadSite(slug: string) {
  const db = await getDb();
  const rows = await db.all<SiteRow>("SELECT * FROM sites WHERE slug = ?", [slug]);
  const row = rows[0];
  if (!row) return null;
  const ratings = await db.all<RatingRow>("SELECT * FROM ratings WHERE site_id = ?", [row.id]);
  const revs = await db.all<RevisionRow>("SELECT * FROM revisions WHERE site_id = ? ORDER BY rev DESC", [row.id]);
  return { row, ratings, revisions: revs, site: toSite(row, ratings, revs.length) };
}

export async function GET(_request: Request, context: { params: Promise<{ slug: string }> }) {
  await ensureDb();
  const { slug } = await context.params;
  const loaded = await loadSite(slug);
  if (!loaded) return NextResponse.json({ error: "Site not found." }, { status: 404 });
  // Moderation means the page disappears, not just the write routes.
  if (loaded.row.status === "hidden") {
    return NextResponse.json({ error: "This site is hidden by a moderator." }, { status: 404 });
  }
  return NextResponse.json({
    site: loaded.site,
    revisions: loaded.revisions.map((r) => ({
      revision: r.rev,
      editor: r.editor,
      summary: r.summary,
      createdAt: r.created_at,
      status: r.status,
    })),
  });
}

export async function PATCH(request: Request, context: { params: Promise<{ slug: string }> }) {
  await ensureDb();
  const db = await getDb();
  const { slug } = await context.params;
  const loaded = await loadSite(slug);
  if (!loaded) return NextResponse.json({ error: "Site not found." }, { status: 404 });
  if (loaded.row.status === "hidden") {
    return NextResponse.json({ error: "This site is hidden by a moderator and cannot be edited." }, { status: 403 });
  }

  const limit = rateLimit(`edit:${await fingerprint(request, "site-edit")}`, 20, 60 * 60 * 1000);
  if (!limit.ok) {
    return NextResponse.json({ error: "Too many edits from this client. Try again later." }, { status: 429, headers: { "retry-after": String(limit.retryAfter) } });
  }

  let body: any;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const revision = Number(body.revision);
  if (!Number.isInteger(revision) || revision !== loaded.row.current_revision) {
    return NextResponse.json(
      { error: `This site changed since you loaded it (current revision ${loaded.row.current_revision}). Reload the history and try again.` },
      { status: 409 },
    );
  }

  const parsed = sanitiseSiteInput(body.changes ?? body, { requireName: false });
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const changes = parsed.value ?? {};
  if (!Object.keys(changes).length) return NextResponse.json({ error: "No editable fields were supplied." }, { status: 400 });

  const editor = editorName(body.editor);
  const summary = typeof body.summary === "string" && body.summary.trim() ? body.summary.trim().slice(0, 300) : "Updated site details";
  const now = new Date().toISOString();
  const nextRev = loaded.row.current_revision + 1;
  const merged: SitePayload = { ...JSON.parse(loaded.row.payload), ...changes, editor };

  // Groq reviews the text before it becomes visible. The moderator key skips
  // the machine, because a person always overrides it.
  const reviewInput = await buildEditReviewInput({ ...merged, summary });
  const trusted = moderatorKeyMatches(request);
  const duplicate = trusted ? null : await findAcceptedDuplicate(db, reviewInput.textKey);
  const review = trusted
    ? moderatorReview("Edit submitted with the moderator key; the machine review was skipped.")
    : await reviewEdit(reviewInput, duplicate ? { id: duplicate.id, summary: duplicate.summary } : null);
  const reviewId = crypto.randomUUID();

  if (review.verdict === "decline") {
    await saveEditReview(db, {
      id: reviewId,
      siteSlug: slug,
      revision: null,
      baseRevision: loaded.row.current_revision,
      editor,
      summary,
      review,
      proposed: merged,
      textKey: reviewInput.textKey,
      createdAt: now,
    });
    return NextResponse.json({ error: reviewDeclineMessage(review), review, declined: true }, { status: 422 });
  }

  const held = review.verdict === "hold";
  merged.reviewPending = held;
  merged.reviewPendingRevision = held ? nextRev : null;
  merged.reviewPendingAt = held ? now : null;

  const lat = typeof merged.lat === "number" ? merged.lat : loaded.row.lat;
  const lon = typeof merged.lon === "number" ? merged.lon : loaded.row.lon;

  const update = await db.run(
    `UPDATE sites SET payload = ?, name = ?, lat = ?, lon = ?, current_revision = ?, updated_at = ?, records = ?
     WHERE id = ? AND current_revision = ?`,
    [JSON.stringify(merged), merged.name, lat, lon, nextRev, now, merged.records ?? loaded.row.records, loaded.row.id, revision],
  );
  if (update.changes === 0) {
    return NextResponse.json({ error: "Concurrent edit detected. Reload and try again." }, { status: 409 });
  }

  await db.batch([
    {
      sql: `INSERT INTO revisions (id, site_id, rev, editor, summary, snapshot_json, status, created_at) VALUES (?,?,?,?,?,?,?,?)`,
      params: [crypto.randomUUID(), loaded.row.id, nextRev, editor, summary, JSON.stringify(merged), "current", now],
    },
    {
      sql: `UPDATE revisions SET status = 'superseded' WHERE site_id = ? AND rev < ? AND status = 'current'`,
      params: [loaded.row.id, nextRev],
    },
  ]);

  await saveEditReview(db, {
    id: reviewId,
    siteSlug: slug,
    revision: nextRev,
    baseRevision: loaded.row.current_revision,
    editor,
    summary,
    review,
    proposed: merged,
    textKey: reviewInput.textKey,
    createdAt: now,
  });

  const refreshed = await loadSite(slug);
  return NextResponse.json({ site: refreshed?.site, revision: nextRev, review });
}
