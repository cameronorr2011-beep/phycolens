/**
 * BLOOM NOW constants and empty states, safe to import in a client component.
 *
 * The read itself lives in lib/predict/bloomnow.ts and runs on the server. This
 * file holds the draft cut points and the text the panel shows when a look-up is
 * skipped, so the panel and the server cannot drift apart.
 */
import type { BloomNowSection } from "./types";

/** DRAFT thresholds. Four fixed bands; a human must review every cut point. */
export const BLOOM_THRESHOLDS = { low: 0.05, moderate: 0.15, high: 0.3 } as const;
/** DRAFT: a JRC occurrence pixel at or above this share counts as water. */
export const JRC_WATER_PCT = 50;
/** DRAFT: |ΔNDCI| at or above this is rising or falling rather than flat. */
export const TREND_DELTA = 0.02;

export const BLOOM_SAFETY =
  "No bloom signal does not mean the water is safe. NDCI is an optical proxy, not a toxin measurement.";
export const BLOOM_DRAFT_NOTE =
  "Draft thresholds — a human must review them against local measurements before anyone acts on them.";

export function bloomBase(
  status: BloomNowSection["status"],
  summary: string,
  notes: string[] = [],
): BloomNowSection {
  return {
    status,
    band: null,
    ndci: null,
    scene: null,
    trend: { direction: "unknown", delta: null, previousNdci: null, previousDate: null, previousAgeDays: null, gapDays: null },
    windowKm: 3,
    waterPixels: 0,
    validPixels: 0,
    observedPixels: 0,
    lastClearScene: null,
    thresholds: { ...BLOOM_THRESHOLDS },
    draft: true,
    summary,
    safety: BLOOM_SAFETY,
    notes: [BLOOM_DRAFT_NOTE, ...notes],
  };
}

export function skippedBloom(reason: string): BloomNowSection {
  return bloomBase("skipped", reason, ["BLOOM NOW runs only for a click whose water check lands on water."]);
}

export function incompleteBloom(summary: string, notes: string[] = []): BloomNowSection {
  return bloomBase("incomplete", summary, notes);
}
