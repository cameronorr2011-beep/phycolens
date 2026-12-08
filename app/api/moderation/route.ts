import { NextResponse } from "next/server";
import { ensureDb, getDb, type RevisionRow, type SiteRow } from "@/lib/db";
import { moderatorConfigured, moderatorKeyMatches } from "@/lib/api";

export const dynamic = "force-dynamic";

/** One owner for the pending-review fields in a site payload. */
function clearReview(payload: any) {
  payload.reviewPending = false;
  payload.reviewPendingRevision = null;
  payload.reviewPendingAt = null;
  return payload;
}

async function queue() {
  const db = await getDb();
  const sites = await db.all<SiteRow>("SELECT * FROM sites ORDER BY updated_at DESC");
  const recent = await db.all<RevisionRow & { site_name?: string }>(
    `SELECT r.*, s.name AS site_name FROM revisions r JOIN sites s ON s.id = r.site_id ORDER BY r.created_at DESC LIMIT 40`,
  );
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
      return {
        slug: s.slug,
        name: s.name,
        revision: Number(payload.reviewPendingRevision ?? s.current_revision),
        editor: String(payload.editor ?? "anonymous"),
        at: String(payload.reviewPendingAt ?? s.updated_at),
      };
    })
    .filter((p): p is { slug: string; name: string; revision: number; editor: string; at: string } => p != null);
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
    pending,
    hidden: hidden.map((s) => ({ slug: s.slug, name: s.name, kind: s.kind, updatedAt: s.updated_at })),
    unreviewed: unreviewed.map((s) => ({ slug: s.slug, name: s.name, updatedAt: s.updated_at })),
    recentEdits: recent.map((r) => ({
      slug: byId.get(r.site_id)?.slug ?? "",
      siteName: r.site_name ?? "",
      revision: r.rev,
      editor: r.editor,
      summary: r.summary,
      createdAt: r.created_at,
      status: r.status,
    })),
    log: logs,
  };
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
