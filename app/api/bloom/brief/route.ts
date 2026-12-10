import { NextResponse } from "next/server";
import { bandForNdci } from "@/lib/predict/bloomnow";
import { GROQ_MODEL, GROQ_SYSTEM, groqKey, groqText } from "@/lib/groq";

export const dynamic = "force-dynamic";

/**
 * GET /api/bloom/brief?status=&ndci=&date=&cloud=
 *
 * Two plain sentences about the bloom reading that /api/live already measured.
 * Groq writes them from those facts only; the numbers stay in the panel and are
 * never re-written. Without a key, or when Groq fails, the same facts are said
 * as a fixed sentence and the note says which case it is.
 *
 * A small in-memory cache holds the words for six hours per fact set, so a
 * repeated click on the same water body costs no Groq call.
 */
type Source = "groq" | "template";

interface Brief {
  text: string;
  source: Source;
  note: string;
}

const cache = globalThis as unknown as { __phycoBloomBrief?: Map<string, { at: number; brief: Brief }> };
const store: Map<string, { at: number; brief: Brief }> = cache.__phycoBloomBrief ?? new Map();
cache.__phycoBloomBrief = store;
const TTL_MS = 6 * 60 * 60 * 1000;

function template(status: string, ndci: number | null, date: string | null, cloudy: boolean): string {
  const band = ndci != null ? bandForNdci(ndci) : null;
  if (ndci != null && date && (status === "high" || status === "moderate" || status === "low" || status === "none" || status === band)) {
    if (status === "high") {
      return `The newest clear scene on ${date} has a strong bloom signal (NDCI ${ndci.toFixed(3)}). Algae are likely present in the water that was read.`;
    }
    if (status === "moderate") {
      return `The newest clear scene on ${date} has an elevated signal (NDCI ${ndci.toFixed(3)}). Some algae may be present in the water that was read.`;
    }
    return `The newest clear scene on ${date} reads NDCI ${ndci.toFixed(3)}, which is in the low band. No bloom signal in that scene. Low does not mean the water is safe.`;
  }
  if (status === "not-water") {
    return "No water is recorded at this exact point, so there is no bloom reading here. Weather at the point still counts: rain on land can carry algae into water.";
  }
  if (status === "timeout") {
    return "The bloom scene was not read in time. No value is shown rather than a guess.";
  }
  if (status === "incomplete" || status === "failed" || status === "error") {
    return "The bloom scene could not be read here, so there is no bloom value. That is a failed lookup, not a finding about the water.";
  }
  if (cloudy) {
    return "No clear Sentinel-2 scene with water pixels was found here. The grey state means no data or cloud, not clean water.";
  }
  return "No clear Sentinel-2 scene with water pixels was found here, so there is no bloom reading. That is a gap in the record, not proof of clean water.";
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const status = (url.searchParams.get("status") ?? "").trim().slice(0, 40) || "unread";
  const rawNdci = Number(url.searchParams.get("ndci"));
  const ndci = Number.isFinite(rawNdci) ? Math.max(-1, Math.min(1, rawNdci)) : null;
  const rawDate = url.searchParams.get("date") ?? "";
  const date = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : null;
  const cloud = Number(url.searchParams.get("cloud"));
  const cloudy = Number.isFinite(cloud) && cloud > 50;
  const key = `${status}|${ndci ?? "none"}|${date ?? "none"}|${cloudy ? "cloud" : "clear"}`;

  const hit = store.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) {
    return NextResponse.json({ ok: true, ...hit.brief }, { headers: { "cache-control": "public, max-age=3600" } });
  }

  const fallback = template(status, ndci, date, cloudy);
  let brief: Brief = {
    text: fallback,
    source: "template",
    note: groqKey()
      ? "Plain fixed sentence: the AI words did not answer. The reading above is unchanged."
      : "AI words are off because GROQ_API_KEY is not set. This is the plain fixed sentence, not an error.",
  };

  if (groqKey()) {
    const facts = {
      status,
      ndci,
      sceneDate: date,
      cloudPct: Number.isFinite(cloud) ? cloud : null,
    };
    const text = await groqText({
      system:
        `${GROQ_SYSTEM} You write two short sentences for a public map. Use only the facts given. ` +
        "Never say the water is safe. Never add a place, a species, a measurement or a date.",
      user:
        `Facts:\n${JSON.stringify(facts)}\n\n` +
        "Say what the newest clear scene shows for algae, or say plainly that there is no reading and why. " +
        "Two sentences at most. Plain words for a non-scientist.",
      maxTokens: 220,
      temperature: 0.25,
    });
    if (text) {
      brief = {
        text: text.replace(/\s+/g, " ").trim().slice(0, 700),
        source: "groq",
        note: `Written by Groq (${GROQ_MODEL}) from the reading above. Words only; the value and date come from the scene.`,
      };
    }
  }

  store.set(key, { at: Date.now(), brief });
  return NextResponse.json({ ok: true, ...brief }, { headers: { "cache-control": "public, max-age=3600" } });
}
