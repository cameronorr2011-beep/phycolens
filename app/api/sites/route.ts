import { NextResponse } from "next/server";
import { ensureDb, getDb, type RatingRow, type SiteRow } from "@/lib/db";
import { toSite } from "@/lib/site-view";
import { EVIDENCE_META } from "@/lib/evidence";
import { SEED_GENERATED_AT } from "@/lib/seed-data";
import { editorName, fingerprint, moderatorKeyMatches, rateLimit, sanitiseSiteInput, slugifyName } from "@/lib/api";
import { buildEditReviewInput, moderatorReview, reviewDeclineMessage, reviewEdit } from "@/lib/edits/review";
import { findAcceptedDuplicate, saveEditReview } from "@/lib/edits/store";
import type { SiteListItem, SitePayload } from "@/lib/types";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  await ensureDb();
  const db = await getDb();
  const url = new URL(request.url);
  const kind = url.searchParams.get("kind");
  const includeHidden = url.searchParams.get("includeHidden") === "1";

  const rows = await db.all<SiteRow>(
    includeHidden ? "SELECT * FROM sites" : "SELECT * FROM sites WHERE status = 'published'",
  );
  const ratings = await db.all<RatingRow>("SELECT * FROM ratings");
  const revCounts = await db.all<{ site_id: string; c: number }>("SELECT site_id, COUNT(*) AS c FROM revisions GROUP BY site_id");
  const revMap = new Map(revCounts.map((r) => [r.site_id, Number(r.c)]));
  const ratingMap = new Map<string, RatingRow[]>();
  for (const r of ratings) {
    const arr = ratingMap.get(r.site_id) ?? [];
    arr.push(r);
    ratingMap.set(r.site_id, arr);
  }

  const sites = rows
    .filter((row) => (kind ? row.kind === kind : true))
    .map((row) => toSite(row, ratingMap.get(row.id) ?? [], revMap.get(row.id) ?? 1));

  const list: SiteListItem[] = sites.map((s) => {
    const genera = s.genera ?? {};
    const primary = Object.entries(genera).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    return {
      slug: s.slug,
      name: s.name,
      kind: s.kind,
      lat: s.lat,
      lon: s.lon,
      records: s.records ?? 0,
      waterType: String(s.waterType ?? "unknown"),
      habitat: s.habitat ?? null,
      primaryGenus: primary,
      confidence: { model: s.confidence.model, community: s.confidence.community, overall: s.confidence.overall },
      unreviewed: Boolean(s.unreviewed),
    };
  });

  return NextResponse.json({
    sites: list,
    meta: {
      total: list.length,
      dataSites: list.filter((s) => s.kind === "data").length,
      editorialSites: list.filter((s) => s.kind === "editorial").length,
      communitySites: list.filter((s) => s.kind === "community").length,
      records: list.reduce((sum, s) => sum + s.records, 0),
      evidenceClusters: EVIDENCE_META.count,
      evidenceRecords: EVIDENCE_META.totalRecords,
      evidenceGeneratedAt: EVIDENCE_META.generatedAt,
      seededAt: SEED_GENERATED_AT,
    },
  });
}

export async function POST(request: Request) {
  await ensureDb();
  const db = await getDb();

  const limit = rateLimit(`create:${await fingerprint(request, "site-create")}`, 8, 60 * 60 * 1000);
  if (!limit.ok) {
    return NextResponse.json({ error: "Too many new sites from this client. Try again later." }, { status: 429, headers: { "retry-after": String(limit.retryAfter) } });
  }

  let body: any;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = sanitiseSiteInput(body, { requireName: true });
  if (!parsed.ok || !parsed.value) return NextResponse.json({ error: parsed.error }, { status: 400 });

  const value = parsed.value as SitePayload & { name: string; lat: number; lon: number };
  const editor = editorName(body.editor);
  const summary = typeof body.summary === "string" ? body.summary.slice(0, 300) : "New community site";
  const now = new Date().toISOString();
  const id = crypto.randomUUID();
  const slug = `${slugifyName(value.name)}-${Math.random().toString(36).slice(2, 7)}`;

  const payload: SitePayload = {
    name: value.name,
    kind: "community",
    lat: value.lat,
    lon: value.lon,
    habitat: value.habitat ?? null,
    description: value.description ?? null,
    speciesObserved: value.speciesObserved ?? null,
    waterType: value.waterType ?? "unknown",
    genera: value.genera ?? {},
    sources: value.sources ?? [],
    links: value.links ?? [],
    photos: value.photos ?? [],
    salinityMinPsu: value.salinityMinPsu ?? null,
    salinityMaxPsu: value.salinityMaxPsu ?? null,
    salinityTypicalPsu: value.salinityTypicalPsu ?? null,
    observedSalinityPsu: value.observedSalinityPsu ?? null,
    observedTempC: value.observedTempC ?? null,
    tempMinC: value.tempMinC ?? null,
    tempMaxC: value.tempMaxC ?? null,
    phMin: value.phMin ?? null,
    phMax: value.phMax ?? null,
    records: 0,
    datasetCount: 0,
    recordSources: {},
    editor,
    // A new community site is never human-reviewed at birth. The machine review
    // below decides whether it is visible now or held for a person.
    unreviewed: true,
  };

  // Groq reviews the text before the site becomes visible. A moderator key
  // bypasses the machine: a person always overrides it.
  const reviewInput = await buildEditReviewInput({ ...payload, summary });
  const trusted = moderatorKeyMatches(request);
  const duplicate = trusted ? null : await findAcceptedDuplicate(db, reviewInput.textKey);
  const review = trusted
    ? moderatorReview("New site submitted with the moderator key; the machine review was skipped.")
    : await reviewEdit(reviewInput, duplicate ? { id: duplicate.id, summary: duplicate.summary } : null);
  const reviewId = crypto.randomUUID();

  if (review.verdict === "decline") {
    await saveEditReview(db, {
      id: reviewId,
      siteSlug: slug,
      revision: null,
      baseRevision: null,
      editor,
      summary,
      review,
      proposed: payload,
      textKey: reviewInput.textKey,
      createdAt: now,
    });
    return NextResponse.json({ error: reviewDeclineMessage(review), review, declined: true }, { status: 422 });
  }

  const held = review.verdict === "hold";
  payload.reviewPending = held;
  payload.reviewPendingRevision = held ? 1 : null;
  payload.reviewPendingAt = held ? now : null;

  await db.batch([
    {
      sql: `INSERT INTO sites (id, slug, payload, name, kind, lat, lon, records, status, current_revision, created_at, updated_at, created_by, seed_key)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)`,
      params: [id, slug, JSON.stringify(payload), payload.name, "community", payload.lat, payload.lon, 0, "published", 1, now, now, editor],
    },
    {
      sql: `INSERT INTO revisions (id, site_id, rev, editor, summary, snapshot_json, status, created_at) VALUES (?,?,?,?,?,?,?,?)`,
      params: [`${id}-r1`, id, 1, editor, summary, JSON.stringify(payload), "current", now],
    },
  ]);

  await saveEditReview(db, {
    id: reviewId,
    siteSlug: slug,
    revision: 1,
    baseRevision: null,
    editor,
    summary,
    review,
    proposed: payload,
    textKey: reviewInput.textKey,
    createdAt: now,
  });

  return NextResponse.json({ site: { ...payload, slug }, review }, { status: 201 });
}
