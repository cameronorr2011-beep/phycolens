import { NextResponse } from "next/server";
import { ensureDb, getDb, type Db, type RevisionRow, type SiteRow } from "@/lib/db";
import { moderatorConfigured, moderatorKeyMatches } from "@/lib/api";
import type { SitePayload } from "@/lib/types";
import { getEditReview, parseReview, recentEditReviews, setReviewDecision, type EditReviewRow } from "@/lib/edits/store";
import { groqEnabled } from "@/lib/groq";
import type { EditReview } from "@/lib/edits/review";

export const dynamic = "force-dynamic";

/** One owner for the pending-review fields in a site payload. */
function clearReview(payload: any) {
  payload.reviewPending = false;
  payload.reviewPendingRevision = null;
  payload.reviewPendingAt = null;
  return payload;
}

function reviewView(row: EditReviewRow) {
  const review = parseReview(row);
  if (!review) return null;
  return {
    id: row.id,
    slug: row.site_slug,
    revision: row.revision,
    baseRevision: row.base_revision,
    editor: row.editor,
    summary: row.summary,
    verdict: row.verdict,
    review,
    createdAt: row.created_at,
  };
}

async function queue() {
  const db = await getDb();
  const sites = await db.all<SiteRow>("SELECT * FROM sites ORDER BY updated_at DESC");
  const recent = await db.all<RevisionRow & { site_name?: string }>(
    `SELECT r.*, s.name AS site_name FROM revisions r JOIN sites s ON s.id = r.site_id ORDER BY r.created_at DESC LIMIT 40`,
  );
  const reviewRows = await recentEditReviews(db, 60);
  const reviews = reviewRows.map(reviewView).filter((r): r is NonNullable<ReturnType<typeof reviewView>> => r != null);
  const reviewBySiteRev = new Map<string, (typeof reviews)[number]>();
  for (const r of reviews) {
    if (r.revision == null) continue;
    const key = `${r.slug}#${r.revision}`;
    if (!reviewBySiteRev.has(key)) reviewBySiteRev.set(key, r);
  }

  const byId = new Map(sites.map((s) => [s.id, s]));
  const hidden = sites.filter((s) => s.status === "hidden");
  const payloads = new Map<string, any>();
  for (const s of sites) {
    try {
      payloads.set(s.id, JSON.parse(s.payload));
    } catch {
      payloads.set(s.id, null);
    }
  }
  const pending = sites
    .map((s) => {
      const payload = payloads.get(s.id);
      if (payload?.reviewPending !== true) return null;
      const revision = Number(payload.reviewPendingRevision ?? s.current_revision);
      return {
        slug: s.slug,
        name: s.name,
        revision,
        editor: String(payload.editor ?? "anonymous"),
        at: String(payload.reviewPendingAt ?? s.updated_at),
        review: reviewBySiteRev.get(`${s.slug}#${revision}`) ?? null,
      };
    })
    .filter((p): p is { slug: string; name: string; revision: number; editor: string; at: string; review: (typeof reviews)[number] | null } => p != null);
  const pendingSlugs = new Set(pending.map((p) => p.slug));
  // A site already listed as pending review is not repeated as unreviewed.
  const unreviewed = sites.filter((s) => {
    if (s.kind !== "community" || pendingSlugs.has(s.slug)) return false;
    return payloads.get(s.id)?.unreviewed !== false;
  });
  const logs = await db.all<{ action: string; target: string; actor: string | null; note: string | null; created_at: string }>(
    "SELECT action, target, actor, note, created_at FROM moderation_log ORDER BY created_at DESC LIMIT 30",
  );

  return {
    enabled: moderatorConfigured(),
    groqEnabled: groqEnabled(),
    pending,
    hidden: hidden.map((s) => ({ slug: s.slug, name: s.name, kind: s.kind, updatedAt: s.updated_at })),
    unreviewed: unreviewed.map((s) => ({ slug: s.slug, name: s.name, updatedAt: s.updated_at })),
    recentEdits: recent.map((r) => {
      const site = byId.get(r.site_id);
      const review = site ? reviewBySiteRev.get(`${site.slug}#${r.rev}`) ?? null : null;
      return {
        slug: site?.slug ?? "",
        siteName: r.site_name ?? "",
        revision: r.rev,
        editor: r.editor,
        summary: r.summary,
        createdAt: r.created_at,
        status: r.status,
        review,
      };
    }),
    reviews,
    log: logs,
  };
}

async function logAction(db: Db, action: string, target: string, note: string | null, now: string) {
  await db.run(
    "INSERT INTO moderation_log (id, action, target, actor, note, created_at) VALUES (?,?,?,?,?,?)",
    [crypto.randomUUID(), action, target, "moderator", note, now],
  );
}

/** A moderator always overrides the machine, so the stored verdict is replaced. */
function overrideReview(review: EditReview, verdict: "accept" | "decline", note: string | null, now: string): EditReview {
  return {
    ...review,
    verdict,
    summary:
      verdict === "accept"
        ? "Accepted by a person with the moderator key, overriding the machine review."
        : "Declined by a person with the moderator key, overriding the machine review.",
    override: { by: "moderator", at: now, note },
  };
}

async function acceptEdit(db: Db, reviewId: string, note: string | null, now: string) {
  const record = await getEditReview(db, reviewId);
  if (!record) return NextResponse.json({ error: "Review not found." }, { status: 404 });
  const review = parseReview(record);
  if (!review || !record.proposed_json) return NextResponse.json({ error: "This review has no stored edit to accept." }, { status: 400 });

  let proposed: SitePayload;
  try {
    proposed = JSON.parse(record.proposed_json) as SitePayload;
  } catch {
    return NextResponse.json({ error: "The stored edit is not readable." }, { status: 400 });
  }

  const siteRows = await db.all<SiteRow>("SELECT * FROM sites WHERE slug = ?", [record.site_slug]);
  const site = siteRows[0];
  const decided = overrideReview(review, "accept", note, now);

  if (site) {
    if (record.base_revision != null && site.current_revision !== record.base_revision) {
      return NextResponse.json(
        { error: "The site changed after this edit was reviewed, so the stored edit is stale. Ask for a fresh edit." },
        { status: 409 },
      );
    }
    const nextRev = site.current_revision + 1;
    const payload = clearReview({ ...proposed, editor: proposed.editor ?? record.editor ?? "moderator", unreviewed: false });
    const update = await db.run(
      `UPDATE sites SET payload = ?, name = ?, lat = ?, lon = ?, current_revision = ?, updated_at = ? WHERE id = ? AND current_revision = ?`,
      [JSON.stringify(payload), payload.name ?? site.name, payload.lat ?? site.lat, payload.lon ?? site.lon, nextRev, now, site.id, site.current_revision],
    );
    if (update.changes === 0) return NextResponse.json({ error: "Concurrent edit detected. Reload and try again." }, { status: 409 });
    await db.batch([
      {
        sql: `INSERT INTO revisions (id, site_id, rev, editor, summary, snapshot_json, status, created_at) VALUES (?,?,?,?,?,?,?,?)`,
        params: [
          crypto.randomUUID(),
          site.id,
          nextRev,
          "moderator",
          record.summary ? `Accepted override: ${record.summary}` : "Accepted by moderator override",
          JSON.stringify(payload),
          "current",
          now,
        ],
      },
      {
        sql: `UPDATE revisions SET status = 'superseded' WHERE site_id = ? AND rev < ? AND status = 'current'`,
        params: [site.id, nextRev],
      },
    ]);
    await setReviewDecision(db, record.id, decided, nextRev);
    await logAction(db, "accept-edit", `${record.site_slug}#${nextRev}`, note, now);
  } else {
    // A declined new site has no row yet. The override creates it.
    const name = typeof proposed.name === "string" ? proposed.name : "";
    const lat = Number(proposed.lat);
    const lon = Number(proposed.lon);
    if (!name || !Number.isFinite(lat) || !Number.isFinite(lon)) {
      return NextResponse.json({ error: "The stored new site is incomplete." }, { status: 400 });
    }
    const id = crypto.randomUUID();
    const payload = clearReview({ ...proposed, name, kind: "community", lat, lon, editor: record.editor ?? proposed.editor ?? "moderator", unreviewed: false });
    await db.batch([
      {
        sql: `INSERT INTO sites (id, slug, payload, name, kind, lat, lon, records, status, current_revision, created_at, updated_at, created_by, seed_key)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)`,
        params: [id, record.site_slug, JSON.stringify(payload), name, "community", lat, lon, 0, "published", 1, now, now, "moderator"],
      },
      {
        sql: `INSERT INTO revisions (id, site_id, rev, editor, summary, snapshot_json, status, created_at) VALUES (?,?,?,?,?,?,?,?)`,
        params: [crypto.randomUUID(), id, 1, "moderator", `Accepted override of a declined new site`, JSON.stringify(payload), "current", now],
      },
    ]);
    await setReviewDecision(db, record.id, decided, 1);
    await logAction(db, "accept-edit", record.site_slug, note, now);
  }

  return NextResponse.json(await queue());
}

async function declineEdit(db: Db, reviewId: string, note: string | null, now: string) {
  const record = await getEditReview(db, reviewId);
  if (!record) return NextResponse.json({ error: "Review not found." }, { status: 404 });
  const review = parseReview(record);
  if (!review) return NextResponse.json({ error: "The stored review is not readable." }, { status: 400 });
  if (record.revision == null) {
    return NextResponse.json({ error: "This edit was never published, so there is nothing to take down." }, { status: 400 });
  }

  const siteRows = await db.all<SiteRow>("SELECT * FROM sites WHERE slug = ?", [record.site_slug]);
  const site = siteRows[0];
  if (!site) return NextResponse.json({ error: "Site not found." }, { status: 404 });
  if (site.current_revision !== record.revision) {
    return NextResponse.json(
      { error: "The site has moved on since this edit, so it cannot be taken down by revision. Hide the site or hide the newer revision." },
      { status: 409 },
    );
  }

  const decided = overrideReview(review, "decline", note, now);
  const previous = await db.all<RevisionRow>(
    "SELECT * FROM revisions WHERE site_id = ? AND rev < ? ORDER BY rev DESC LIMIT 1",
    [site.id, record.revision],
  );
  const prior = previous[0];

  if (!prior) {
    // Revision 1 of a new site: the only way to decline it is to hide the site.
    const payload = clearReview(JSON.parse(site.payload));
    await db.run("UPDATE sites SET status = 'hidden', payload = ?, updated_at = ? WHERE id = ?", [JSON.stringify(payload), now, site.id]);
    await setReviewDecision(db, record.id, decided, null);
    await logAction(db, "decline-edit", `${record.site_slug}#${record.revision}`, note, now);
    return NextResponse.json(await queue());
  }

  let snapshot: SitePayload;
  try {
    snapshot = JSON.parse(prior.snapshot_json) as SitePayload;
  } catch {
    return NextResponse.json({ error: "The previous revision is not readable." }, { status: 500 });
  }
  const nextRev = site.current_revision + 1;
  const payload = clearReview({ ...snapshot, editor: "moderator", unreviewed: false });
  const update = await db.run(
    `UPDATE sites SET payload = ?, name = ?, lat = ?, lon = ?, current_revision = ?, updated_at = ? WHERE id = ? AND current_revision = ?`,
    [JSON.stringify(payload), payload.name ?? site.name, payload.lat ?? site.lat, payload.lon ?? site.lon, nextRev, now, site.id, site.current_revision],
  );
  if (update.changes === 0) return NextResponse.json({ error: "Concurrent edit detected. Reload and try again." }, { status: 409 });
  await db.batch([
    {
      sql: `INSERT INTO revisions (id, site_id, rev, editor, summary, snapshot_json, status, created_at) VALUES (?,?,?,?,?,?,?,?)`,
      params: [
        crypto.randomUUID(),
        site.id,
        nextRev,
        "moderator",
        record.summary ? `Declined override: ${record.summary}` : "Declined by moderator override",
        JSON.stringify(payload),
        "current",
        now,
      ],
    },
    {
      sql: "UPDATE revisions SET status = 'superseded' WHERE site_id = ? AND rev < ? AND status = 'current'",
      params: [site.id, nextRev],
    },
  ]);
  await setReviewDecision(db, record.id, decided, record.revision);
  await logAction(db, "decline-edit", `${record.site_slug}#${record.revision}`, note, now);
  return NextResponse.json(await queue());
}

/** Mark the newest machine review for a site with the moderator's decision. */
async function settleLatestReview(db: Db, slug: string, verdict: "accept" | "decline", note: string | null, now: string) {
  const rows = await db.all<EditReviewRow>(
    "SELECT * FROM edit_reviews WHERE site_slug = ? ORDER BY created_at DESC LIMIT 1",
    [slug],
  );
  const row = rows[0];
  if (!row || row.verdict === "decline") return;
  const review = parseReview(row);
  if (!review) return;
  await setReviewDecision(db, row.id, overrideReview(review, verdict, note, now), row.revision);
}

export async function GET() {
  await ensureDb();
  return NextResponse.json(await queue());
}

export async function POST(request: Request) {
  await ensureDb();
  if (!moderatorConfigured()) {
    return NextResponse.json(
      {
        error:
          "Moderation is disabled: set PHYCOLENS_MODERATOR_KEY in the server environment (Sites → Secrets) and redeploy to enable hide/approve actions.",
      },
      { status: 503 },
    );
  }
  if (!moderatorKeyMatches(request)) {
    return NextResponse.json({ error: "Invalid moderator key." }, { status: 401 });
  }

  let body: any;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const db = await getDb();
  const action = String(body.action || "");
  const slug = String(body.slug || "");
  const note = typeof body.note === "string" ? body.note.slice(0, 500) : null;
  const now = new Date().toISOString();

  if (action === "accept-edit" || action === "decline-edit") {
    const reviewId = String(body.reviewId || "");
    if (!reviewId) return NextResponse.json({ error: "reviewId is required for edit review actions." }, { status: 400 });
    return action === "accept-edit" ? acceptEdit(db, reviewId, note, now) : declineEdit(db, reviewId, note, now);
  }

  const rows = await db.all<SiteRow>("SELECT * FROM sites WHERE slug = ?", [slug]);
  const row = rows[0];
  if (!row) return NextResponse.json({ error: "Site not found." }, { status: 404 });

  switch (action) {
    case "hide-site": {
      // Hiding is itself a review decision, so it clears the pending flag.
      const hiddenPayload = clearReview(JSON.parse(row.payload));
      await db.batch([
        { sql: "UPDATE sites SET status = 'hidden', payload = ?, updated_at = ? WHERE id = ?", params: [JSON.stringify(hiddenPayload), now, row.id] },
        {
          sql: "INSERT INTO moderation_log (id, action, target, actor, note, created_at) VALUES (?,?,?,?,?,?)",
          params: [crypto.randomUUID(), action, slug, "moderator", note, now],
        },
      ]);
      await settleLatestReview(db, slug, "decline", note, now);
      break;
    }
    case "unhide-site": {
      await db.batch([
        { sql: "UPDATE sites SET status = 'published', updated_at = ? WHERE id = ?", params: [now, row.id] },
        {
          sql: "INSERT INTO moderation_log (id, action, target, actor, note, created_at) VALUES (?,?,?,?,?,?)",
          params: [crypto.randomUUID(), action, slug, "moderator", note, now],
        },
      ]);
      break;
    }
    case "approve-site": {
      const payload = clearReview(JSON.parse(row.payload));
      payload.unreviewed = false;
      await db.batch([
        { sql: "UPDATE sites SET payload = ?, updated_at = ? WHERE id = ?", params: [JSON.stringify(payload), now, row.id] },
        {
          sql: "INSERT INTO moderation_log (id, action, target, actor, note, created_at) VALUES (?,?,?,?,?,?)",
          params: [crypto.randomUUID(), action, slug, "moderator", note, now],
        },
      ]);
      await settleLatestReview(db, slug, "accept", note, now);
      break;
    }
    case "hide-revision":
    case "unhide-revision": {
      const rev = Number(body.revision);
      if (!Number.isInteger(rev)) return NextResponse.json({ error: "revision is required for revision actions." }, { status: 400 });
      const status = action === "hide-revision" ? "hidden" : "superseded";
      // Hiding a revision does not change the live site payload, so it cannot
      // settle a pending review: that edit is still being served. Approve or
      // hide the site to resolve it.
      await db.batch([
        { sql: "UPDATE revisions SET status = ? WHERE site_id = ? AND rev = ?", params: [status, row.id, rev] },
        {
          sql: "INSERT INTO moderation_log (id, action, target, actor, note, created_at) VALUES (?,?,?,?,?,?)",
          params: [crypto.randomUUID(), action, `${slug}#${rev}`, "moderator", note, now],
        },
      ]);
      break;
    }
    default:
      return NextResponse.json({ error: "Unknown action." }, { status: 400 });
  }

  return NextResponse.json(await queue());
}
