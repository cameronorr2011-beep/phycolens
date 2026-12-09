import { NextResponse } from "next/server";
import { GROQ_MODEL, GROQ_SYSTEM, groqEnabled, groqText } from "@/lib/groq";
import { fingerprint, rateLimit } from "@/lib/api";

export const dynamic = "force-dynamic";

/**
 * POST /api/bloom/history/note
 *
 * Words about the BLOOM HISTORY numbers, and nothing else. The body carries the
 * final numbers the panel already computed in lib/bloom-history-stats.ts. Groq
 * writes one short paragraph about them; it is told, and the system rule says,
 * that it must not change or invent a number. No key, a failed call, an empty
 * answer or the hourly limit returns `text: null`, and the panel prints its own
 * fixed sentence instead.
 *
 * This route never reads a scene and never returns a statistic.
 */
const MAX_WORDS = 70;

interface NoteRequest {
  name?: unknown;
  openSea?: unknown;
  clearScenes?: unknown;
  elevatedScenes?: unknown;
  medianNdci?: unknown;
  maxNdci?: unknown;
  strongest?: unknown;
  lastElevated?: unknown;
  probabilityText?: unknown;
  thin?: unknown;
}

function finite(value: unknown, min: number, max: number): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max ? value : null;
}

export async function POST(request: Request) {
  let body: NoteRequest;
  try {
    body = (await request.json()) as NoteRequest;
  } catch {
    return NextResponse.json({ error: "Send a JSON body with the final history numbers." }, { status: 400 });
  }

  const clearScenes = finite(body.clearScenes, 0, 24);
  const elevatedScenes = finite(body.elevatedScenes, 0, 24);
  const medianNdci = finite(body.medianNdci, -1, 1);
  const maxNdci = finite(body.maxNdci, -1, 1);
  if (clearScenes == null || elevatedScenes == null || elevatedScenes > clearScenes) {
    return NextResponse.json({ error: "clearScenes and elevatedScenes must be real counts with elevated ≤ clear." }, { status: 400 });
  }

  const name =
    typeof body.name === "string" && body.name.trim().length
      ? body.name.trim().slice(0, 120)
      : body.openSea === true
        ? "the open sea at this point (OSM has no water-body name here)"
        : "this water body";
  const strongest = typeof body.strongest === "string" ? body.strongest.slice(0, 120) : null;
  const lastElevated = typeof body.lastElevated === "string" ? body.lastElevated.slice(0, 10) : null;
  const probabilityText = typeof body.probabilityText === "string" ? body.probabilityText.slice(0, 240) : null;
  const thin = body.thin === true;

  const facts = [
    `Water body: ${name}.`,
    `Clear Sentinel-2 scenes read: ${clearScenes}.`,
    `Scenes with an elevated NDCI (median at or above 0.05): ${elevatedScenes}.`,
    medianNdci == null ? "Median NDCI: not available." : `Median NDCI of the clear scenes: ${medianNdci.toFixed(3)}.`,
    maxNdci == null ? "Highest NDCI: not available." : `Highest NDCI: ${maxNdci.toFixed(3)}.`,
    strongest ? `Strongest ${thin ? "period" : "month or season"}: ${strongest}.` : "Strongest month or season: not enough clear scenes for one.",
    lastElevated ? `Date of the last elevated scene: ${lastElevated}.` : "Date of the last elevated scene: none in the window.",
    probabilityText ? `The probability line already computed: ${probabilityText}` : "No probability is given, because there are too few clear scenes.",
    thin
      ? "The history is thin. Say that plainly and give counts only. Do not state a probability."
      : "The probability line is final. You may repeat it, but do not change it.",
    "Say once that this is an estimate from past satellite colour, not a forecast, and that green-looking water is not proof of a toxin.",
  ];

  const templateCause = groqEnabled() ? "call-failed" : "no-key";
  if (!groqEnabled()) {
    return NextResponse.json({ text: null, source: "none", model: null, cause: "no-key" });
  }

  const budget = rateLimit(`bloom-history-note:${await fingerprint(request, "bloom-history")}`, 30, 60 * 60 * 1000);
  if (!budget.ok) {
    return NextResponse.json({ text: null, source: "none", model: null, cause: "rate-limited" });
  }

  const text = await groqText({
    system: GROQ_SYSTEM,
    user:
      `${facts.join("\n")}\n\n` +
      `Write one short paragraph of ${MAX_WORDS} words or fewer for a reader of PhycoLens, about ${name}. ` +
      "Use only the facts above. Do not add a number, a date, a species, a place or a source that is not above. " +
      "Do not change, round or recompute any number. Plain text, no lists, no headings, no markdown.",
    maxTokens: 260,
    temperature: 0.2,
  });

  if (!text) {
    return NextResponse.json({ text: null, source: "none", model: GROQ_MODEL, cause: templateCause });
  }
  return NextResponse.json({ text, source: "groq", model: GROQ_MODEL, cause: null });
}
