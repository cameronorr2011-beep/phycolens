import { NextResponse } from "next/server";
import { bandForNdci } from "@/lib/predict/bloomnow";
import { GROQ_MODEL, GROQ_SYSTEM, groqKey, groqText } from "@/lib/groq";

export const dynamic = "force-dynamic";

/**
 * POST /api/bloom/brief
 *
 * One short plain-words summary for a clicked water point. The body carries the
 * full context of that click: scene evidence, bloom probability and severity,
 * water and air temperature, wind, currents, the season, the last five NDCI
 * readings and the ranked species list.
 *
 * Groq writes the words from those facts only. The numbers stay in the panel
 * and are never re-written. Without a key, or when Groq fails, the same facts
 * become a fixed sentence and the note says which case it is.
 *
 * The system prompt says plainly that grey means no data or cloud, not clean
 * water, and that a value the scene did not give must not be claimed. That is
 * the failure this route exists to prevent.
 */
interface Brief {
  text: string;
  source: "groq" | "template";
  note: string;
}

interface Context {
  lat: number | null;
  lon: number | null;
  waterBody: string | null;
  status: string;
  ndci: number | null;
  sceneDate: string | null;
  cloudPct: number | null;
  probabilityPct: number | null;
  severity: string | null;
  confidence: string | null;
  basis: string | null;
  estimateReason: string | null;
  temperatureC: number | null;
  temperatureAt: string | null;
  temperatureSource: string | null;
  windKph: number | null;
  windDirDeg: number | null;
  windAt: string | null;
  currentKph: number | null;
  currentDirDeg: number | null;
  currentAt: string | null;
  waveHeightM: number | null;
  month: number | null;
  season: string | null;
  hemisphere: string | null;
  recentNdci: { date: string; ndci: number }[];
  species: string[];
}

const store = globalThis as unknown as { __phycoBloomBrief?: Map<string, { at: number; brief: Brief }> };
const cache: Map<string, { at: number; brief: Brief }> = store.__phycoBloomBrief ?? new Map();
store.__phycoBloomBrief = cache;
const TTL_MS = 6 * 60 * 60 * 1000;
const MAX_ENTRIES = 300;

const num = (value: unknown, low: number, high: number): number | null => {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? Math.min(high, Math.max(low, parsed)) : null;
};

const str = (value: unknown, max = 200): string | null =>
  typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null;

function parseBody(body: any): Context {
  const recent: { date: string; ndci: number }[] = [];
  if (Array.isArray(body?.recentNdci)) {
    for (const entry of body.recentNdci.slice(0, 5)) {
      const date = str(entry?.date, 10);
      const ndci = num(entry?.ndci, -1, 1);
      if (date && /^\d{4}-\d{2}-\d{2}$/.test(date) && ndci != null) recent.push({ date, ndci });
    }
  }
  const species: string[] = [];
  if (Array.isArray(body?.species)) {
    for (const entry of body.species.slice(0, 10)) {
      const name = str(entry, 80);
      if (name) species.push(name);
    }
  }
  return {
    lat: num(body?.lat, -90, 90),
    lon: num(body?.lon, -180, 180),
    waterBody: str(body?.waterBody, 120),
    status: str(body?.status, 40) ?? "incomplete",
    ndci: num(body?.ndci, -1, 1),
    sceneDate: /^\d{4}-\d{2}-\d{2}$/.test(String(body?.sceneDate ?? "")) ? String(body.sceneDate) : null,
    cloudPct: num(body?.cloudPct, 0, 100),
    probabilityPct: num(body?.probabilityPct, 0, 100),
    severity: str(body?.severity, 12),
    confidence: str(body?.confidence, 12),
    basis: str(body?.basis, 30),
    estimateReason: str(body?.estimateReason, 400),
    temperatureC: num(body?.temperatureC, -90, 60),
    temperatureAt: str(body?.temperatureAt, 40),
    temperatureSource: str(body?.temperatureSource, 120),
    windKph: num(body?.windKph, 0, 500),
    windDirDeg: num(body?.windDirDeg, 0, 360),
    windAt: str(body?.windAt, 40),
    currentKph: num(body?.currentKph, 0, 100),
    currentDirDeg: num(body?.currentDirDeg, 0, 360),
    currentAt: str(body?.currentAt, 40),
    waveHeightM: num(body?.waveHeightM, 0, 30),
    month: num(body?.month, 1, 12),
    season: str(body?.season, 20),
    hemisphere: str(body?.hemisphere, 12),
    recentNdci: recent,
    species,
  };
}

function template(context: Context): string {
  const parts: string[] = [];
  const name = context.waterBody ?? "this water";
  const probability = context.probabilityPct;
  const severity = context.severity ?? "none";
  const confidence = context.confidence ?? "low";
  const band = context.ndci != null ? bandForNdci(context.ndci) : null;

  if (probability != null) {
    parts.push(`${name}: bloom probability estimate ${Math.round(probability)}% (${confidence} confidence, severity ${severity}).`);
  } else {
    parts.push(`${name}: no probability could be built for this click, so none is shown.`);
  }

  if (context.ndci != null && context.sceneDate) {
    parts.push(
      `The newest clear scene (${context.sceneDate}) reads NDCI ${context.ndci.toFixed(3)}${band ? `, in the ${band} band` : ""}.`,
    );
  } else if (context.estimateReason) {
    parts.push(context.estimateReason);
  }

  const conditions: string[] = [];
  if (context.temperatureC != null) conditions.push(`water or air temperature ${context.temperatureC.toFixed(1)} °C`);
  if (context.windKph != null) conditions.push(`wind ${Math.round(context.windKph)} km/h`);
  if (context.currentKph != null) conditions.push(`current ${context.currentKph.toFixed(1)} km/h`);
  if (conditions.length) parts.push(`At the click: ${conditions.join(", ")}.`);

  if (context.species.length) parts.push(`Likely genera here: ${context.species.slice(0, 4).join(", ")}.`);
  parts.push("Grey means no data or cloud cover, not clean water. This is an estimate from an optical proxy, not a toxin test.");
  return parts.join(" ").replace(/\s+/g, " ").trim().slice(0, 900);
}

function facts(context: Context): Record<string, unknown> {
  return {
    point: context.lat != null && context.lon != null ? `${context.lat.toFixed(4)}, ${context.lon.toFixed(4)}` : null,
    waterBody: context.waterBody,
    bloomStatus: context.status,
    ndci: context.ndci,
    sceneDate: context.sceneDate,
    sceneCloudPct: context.cloudPct,
    probabilityPct: context.probabilityPct,
    probabilityIsAnEstimate: true,
    severity: context.severity,
    confidence: context.confidence,
    evidenceBasis: context.basis,
    confidenceReason: context.estimateReason,
    temperatureC: context.temperatureC,
    temperatureAt: context.temperatureAt,
    temperatureSource: context.temperatureSource,
    windKph: context.windKph,
    windDirectionDeg: context.windDirDeg,
    windAt: context.windAt,
    oceanCurrentKph: context.currentKph,
    oceanCurrentDirectionDeg: context.currentDirDeg,
    oceanCurrentAt: context.currentAt,
    waveHeightM: context.waveHeightM,
    month: context.month,
    season: context.season,
    hemisphere: context.hemisphere,
    lastFiveNdciReadings: context.recentNdci,
    likelySpecies: context.species,
  };
}

async function makeBrief(context: Context): Promise<Brief> {
  const fallback = template(context);
  if (!groqKey()) {
    return {
      text: fallback,
      source: "template",
      note: "AI words are off because GROQ_API_KEY is not set. This is the plain fixed sentence, not an error.",
    };
  }

  const text = await groqText({
    system:
      `${GROQ_SYSTEM} You write two short sentences for a public map. ` +
      "Grey means no data or cloud cover, not clean water. Never say the water is clean because a scene is grey. " +
      "Never claim a value that is absent from the facts. The bloom probability is an estimate, so call it an estimate. " +
      "Do not contradict any number in the facts. Do not add a species that is not in likelySpecies. " +
      "Use the confidence word exactly as the facts give it. Do not call a high-confidence estimate uncertain. " +
      "Do not add a place, a measurement or a date. Never say the water is safe.",
    user:
      `Facts:\n${JSON.stringify(facts(context))}\n\n` +
      "Say what the bloom estimate is, what the strongest evidence is, and what the confidence label rests on. " +
      "Copy the confidence level exactly (high, medium or low). Never say 'not high' when the facts say high. " +
      "Mention temperature or wind only when the facts have it. Two sentences at most. Plain words for a non-scientist.",
    maxTokens: 260,
    temperature: 0.2,
  });

  if (!text) {
    return { text: fallback, source: "template", note: "Plain fixed sentence: the AI words did not answer. The reading above is unchanged." };
  }
  const clean = text.replace(/\s+/g, " ").trim().slice(0, 700);
  // The model sometimes editorialises "confidence is not high" over a high
  // label. That is the contradiction this panel must not show, so the fixed
  // sentence takes over instead.
  const claimed = clean.match(/confidence (?:is|stays|remains) (not )?(high|medium|low)/i);
  const expected = context.confidence?.toLowerCase() ?? null;
  const contradicts = Boolean(claimed && expected && (claimed[2].toLowerCase() !== expected || Boolean(claimed[1])));
  if (contradicts) {
    return { text: fallback, source: "template", note: "Plain fixed sentence: the AI words disagreed with the confidence label. The reading above is unchanged." };
  }
  return {
    text: clean,
    source: "groq",
    note: `Written by Groq (${GROQ_MODEL}) from the scene, conditions, history and species list above. Words only; the numbers are computed in code.`,
  };
}

export async function POST(request: Request) {
  let body: unknown = null;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Send a JSON body." }, { status: 400 });
  }
  const context = parseBody(body);
  if (context.lat == null || context.lon == null) {
    return NextResponse.json({ ok: false, error: "The body needs numeric lat and lon." }, { status: 400 });
  }

  const key = JSON.stringify(facts(context));
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) {
    return NextResponse.json({ ok: true, ...hit.brief }, { headers: { "cache-control": "public, max-age=3600" } });
  }

  const brief = await makeBrief(context);
  if (cache.size >= MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
  cache.set(key, { at: Date.now(), brief });
  return NextResponse.json({ ok: true, ...brief }, { headers: { "cache-control": "public, max-age=3600" } });
}

/**
 * GET stays for old links. It builds the same facts from query parameters, with
 * no history and no species list, and is clearly the thinner path.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const context = parseBody({
    status: url.searchParams.get("status"),
    ndci: url.searchParams.get("ndci"),
    sceneDate: url.searchParams.get("date"),
    cloudPct: url.searchParams.get("cloud"),
    lat: 0,
    lon: 0,
  });
  const key = JSON.stringify(facts(context));
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) {
    return NextResponse.json({ ok: true, ...hit.brief }, { headers: { "cache-control": "public, max-age=3600" } });
  }
  const brief = await makeBrief(context);
  cache.set(key, { at: Date.now(), brief });
  return NextResponse.json({ ok: true, ...brief }, { headers: { "cache-control": "public, max-age=3600" } });
}
