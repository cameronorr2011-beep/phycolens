import { NextResponse } from "next/server";
import { ensureDb, getDb, type RevisionRow, type SiteRow } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: { params: Promise<{ slug: string }> }) {
  await ensureDb();
  const db = await getDb();
  const { slug } = await context.params;
  const rows = await db.all<SiteRow>("SELECT * FROM sites WHERE slug = ?", [slug]);
  const row = rows[0];
  if (!row) return NextResponse.json({ error: "Site not found." }, { status: 404 });

  const revisions = await db.all<RevisionRow>("SELECT * FROM revisions WHERE site_id = ? ORDER BY rev DESC", [row.id]);
  return NextResponse.json({
    slug,
    currentRevision: row.current_revision,
    revisions: revisions.map((r) => {
      let snapshot: unknown = null;
      try {
        snapshot = JSON.parse(r.snapshot_json);
      } catch {
        snapshot = null;
      }
      return {
        revision: r.rev,
        editor: r.editor,
        summary: r.summary,
        createdAt: r.created_at,
        status: r.status,
        snapshot,
      };
    }),
  });
}
