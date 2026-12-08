/**
 * Observations: what a person saw at a place, at a time.
 *
 * An observation is NOT a property of the water. It is one dated statement by
 * one person, kept forever, never merged into a "current condition". Every
 * reader-facing string built here says who and when, and the UI renders these
 * separately from satellite measurements.
 */

export type Appearance = "clear" | "green" | "brown" | "foamy" | "scummy" | "opaque" | "other";

export const APPEARANCE_LABELS: Record<Appearance, string> = {
  clear: "Clear",
  green: "Green",
  brown: "Brown / tea-coloured",
  foamy: "Foamy",
  scummy: "Scummy / surface film",
  opaque: "Opaque / milky",
  other: "Other",
};

export type ReviewState = "auto-checked" | "queued" | "approved" | "rejected";

export const REVIEW_LABELS: Record<ReviewState, string> = {
  "auto-checked": "Unreviewed — auto-checked",
  queued: "In review queue",
  approved: "Checked by a person",
  rejected: "Rejected",
};

export interface Measurements {
  waterTempC: number | null;
  airTempC: number | null;
  /** Secchi-style clarity in metres, or null when they did not measure it. */
  clarityM: number | null;
  /** Their own chlorophyll reading, in µg/L, if they took one. */
  chlorophyllUgL: number | null;
}

export const EMPTY_MEASUREMENTS: Measurements = {
  waterTempC: null,
  airTempC: null,
  clarityM: null,
  chlorophyllUgL: null,
};

export interface QuotedSource {
  label: string;
  url: string | null;
}

export interface Observation {
  id: string;
  /** lib/water body id when the point fell inside a mapped water polygon. */
  waterId: string | null;
  waterName: string | null;
  placeKey: string;
  lat: number;
  lon: number;
  /** When the person saw it — the only "condition date" that exists. */
  observedAt: string;
  timezone: string | null;
  submittedAt: string;
  note: string;
  appearance: Appearance | null;
  bloomVisible: boolean | null;
  severity: 1 | 2 | 3 | 4 | 5 | null;
  measurements: Measurements;
  quoted: QuotedSource[];
  photoId: string | null;
  photoHash: string | null;
  review: {
    state: ReviewState;
    reasons: string[];
    evidence: CheckEvidence[];
    reviewedAt: string | null;
  };
}

export interface CheckEvidence {
  check: string;
  verdict: "pass" | "flag" | "skip";
  detail: string;
  source?: string;
  date?: string | null;
}

export const OBSERVATION_LIMITS = {
  maxNoteChars: 1200,
  minNoteChars: 12,
  maxPhotos: 1,
  maxPhotoBytes: 4 * 1024 * 1024,
  maxPhotoPixels: 4000,
  maxAgeDays: 30,
  maxFutureMinutes: 10,
  maxQuoted: 3,
} as const;

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};

export function parseObservedAt(raw: unknown): { iso: string; error?: undefined } | { iso?: undefined; error: string } {
  if (typeof raw !== "string" || !raw.trim()) return { error: "observedAt is required (ISO 8601 with an offset)." };
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) return { error: "observedAt is not a date this server can parse." };
  const date = new Date(ms);
  const now = Date.now();
  if (ms > now + OBSERVATION_LIMITS.maxFutureMinutes * 60_000) {
    return { error: "observedAt is in the future — you can only report water you have already seen." };
  }
  if (ms < now - OBSERVATION_LIMITS.maxAgeDays * 86_400_000) {
    return { error: `observedAt is older than ${OBSERVATION_LIMITS.maxAgeDays} days.` };
  }
  // Keep the offset the observer sent (it is their local clock), but normalise
  // the string so identical instants compare equal.
  const hasOffset = /[+-]\d{2}:?\d{2}$|Z$/.test(raw.trim());
  return { iso: hasOffset ? date.toISOString() : date.toISOString() };
}

export function timezoneOf(raw: unknown, at: string): string | null {
  if (typeof raw === "string" && /^[A-Za-z]+\/[A-Za-z_+-]+$/.test(raw.trim())) return raw.trim();
  const m = at.match(/([+-]\d{2}:?\d{2}|Z)$/);
  return m ? `UTC${m[1] === "Z" ? "" : m[1]}` : null;
}

export function parseMeasurements(raw: unknown): { value: Measurements; errors: string[] } {
  const errors: string[] = [];
  const src = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const pick = (key: keyof Measurements, min: number, max: number, label: string): number | null => {
    const n = num(src[key]);
    if (n == null) return null;
    if (n < min || n > max) {
      errors.push(`${label} must be between ${min} and ${max} (got ${n}).`);
      return null;
    }
    return Math.round(n * 100) / 100;
  };
  const value: Measurements = {
    waterTempC: pick("waterTempC", -5, 60, "Water temperature"),
    airTempC: pick("airTempC", -60, 60, "Air temperature"),
    clarityM: pick("clarityM", 0, 60, "Clarity"),
    chlorophyllUgL: pick("chlorophyllUgL", 0, 5000, "Chlorophyll"),
  };
  return { value, errors };
}

export function parseAppearance(raw: unknown): Appearance | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim().toLowerCase();
  return (Object.keys(APPEARANCE_LABELS) as Appearance[]).includes(v as Appearance) ? (v as Appearance) : null;
}

export function parseSeverity(raw: unknown): 1 | 2 | 3 | 4 | 5 | null {
  const n = num(raw);
  if (n == null) return null;
  const r = Math.round(n);
  return r >= 1 && r <= 5 ? (r as 1 | 2 | 3 | 4 | 5) : null;
}

export function parseQuoted(raw: unknown): QuotedSource[] {
  if (!Array.isArray(raw)) return [];
  const out: QuotedSource[] = [];
  for (const item of raw.slice(0, OBSERVATION_LIMITS.maxQuoted)) {
    if (!item || typeof item !== "object") continue;
    const label = typeof (item as any).label === "string" ? (item as any).label.trim().slice(0, 200) : "";
    if (!label) continue;
    let url: string | null = null;
    const rawUrl = typeof (item as any).url === "string" ? (item as any).url.trim().slice(0, 500) : "";
    if (rawUrl) {
      try {
        const u = new URL(rawUrl);
        if (u.protocol === "http:" || u.protocol === "https:") url = u.toString();
      } catch {
        url = null;
      }
    }
    out.push({ label, url });
  }
  return out;
}

export function cleanNote(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .replace(/\r\n/g, "\n")
    .trim()
    .slice(0, OBSERVATION_LIMITS.maxNoteChars);
}

/** Rounded place key: one place = a ~110 m grid cell, so history groups sanely. */
export function placeKeyFor(lat: number, lon: number): string {
  return `${lat.toFixed(3)},${lon.toFixed(3)}`;
}

/** "observed 3 h ago", from real timestamps and nothing else. */
export function relativeTime(iso: string | null, nowMs = Date.now()): string {
  if (!iso) return "time unknown";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "time unknown";
  const diff = Math.round((nowMs - ms) / 1000);
  const future = diff < 0;
  const a = Math.abs(diff);
  const say = (v: number, unit: string) => `${v} ${unit}${v === 1 ? "" : "s"}`;
  let text: string;
  if (a < 45) text = "moments";
  else if (a < 3600) text = say(Math.round(a / 60), "min");
  else if (a < 86_400) text = say(Math.round(a / 3600), "h");
  else if (a < 2_592_000) text = say(Math.round(a / 86_400), "day");
  else text = say(Math.round(a / 2_592_000), "month");
  return future ? `in ${text}` : `${text} ago`;
}

export function observedPhrase(o: Pick<Observation, "observedAt">, nowMs = Date.now()): string {
  return `observed ${relativeTime(o.observedAt, nowMs)}`;
}

/** One line a screen reader (or a CSV) can read: who-when-what, never a state. */
export function summarise(o: Observation): string {
  const bits: string[] = [`${new Date(o.observedAt).toISOString().slice(0, 16).replace("T", " ")} UTC`];
  if (o.appearance) bits.push(APPEARANCE_LABELS[o.appearance].toLowerCase());
  if (o.bloomVisible === true) bits.push("visible bloom");
  if (o.bloomVisible === false) bits.push("no visible bloom");
  if (o.measurements.waterTempC != null) bits.push(`water ${o.measurements.waterTempC} °C`);
  if (o.measurements.chlorophyllUgL != null) bits.push(`chlorophyll ${o.measurements.chlorophyllUgL} µg/L (their reading)`);
  return bits.join(" · ");
}
