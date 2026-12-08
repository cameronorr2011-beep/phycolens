import { NextResponse } from "next/server";
import { ensureDb, getDb, type RatingRow, type RevisionRow, type SiteRow } from "@/lib/db";
import { communityConfidence, modelConfidence, summariseRatings } from "@/lib/confidence";
import { toSite } from "@/lib/site-view";
import { editorName, fingerprint, rateLimit } from "@/lib/api";

export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ slug: string }> }) {
  await ensureDb();
  const db = await getDb();
  const { slug } = await context.params;

  const rows = await db.all<SiteRow>("SELECT * FROM sites WHERE slug = ?", [slug]);
  const row = rows[0];
  if (!row) return NextResponse.json({ error: "Site not found." }, { status: 404 });
  if (row.status === "hidden") return NextResponse.json({ error: "This site is hidden by a moderator." }, { status: 403 });

  const limit = rateLimit(`rate:${await fingerprint(request, "rate")}`, 20, 60 * 60 * 1000);
  if (!limit.ok) return NextResponse.json({ error: "Too many ratings from this client." }, { status: 429 });

  let body: any;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const plausibility = Number(body.plausibility);
  if (!Number.isInteger(plausibility) || plausibility < 1 || plausibility > 5) {
    return NextResponse.json({ error: "plausibility must be an integer from 1 to 5." }, { status: 400 });
  }
  const strainRaw = body.strainInterest ?? body.strain_interest;
  const strain = strainRaw === undefined || strainRaw === null || strainRaw === "" ? null : Number(strainRaw);
  if (strain !== null && (!Number.isInteger(strain) || strain < 1 || strain > 5)) {
    return NextResponse.json({ error: "strainInterest must be an integer from 1 to 5 when supplied." }, { status: 400 });
  }
  const note = typeof body.note === "string" ? body.note.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 600) : null;
  const rater = editorName(body.rater);
  const raterKey = await fingerprint(request, `rate:${row.id}`);
  const now = new Date().toISOString();

  await db.run(
    `INSERT INTO ratings (id, site_id, rater, rater_key, plausibility, strain_interest, habitat_note, created_at)
     VALUES (?,?,?,?,?,?,?,?)
     ON CONFLICT(site_id, rater_key) DO UPDATE SET
       rater = excluded.rater,
       plausibility = excluded.plausibility,
       strain_interest = excluded.strain_interest,
       habitat_note = excluded.habitat_note,
       created_at = excluded.created_at`,
    [crypto.randomUUID(), row.id, rater, raterKey, plausibility, strain, note, now],
  );

  const ratings = await db.all<RatingRow>("SELECT * FROM ratings WHERE site_id = ?", [row.id]);
  const revs = await db.all<RevisionRow>("SELECT * FROM revisions WHERE site_id = ?", [row.id]);
  const summary = summariseRatings(ratings.map((r) => ({ plausibility: r.plausibility, strain_interest: r.strain_interest, rater_key: r.rater_key })));
  const community = communityConfidence(summary);
  const site = toSite(row, ratings, revs.length);
  const model = modelConfidence(JSON.parse(row.payload), summary);

  return NextResponse.json({
    ratings: summary,
    community: { score: community.score, parts: community.parts },
    confidence: { ...model, community: community.score, overall: Math.round(0.65 * model.model + 0.35 * community.score) },
    site,
  });
}
