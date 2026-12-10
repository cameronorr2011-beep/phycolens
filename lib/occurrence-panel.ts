/**
 * The facts shown when a cyan occurrence dot is clicked.
 *
 * This module is pure on purpose. It builds the algae facts first and treats
 * the street-imagery lookup as one optional line at the end of the panel. A
 * missing, slow or failed photo can never remove, blank or reorder the species,
 * the record count, the place, the date or the scores.
 */

export interface DotCell {
  n: number;
  t: string;
  c: string | null;
}

/** The street-imagery result, reduced to what the panel needs. */
export type StreetOutcome =
  | { status: "loading" }
  | { status: "ready"; providerLabel: string; distanceM: number }
  | { status: "none" }
  | { status: "error" };

export interface DotPanelInput {
  cell: DotCell;
  lat: number;
  lon: number;
  /** Newest observation date near this point, when the live route gave one. */
  collectedDate: string | null;
  dateLoading: boolean;
  /** Bloom estimate for this point, in percent. Null means it was not read. */
  probabilityPct: number | null;
  probabilityLoading: boolean;
  /** The habitat suitability index, 0–10. Null means it was not read. */
  suitability10: number | null;
  suitabilityLoading: boolean;
  /** The names the model ranks for this point, best first. */
  species: string[];
  street: StreetOutcome;
}

export interface DotPanelLine {
  key: string;
  label: string;
  value: string;
}

export interface DotPanelContent {
  /** Always seven facts, always in this order. */
  lines: DotPanelLine[];
  /** One short line for a failed photo, or null while it loads or when it works. */
  streetText: string | null;
}

export const STREET_NONE_TEXT = "No street-level photo here.";

function recordWord(count: number): string {
  return `${count.toLocaleString("en-US")} ${count === 1 ? "record" : "records"}`;
}

function readingWord(loading: boolean, empty: string): string {
  return loading ? "reading…" : empty;
}

export function buildDotPanel(input: DotPanelInput): DotPanelContent {
  const { cell, lat, lon, collectedDate, dateLoading, probabilityPct, probabilityLoading, suitability10, suitabilityLoading, species, street } =
    input;

  const place = [cell.c, `${lat.toFixed(4)}, ${lon.toFixed(4)}`].filter(Boolean).join(" · ");
  const pct = probabilityPct != null && Number.isFinite(probabilityPct) ? Math.round(probabilityPct) : null;
  const suitability = suitability10 != null && Number.isFinite(suitability10) ? suitability10.toFixed(1) : null;

  const lines: DotPanelLine[] = [
    { key: "records", label: "Records in this box", value: recordWord(cell.n) },
    { key: "genus", label: "Main genus recorded", value: cell.t || "not named" },
    {
      key: "species",
      label: "Likely species here",
      value: species.length ? species.join(", ") : readingWord(probabilityLoading, "not available"),
    },
    {
      key: "collected",
      label: "Collected",
      value: collectedDate ? collectedDate.slice(0, 10) : readingWord(dateLoading, "date not given"),
    },
    { key: "place", label: "Place", value: place || "not named" },
    {
      key: "probability",
      label: "Algae bloom probability",
      value: pct != null ? `${pct}%` : readingWord(probabilityLoading, "not available"),
    },
    {
      key: "suitability",
      label: "Habitat suitability",
      value: suitability != null ? `${suitability} / 10` : readingWord(suitabilityLoading, "not available"),
    },
  ];

  const streetText = street.status === "none" || street.status === "error" ? STREET_NONE_TEXT : null;

  return { lines, streetText };
}
