/**
 * The sampling notebook is the reader's own record, not a measurement by
 * PhycoLens.
 *
 * Records live in this browser's localStorage. Nothing in this module sends a
 * record anywhere, and nothing in it reads or changes a habitat score, a bloom
 * probability or a satellite reading. The CSV it builds carries the reader's
 * values only; the satellite side is a separate display.
 */

export const SAMPLING_STORAGE_KEY = "phycolens:sampling-notebook:v1";
export const SAMPLING_EMPTY_MESSAGE =
  "No samples are saved on this device yet. Add one to compare what you saw with the satellite reading.";
export const SAMPLING_CSV_NOTE =
  "These are your own observations, entered on this device. They are not a satellite reading, a habitat score, a probability or a toxin test.";

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface SamplePoint {
  lat: number;
  lon: number;
}

export interface SampleDraft {
  /** Local date and time from a datetime-local field, YYYY-MM-DDTHH:mm. */
  observedAt: string;
  siteName: string;
  species: string;
  waterTempC: string;
  salinityPpt: string;
  ndci: string;
  chlorophyllMgM3: string;
  note: string;
}

export interface ValidSample {
  observedAt: string;
  siteName: string;
  species: string | null;
  waterTempC: number | null;
  salinityPpt: number | null;
  ndci: number | null;
  chlorophyllMgM3: number | null;
  note: string | null;
}

export interface SampleRecord extends ValidSample, SamplePoint {
  id: string;
  savedAt: string;
}

export type SampleField = keyof SampleDraft;
export type SampleErrors = Partial<Record<SampleField, string>>;

export type ValidationResult =
  | { ok: true; value: ValidSample }
  | { ok: false; errors: SampleErrors };

export type ValidationUpdate =
  | { ok: true; record: SampleRecord }
  | { ok: false; errors: SampleErrors };

interface StoredNotebook {
  version: 1;
  records: SampleRecord[];
}

const MAX_NAME = 120;
const MAX_NOTE = 500;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/;

function blank(value: string): boolean {
  return value.trim().length === 0;
}

function clean(value: string): string {
  return value.trim();
}

function localParts(value: string): { normalized: string; date: Date } | null {
  const match = value.match(DATE_RE);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const date = new Date(year, month - 1, day, hour, minute, 0, 0);
  if (
    Number.isNaN(date.getTime()) ||
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day ||
    date.getHours() !== hour ||
    date.getMinutes() !== minute
  ) {
    return null;
  }
  return { normalized: `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}`, date };
}

/** A datetime-local value for right now, in the reader's local time. */
export function localDateTimeValue(now: Date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

export function emptyDraft(now: Date = new Date()): SampleDraft {
  return {
    observedAt: localDateTimeValue(now),
    siteName: "",
    species: "",
    waterTempC: "",
    salinityPpt: "",
    ndci: "",
    chlorophyllMgM3: "",
    note: "",
  };
}

export function draftFromRecord(record: SampleRecord): SampleDraft {
  const value = (number: number | null) => (number == null ? "" : String(number));
  return {
    observedAt: record.observedAt,
    siteName: record.siteName,
    species: record.species ?? "",
    waterTempC: value(record.waterTempC),
    salinityPpt: value(record.salinityPpt),
    ndci: value(record.ndci),
    chlorophyllMgM3: value(record.chlorophyllMgM3),
    note: record.note ?? "",
  };
}

function optionalNumber(
  raw: string,
  field: SampleField,
  label: string,
  min: number,
  max: number,
  errors: SampleErrors,
): number | null {
  if (blank(raw)) return null;
  const value = Number(clean(raw));
  if (!Number.isFinite(value) || value < min || value > max) {
    errors[field] = `${label} must be a number from ${min} to ${max}. Leave it blank if you did not measure it.`;
    return null;
  }
  return value;
}

/**
 * Check a form before it becomes a record. A future time is rejected because a
 * sample cannot already have been taken. An unreadable or impossible date is
 * rejected with a different sentence.
 */
export function validateSampleDraft(draft: SampleDraft, now: Date = new Date()): ValidationResult {
  const errors: SampleErrors = {};
  const observed = localParts(clean(draft.observedAt));
  if (!observed) {
    errors.observedAt = "Enter a real date and time, for example 2026-12-10 09:30.";
  } else if (observed.date.getTime() > now.getTime()) {
    errors.observedAt = "That date and time is in the future. Use a time that has already happened.";
  }

  const siteName = clean(draft.siteName);
  if (!siteName) errors.siteName = "Add a site name, such as the pond or beach.";
  else if (siteName.length > MAX_NAME) errors.siteName = `Use ${MAX_NAME} characters or fewer for the site name.`;

  const species = clean(draft.species);
  if (species.length > MAX_NAME) errors.species = `Use ${MAX_NAME} characters or fewer for the species.`;

  const note = clean(draft.note);
  if (note.length > MAX_NOTE) errors.note = `Use ${MAX_NOTE} characters or fewer for the note.`;

  const waterTempC = optionalNumber(draft.waterTempC, "waterTempC", "Water temperature", -5, 60, errors);
  const salinityPpt = optionalNumber(draft.salinityPpt, "salinityPpt", "Salinity", 0, 300, errors);
  const ndci = optionalNumber(draft.ndci, "ndci", "NDCI", -1, 1, errors);
  const chlorophyllMgM3 = optionalNumber(
    draft.chlorophyllMgM3,
    "chlorophyllMgM3",
    "Chlorophyll",
    0,
    10_000,
    errors,
  );

  if (Object.keys(errors).length) return { ok: false, errors };

  return {
    ok: true,
    value: {
      observedAt: observed!.normalized,
      siteName,
      species: species || null,
      waterTempC,
      salinityPpt,
      ndci,
      chlorophyllMgM3,
      note: note || null,
    },
  };
}

function validPoint(point: SamplePoint): boolean {
  return (
    Number.isFinite(point.lat) &&
    Number.isFinite(point.lon) &&
    point.lat >= -90 &&
    point.lat <= 90 &&
    point.lon >= -180 &&
    point.lon <= 180
  );
}

export function makeSampleRecord(
  value: ValidSample,
  point: SamplePoint,
  id: string,
  savedAt: string,
): SampleRecord {
  if (!validPoint(point)) throw new Error("The sample point is not a valid latitude and longitude.");
  return { ...value, ...point, id, savedAt };
}

export function updateSampleRecord(
  record: SampleRecord,
  draft: SampleDraft,
  now: Date = new Date(),
): ValidationUpdate {
  const checked = validateSampleDraft(draft, now);
  if (!checked.ok) return checked;
  return {
    ok: true,
    record: {
      ...record,
      ...checked.value,
      // The point stays with the sample. Editing text must not silently move it.
      lat: record.lat,
      lon: record.lon,
      savedAt: now.toISOString(),
    },
  };
}

function validRecord(value: unknown): value is SampleRecord {
  if (typeof value !== "object" || value == null) return false;
  const record = value as Partial<SampleRecord>;
  if (typeof record.id !== "string" || !record.id.trim()) return false;
  if (typeof record.savedAt !== "string" || !record.savedAt) return false;
  if (typeof record.siteName !== "string" || !record.siteName.trim()) return false;
  if (typeof record.observedAt !== "string" || !localParts(record.observedAt)) return false;
  if (!validPoint(record as SamplePoint)) return false;
  const numbers = [record.waterTempC, record.salinityPpt, record.ndci, record.chlorophyllMgM3];
  if (numbers.some((number) => number != null && (typeof number !== "number" || !Number.isFinite(number)))) return false;
  if (record.species != null && typeof record.species !== "string") return false;
  if (record.note != null && typeof record.note !== "string") return false;
  return true;
}

export function sortSamples(records: readonly SampleRecord[]): SampleRecord[] {
  return [...records].sort((a, b) => {
    const byTime = b.observedAt.localeCompare(a.observedAt);
    return byTime || b.savedAt.localeCompare(a.savedAt);
  });
}

export function browserStorage(): StorageLike | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** Corrupt data is an empty notebook, not an error banner. */
export function readNotebook(storage: StorageLike | null): SampleRecord[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(SAMPLING_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    const list = Array.isArray(parsed)
      ? parsed
      : typeof parsed === "object" && parsed != null && Array.isArray((parsed as StoredNotebook).records)
        ? (parsed as StoredNotebook).records
        : [];
    return sortSamples(list.filter(validRecord));
  } catch {
    return [];
  }
}

export function writeNotebook(storage: StorageLike | null, records: readonly SampleRecord[]): boolean {
  if (!storage) return false;
  try {
    const payload: StoredNotebook = { version: 1, records: sortSamples(records) };
    storage.setItem(SAMPLING_STORAGE_KEY, JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

export function upsertNotebookSample(storage: StorageLike | null, record: SampleRecord): SampleRecord[] {
  const records = readNotebook(storage);
  const next = sortSamples([...records.filter((entry) => entry.id !== record.id), record]);
  writeNotebook(storage, next);
  return next;
}

export function removeNotebookSample(storage: StorageLike | null, id: string): SampleRecord[] {
  const next = readNotebook(storage).filter((record) => record.id !== id);
  writeNotebook(storage, next);
  return next;
}

export function clearNotebook(storage: StorageLike | null): boolean {
  if (!storage) return false;
  try {
    storage.removeItem(SAMPLING_STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}

/** Great-circle distance in km. A flat map would lie at ocean scale. */
export function distanceKm(from: SamplePoint, to: SamplePoint): number {
  const earthKm = 6371.0088;
  const rad = (degrees: number) => (degrees * Math.PI) / 180;
  const dLat = rad(to.lat - from.lat);
  const dLon = rad(to.lon - from.lon);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(from.lat)) * Math.cos(rad(to.lat)) * Math.sin(dLon / 2) ** 2;
  return earthKm * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
}

export function formatDistance(km: number): string {
  if (!Number.isFinite(km)) return "unknown distance";
  if (km < 0.001) return "at this point";
  if (km < 1) return `${Math.max(1, Math.round(km * 1000))} m`;
  return `${km.toFixed(km < 10 ? 1 : 0)} km`;
}

export function formatObservedAt(value: string): string {
  return value.replace("T", " ");
}

export function formatPoint(point: SamplePoint): string {
  return `${point.lat.toFixed(4)}, ${point.lon.toFixed(4)}`;
}

export const SAMPLING_CSV_HEADER =
  "record_id,observed_at,site_name,species,measurement,value,unit,note,latitude,longitude";

function csvCell(value: string | number | null): string {
  if (value == null) return "";
  const text = String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * One row per numeric measurement, not one row per sample. The long shape
 * keeps one clear unit column and still carries the point, site, species and
 * note on every row. A note-only sample gets one row with no measurement.
 */
export function buildSamplesCsv(records: readonly SampleRecord[]): string {
  const lines = [
    "# PhycoLens sampling notebook",
    `# ${SAMPLING_CSV_NOTE}`,
    "# Times are local to the device that made the record. Coordinates are the point chosen when each record was saved.",
    "# measurements: water_temperature °C; salinity ppt; ndci unitless; chlorophyll_a mg/m3; latitude and longitude degrees",
    SAMPLING_CSV_HEADER,
  ];
  for (const record of sortSamples(records)) {
    const measurements: [string, number | null, string][] = [
      ["water_temperature", record.waterTempC, "°C"],
      ["salinity", record.salinityPpt, "ppt"],
      ["ndci", record.ndci, "unitless"],
      ["chlorophyll_a", record.chlorophyllMgM3, "mg/m3"],
    ];
    const present = measurements.filter(([, value]) => value != null);
    const rows: [string, number | null, string][] = present.length
      ? present
      : [["", null, ""]];
    for (const [measurement, value, unit] of rows) {
      lines.push(
        [
          record.id,
          record.observedAt,
          record.siteName,
          record.species ?? "",
          measurement,
          value,
          unit,
          record.note ?? "",
          record.lat,
          record.lon,
        ]
          .map(csvCell)
          .join(","),
      );
    }
  }
  return `${lines.join("\n")}\n`;
}
