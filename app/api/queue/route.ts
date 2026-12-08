import { NextResponse } from "next/server";
import { moderatorConfigured, moderatorKeyMatches } from "@/lib/api";
import {
  ensureObservationStore,
  queueObservations,
  reviewCounts,
  setReviewState,
  type StoredObservation,
} from "@/lib/observations/store";
import { relativeTime, summarise, type ReviewState } from "@/lib/observations/model";

export const dynamic = "force-dynamic";

function keyProblem() {
  if (!moderatorConfigured()) {
    return NextResponse.json(
      {
        error:
          "No moderator key is configured. Set PHYCOLENS_MODERATOR_KEY (any value you generate yourself, e.g. `openssl rand -hex 32`) and reload — the queue holds notes people wrote, so it is not public.",
        needsKey: "PHYCOLENS_MODERATOR_KEY",
      },
      { status: 503 },
    );
  }
  return null;
}

function csvCell(value: unknown): string {
  const s = value == null ? "" : String(value);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function toCsv(rows: StoredObservation[]): string {
  const header = [
    "id",
    "review_state",
    "submitted_at",
    "observed_at",
    "lat",
    "lon",
    "water_name",
    "appearance",
    "bloom_visible",
    "water_temp_c",
    "air_temp_c",
    "clarity_m",
    "chlorophyll_ug_l",
    "note",
    "photo_url",
    "reasons",
    "evidence",
    "reviewed_by",
  ];
  const lines = [header.join(",")];
  for (const o of rows) {
    lines.push(
      [
        o.id,
        o.review.state,
        o.submittedAt,
        o.observedAt,
        o.lat,
        o.lon,
        o.waterName ?? "",
        o.appearance ?? "",
        o.bloomVisible == null ? "" : o.bloomVisible ? "yes" : "no",
        o.measurements.waterTempC ?? "",
        o.measurements.airTempC ?? "",
        o.measurements.clarityM ?? "",
        o.measurements.chlorophyllUgL ?? "",
        o.note,
        o.photoId ? `/api/observations/photo/${o.photoId}` : "",
        o.review.reasons.join(" | "),
        o.review.evidence.map((e) => `${e.check}=${e.verdict}: ${e.detail}`).join(" | "),
        o.reviewedBy ?? "",
      ]
        .map(csvCell)
        .join(","),
    );
  }
  return lines.join("\n") + "\n";
}

/**
 * GET /api/queue?format=json|csv[&limit=]
 *
 * The items a person needs to look at, with the reason each one is there and the
 * evidence behind that reason. Requires the moderator key — the queue holds what
 * people wrote and photographed, which is not public.
 */
export async function GET(request: Request) {
  const problem = keyProblem();
  if (problem) return problem;
  if (!moderatorKeyMatches(request)) return NextResponse.json({ error: "Moderator key required." }, { status: 401 });

  await ensureObservationStore();
  const url = new URL(request.url);
  const limit = Math.min(500, Math.max(1, Number(url.searchParams.get("limit") ?? 100) || 100));
  const rows = await queueObservations(limit);
  const counts = await reviewCounts();

  if (url.searchParams.get("format") === "csv") {
    return new Response(toCsv(rows), {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="phycolens-review-queue-${new Date().toISOString().slice(0, 10)}.csv"`,
        "cache-control": "no-store",
      },
    });
  }

  const now = Date.now();
  return NextResponse.json(
    {
      counts,
      queue: rows.map((o) => ({
        id: o.id,
        submittedAt: o.submittedAt,
        submittedAgo: relativeTime(o.submittedAt, now),
        observedAt: o.observedAt,
        observedAgo: relativeTime(o.observedAt, now),
        lat: o.lat,
        lon: o.lon,
        waterId: o.waterId,
        waterName: o.waterName,
        note: o.note,
        summary: summarise(o),
        appearance: o.appearance,
        bloomVisible: o.bloomVisible,
        severity: o.severity,
        measurements: o.measurements,
        quoted: o.quoted,
        photoUrl: o.photoId ? `/api/observations/photo/${o.photoId}` : null,
        reasons: o.review.reasons,
        evidence: o.review.evidence,
      })),
      meta: {
        count: rows.length,
        note: "Deterministic checks only: photo hash, water polygon, weather match, time sanity, appearance vs chlorophyll, near-duplicate.",
      },
    },
    { headers: { "cache-control": "no-store" } },
  );
}

/** POST /api/queue { id, action: "approve"|"reject", note? } — requires the key. */
export async function POST(request: Request) {
  const problem = keyProblem();
  if (problem) return problem;
  if (!moderatorKeyMatches(request)) return NextResponse.json({ error: "Moderator key required." }, { status: 401 });

  await ensureObservationStore();
  let body: any;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  const id = typeof body?.id === "string" ? body.id : "";
  const action = body?.action;
  if (!id) return NextResponse.json({ error: "id is required." }, { status: 400 });
  if (action !== "approve" && action !== "reject") return NextResponse.json({ error: "action must be approve or reject." }, { status: 400 });

  const state: ReviewState = action === "approve" ? "approved" : "rejected";
  const ok = await setReviewState(id, state, "moderator", typeof body?.note === "string" ? body.note : "");
  if (!ok) return NextResponse.json({ error: "No observation with that id." }, { status: 404 });

  return NextResponse.json({ ok: true, id, reviewState: state }, { headers: { "cache-control": "no-store" } });
}
