/**
 * The daily map briefing: one weather line and today's algal hotspots.
 *
 * One job serves both map toggles. For a fixed set of water bodies it reads the
 * same keyless Open-Meteo weather that /api/live uses, scores a simple bloom
 * risk from the facts, and asks Groq (openai/gpt-oss-20b by default) for one
 * short weather line and one short reason per hotspot. Groq writes words only:
 * it never adds a place, a number or a date that is not in the facts.
 *
 * The answer is cached for 24 hours in the existing D1 store, so Groq is called
 * once a day, not once a page load. Without a Groq key the same facts are shown
 * as plain sentences and the note says so. Nothing here throws at a reader.
 */
import { getDb } from "@/lib/db";
import { GROQ_MODEL, GROQ_SYSTEM, groqKey, groqText } from "@/lib/groq";
import { readWeather } from "@/lib/live/sources";

export interface Hotspot {
  name: string;
  lat: number;
  lon: number;
  /** Short plain-words reason, written by Groq or from the plain facts. */
  why: string;
  /** The date the reason stands for. */
  date: string;
  tempC: number | null;
  precipMm: number | null;
  records: number;
}

export interface Briefing {
  ok: true;
  date: string;
  generatedAt: string;
  /** One plain sentence about today's weather at the listed places. */
  weather: string;
  spots: Hotspot[];
  source: "groq" | "plain";
  model: string | null;
  note: string;
}

interface Place {
  name: string;
  lat: number;
  lon: number;
  /** Target-genus records already held in the occurrence index here. */
  records: number;
}

/** Ten fixed water bodies, the same set the precomputed pages use. */
const PLACES: Place[] = [
  { name: "Lake Mendota, Wisconsin", lat: 43.1055, lon: -89.3953, records: 0 },
  { name: "Lake Erie, western basin", lat: 41.75, lon: -82.95, records: 3 },
  { name: "Lake Taihu, China", lat: 31.2, lon: 120.2, records: 5 },
  { name: "Lake Victoria, East Africa", lat: -0.45, lon: 33.15, records: 0 },
  { name: "Salton Sea, California", lat: 33.33, lon: -115.85, records: 0 },
  { name: "Great Salt Lake, Utah", lat: 41.1, lon: -112.5, records: 1 },
  { name: "Wadden Sea, Netherlands", lat: 53.4, lon: 5.0, records: 105 },
  { name: "Gulf of Finland, Baltic Sea", lat: 59.85, lon: 25.0, records: 443 },
  { name: "Monterey Bay, California", lat: 36.62, lon: -121.9, records: 88 },
  { name: "Lake Baikal, Russia", lat: 53.5, lon: 108.0, records: 1 },
];

const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const CACHE_KEY = "daily-briefing:v2";
const MAX_SPOTS = 5;

type Store = { value: Briefing; at: string } | null;
const memory = globalThis as unknown as { __phycoBriefing?: Map<string, Store> };
const memoryCache: Map<string, Store> = memory.__phycoBriefing ?? new Map();
memory.__phycoBriefing = memoryCache;

let schemaReady: Promise<void> | null = null;

async function ensureCacheTable(): Promise<void> {
  if (!schemaReady) {
    schemaReady = (async () => {
      const db = await getDb();
      await db.run(
        "CREATE TABLE IF NOT EXISTS briefings (k TEXT PRIMARY KEY, v TEXT NOT NULL, created_at TEXT NOT NULL)",
      );
    })().catch(() => {
      // A cache is a speed aid, never a requirement. A plain answer still works.
    });
  }
  return schemaReady;
}

async function readCache(key: string): Promise<Store> {
  const hit = memoryCache.get(key);
  if (hit && Date.now() - Date.parse(hit.at) < CACHE_TTL_MS) return hit;
  try {
    await ensureCacheTable();
    const db = await getDb();
    const rows = await db.all<{ v: string; created_at: string }>(
      "SELECT v, created_at FROM briefings WHERE k = ?",
      [key],
    );
    const row = rows[0];
    if (!row) return null;
    if (Date.now() - Date.parse(row.created_at) >= CACHE_TTL_MS) return null;
    const value = JSON.parse(row.v) as Briefing;
    const entry = { value, at: row.created_at };
    memoryCache.set(key, entry);
    return entry;
  } catch {
    return null;
  }
}

async function writeCache(key: string, value: Briefing): Promise<void> {
  memoryCache.set(key, { value, at: value.generatedAt });
  try {
    await ensureCacheTable();
    const db = await getDb();
    await db.run("INSERT OR REPLACE INTO briefings (k, v, created_at) VALUES (?, ?, ?)", [
      key,
      JSON.stringify(value),
      value.generatedAt,
    ]);
  } catch {
    // The answer is still good for this isolate; the next request tries again.
  }
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function riskOf(tempC: number | null, precipMm: number | null, records: number): number {
  let risk = 0;
  if (tempC != null) {
    if (tempC >= 25) risk += 3;
    else if (tempC >= 20) risk += 2;
    else if (tempC >= 15) risk += 1;
  }
  if (precipMm != null) {
    if (precipMm >= 1) risk += 3;
    else if (precipMm > 0) risk += 2;
  }
  if (records >= 50) risk += 2;
  else if (records >= 5) risk += 1;
  return risk;
}

function plainWhy(place: Place, tempC: number | null, precipMm: number | null): string {
  const parts: string[] = [];
  if (tempC != null) parts.push(`the air is ${tempC.toFixed(1)} °C`);
  if (precipMm != null && precipMm > 0) parts.push(`${precipMm.toFixed(1)} mm of rain is falling`);
  else if (precipMm === 0) parts.push("no rain is falling now");
  parts.push(
    place.records > 0
      ? `the record index holds ${place.records.toLocaleString("en-US")} target-genus records here`
      : "no target-genus record is held here yet",
  );
  const warm = tempC != null && tempC >= 18;
  return `${parts.join(", ")}. ${warm ? "Warm water can feed algae." : "Rain can carry algae into the water here."}`;
}

function plainWeatherLine(spots: Hotspot[], date: string): string {
  if (!spots.length) return `No weather was read for the hotspot list on ${date}.`;
  const wettest = spots.find((spot) => (spot.precipMm ?? 0) > 0);
  if (wettest) {
    return `${wettest.name} has rain today (${(wettest.precipMm ?? 0).toFixed(1)} mm) and ${wettest.tempC?.toFixed(1) ?? "—"} °C. Rain can carry algae into nearby water.`;
  }
  const warmest = [...spots].sort((a, b) => (b.tempC ?? -99) - (a.tempC ?? -99))[0];
  return `Today is mostly dry at the listed water bodies; the warmest is ${warmest.name} at ${warmest.tempC?.toFixed(1) ?? "—"} °C.`;
}

interface GroqBrief {
  weather?: unknown;
  spots?: { name?: unknown; why?: unknown }[];
}

async function writeWithGroq(date: string, spots: Hotspot[]): Promise<{ weather: string; spots: Hotspot[] } | null> {
  if (!groqKey()) return null;
  const facts = spots.map((spot) => ({
    name: spot.name,
    date,
    airTempC: spot.tempC,
    rainMm: spot.precipMm,
    targetGenusRecords: spot.records,
  }));
  const text = await groqText({
    system:
      `${GROQ_SYSTEM} You write for a public map. Use only the facts given. ` +
      "Return one JSON object with two keys: weather (one short sentence) and spots (an array of objects with name and why). " +
      "The why sentence must be under 28 words, plain, and must name only the place and facts given.",
    user:
      `Date: ${date}. Facts for today's water bodies:\n${JSON.stringify(facts)}\n\n` +
      `Write the weather line for a map reader. Then for each place, say why algae may grow there now. ` +
      `Use the name exactly as given. Do not invent a place, a measurement or a date. Return JSON only.`,
    maxTokens: 700,
    temperature: 0.2,
    json: true,
  });
  if (!text) return null;
  let parsed: GroqBrief;
  try {
    parsed = JSON.parse(text) as GroqBrief;
  } catch {
    return null;
  }
  const weather = typeof parsed.weather === "string" ? parsed.weather.trim().slice(0, 240) : "";
  if (!weather || !Array.isArray(parsed.spots)) return null;
  const whyByName = new Map<string, string>();
  for (const entry of parsed.spots) {
    if (typeof entry?.name !== "string" || typeof entry?.why !== "string") continue;
    const why = entry.why.trim().slice(0, 300);
    if (why) whyByName.set(entry.name.trim(), why);
  }
  const withWords = spots.map((spot) => ({
    ...spot,
    why: whyByName.get(spot.name) ?? spot.why,
  }));
  return { weather, spots: withWords };
}

async function build(date: string): Promise<Briefing> {
  const readings = await Promise.all(
    PLACES.map(async (place) => {
      const weather = await readWeather(place.lat, place.lon, "live", null, {
        fetchImpl: fetch,
        timeoutMs: 4500,
      }).catch(() => null);
      const tempC = weather?.airTempC ?? null;
      const precipMm = weather?.precipMm ?? null;
      return {
        place,
        tempC,
        precipMm,
        risk: riskOf(tempC, precipMm, place.records),
      };
    }),
  );

  const ranked = readings
    .filter((row) => row.tempC != null || row.precipMm != null)
    .sort((a, b) => b.risk - a.risk || b.place.records - a.place.records);
  // A place is today's hotspot only when it is warm or wet now. A cold place
  // with many records is a habitat, not a hotspot this day, so it is not shown
  // in orange. If nowhere is warm or wet, the warmest places are shown instead
  // and their reason says it is cold.
  const eligible = ranked
    .filter((row) => (row.tempC != null && row.tempC >= 18) || (row.precipMm != null && row.precipMm > 0))
    .slice(0, MAX_SPOTS);
  const picked = eligible.length ? eligible : ranked.slice(0, 3);

  let spots: Hotspot[] = picked.map((row) => ({
    name: row.place.name,
    lat: row.place.lat,
    lon: row.place.lon,
    why: plainWhy(row.place, row.tempC, row.precipMm),
    date,
    tempC: row.tempC,
    precipMm: row.precipMm,
    records: row.place.records,
  }));

  const generatedAt = new Date().toISOString();
  const key = groqKey() != null;
  let weather = plainWeatherLine(spots, date);
  let source: Briefing["source"] = "plain";
  let note = "Plain Open-Meteo readings, written without AI. Rain on land can still carry algae into water.";

  if (key && spots.length) {
    const written = await writeWithGroq(date, spots);
    if (written) {
      weather = written.weather;
      spots = written.spots;
      source = "groq";
      note = `Written by Groq (${GROQ_MODEL}) from today's live Open-Meteo readings.`;
    } else {
      note = `Groq did not answer, so these are plain live readings. AI words are only text and never a score.`;
    }
  } else if (!key) {
    note = "AI words are off because GROQ_API_KEY is not set. These are plain live readings, never an error.";
  }

  return { ok: true, date, generatedAt, weather, spots, source, model: source === "groq" ? GROQ_MODEL : null, note };
}

/** The cached daily answer. Never rejects. */
export async function getBriefing(): Promise<Briefing> {
  const date = today();
  const cached = await readCache(CACHE_KEY);
  if (cached && cached.value.date === date) return cached.value;
  try {
    const value = await build(date);
    await writeCache(CACHE_KEY, value);
    return value;
  } catch {
    return {
      ok: true,
      date,
      generatedAt: new Date().toISOString(),
      weather: "The daily weather line could not be read. The live weather for any point still works.",
      spots: [],
      source: "plain",
      model: null,
      note: "No daily answer this time. This is a lookup failure, not a finding about the water.",
    };
  }
}
