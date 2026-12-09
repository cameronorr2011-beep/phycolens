/**
 * BLOOM HISTORY — the arithmetic, kept apart from the network.
 *
 * Every number the panel shows for "how often has this water bloomed" is
 * computed here from dated scene readings. Nothing in this file calls a model
 * or a network. It is pure so a test can check it line by line.
 *
 * A "clear scene" is one dated Sentinel-2 scene that was read and had water
 * pixels with a usable NDCI. A scene with no water, no scene found, or a failed
 * read is not a clear scene and never counts as a zero.
 *
 * "Elevated" means the scene's median NDCI is at or above the app's existing
 * low cut-off (BLOOM_THRESHOLDS.low, 0.05). The caller passes that cut-off in,
 * so this file cannot drift from the panel.
 */

export interface HistoryMonthRead {
  /** YYYY-MM */
  month: string;
  status: "measured" | "no-scene" | "no-water-pixels" | "incomplete";
  /** YYYY-MM-DD of the scene that was read, or null. */
  date: string | null;
  /** Median NDCI over the water pixels, or null. */
  ndci: number | null;
  cloudPct: number | null;
  error: string | null;
}

export interface HistoryStat {
  label: string;
  kind: "month" | "season";
  meanNdci: number;
  scenes: number;
}

export interface HistorySummary {
  status: "measured" | "thin" | "incomplete";
  scenesTried: number;
  clearScenes: number;
  elevatedScenes: number;
  elevatedShare: number | null;
  medianNdci: number | null;
  maxNdci: number | null;
  strongest: HistoryStat | null;
  lastElevated: { date: string; ndci: number } | null;
  probability: { text: string; oneIn: number | null } | null;
}

/** Below this many clear scenes no probability is given. */
export const MIN_CLEAR_SCENES = 8;

/** How many whole calendar months the history asks for. */
export const HISTORY_WINDOW_MONTHS = 24;

/** The last N whole calendar months, newest first, as YYYY-MM. */
export function historyMonths(now: Date, count = HISTORY_WINDOW_MONTHS): string[] {
  const months: string[] = [];
  let year = now.getUTCFullYear();
  let month = now.getUTCMonth(); // 0-based; start at the last full month
  for (let i = 0; i < count; i += 1) {
    month -= 1;
    if (month < 0) {
      month = 11;
      year -= 1;
    }
    months.push(`${year}-${String(month + 1).padStart(2, "0")}`);
  }
  return months;
}

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** Northern-hemisphere seasons. The panel says so. */
export function seasonOf(monthIndex: number): string {
  if (monthIndex === 11 || monthIndex <= 1) return "winter";
  if (monthIndex <= 4) return "spring";
  if (monthIndex <= 7) return "summer";
  return "autumn";
}

export function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const value = sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
  return round3(value);
}

function mean(values: number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);
}

/**
 * The plain-words probability line. It always prints the number of clear
 * scenes it rests on, gives no number under MIN_CLEAR_SCENES, and never
 * reports a zero elevated count as "0%" or "never".
 */
export function probabilityLine(
  elevated: number,
  clear: number,
): { text: string; oneIn: number | null } | null {
  if (clear < MIN_CLEAR_SCENES) return null;
  if (elevated <= 0) {
    return {
      text: `No elevated NDCI in any of the ${clear} clear scenes. That is not proof this water cannot bloom.`,
      oneIn: null,
    };
  }
  const oneIn = Math.max(1, Math.round(clear / elevated));
  const share = ((elevated / clear) * 100).toFixed(0);
  return {
    text: `Elevated in ${elevated} of ${clear} clear scenes (${share}%), so about 1 in ${oneIn} clear looks.`,
    oneIn,
  };
}

/** Group clear scenes by calendar month or by season and take the strongest. */
function strongestPeriod(clear: { date: string; ndci: number }[]): HistoryStat | null {
  if (!clear.length) return null;
  const byMonth = new Map<number, number[]>();
  const bySeason = new Map<string, number[]>();
  for (const scene of clear) {
    const index = Number(scene.date.slice(5, 7)) - 1;
    if (index < 0 || index > 11) continue;
    const monthKey = index;
    byMonth.set(monthKey, [...(byMonth.get(monthKey) ?? []), scene.ndci]);
    const seasonKey = seasonOf(index);
    bySeason.set(seasonKey, [...(bySeason.get(seasonKey) ?? []), scene.ndci]);
  }
  let bestMonth: HistoryStat | null = null;
  for (const [index, values] of byMonth) {
    // One scene in a month is an anecdote, not a season pattern.
    if (values.length < 2) continue;
    const stat: HistoryStat = {
      label: MONTH_NAMES[index],
      kind: "month",
      meanNdci: round3(mean(values)),
      scenes: values.length,
    };
    if (!bestMonth || stat.meanNdci > bestMonth.meanNdci) bestMonth = stat;
  }
  if (bestMonth) return bestMonth;
  let bestSeason: HistoryStat | null = null;
  for (const [label, values] of bySeason) {
    if (values.length < 2) continue;
    const stat: HistoryStat = { label, kind: "season", meanNdci: round3(mean(values)), scenes: values.length };
    if (!bestSeason || stat.meanNdci > bestSeason.meanNdci) bestSeason = stat;
  }
  return bestSeason;
}

/**
 * Turn the month readings into the auditable statistics.
 *
 * `low` is the elevated cut-off the panel prints (0.05 today). It is a
 * parameter so this file and the panel always use the same number.
 */
export function summarizeHistory(months: HistoryMonthRead[], low: number): HistorySummary {
  const clear = months
    .filter((month) => month.status === "measured" && month.ndci != null && month.date != null)
    .map((month) => ({ date: month.date as string, ndci: month.ndci as number, month: month.month }));

  const clearScenes = clear.length;
  const elevated = clear.filter((scene) => scene.ndci >= low);
  const elevatedScenes = elevated.length;
  const elevatedShare = clearScenes ? round3(elevatedScenes / clearScenes) : null;
  const lastElevated = elevated.length
    ? elevated.reduce((latest, scene) => (scene.date > latest.date ? scene : latest))
    : null;

  return {
    status: clearScenes >= MIN_CLEAR_SCENES ? "measured" : clearScenes > 0 ? "thin" : "incomplete",
    scenesTried: months.filter((month) => month.status === "measured" || month.status === "no-water-pixels").length,
    clearScenes,
    elevatedScenes,
    elevatedShare,
    medianNdci: median(clear.map((scene) => scene.ndci)),
    maxNdci: clear.length ? round3(Math.max(...clear.map((scene) => scene.ndci))) : null,
    strongest: strongestPeriod(clear),
    lastElevated: lastElevated
      ? { date: lastElevated.date, ndci: round3(lastElevated.ndci) }
      : null,
    probability: probabilityLine(elevatedScenes, clearScenes),
  };
}
