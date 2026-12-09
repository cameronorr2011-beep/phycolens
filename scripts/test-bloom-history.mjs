#!/usr/bin/env node
/**
 * Checks the BLOOM HISTORY arithmetic. No network, no model.
 *
 * The point of these checks is honesty: a probability must rest on the clear
 * scene count, must never appear under 8 clear scenes, and must never round a
 * zero into "never".
 */
import { summarizeHistory, probabilityLine, historyMonths, MIN_CLEAR_SCENES } from "../lib/bloom-history-stats.ts";

let failures = 0;
const check = (name, condition, detail = "") => {
  if (condition) {
    console.log(`ok   ${name}`);
    return;
  }
  failures += 1;
  console.error(`FAIL ${name}${detail ? ` — ${detail}` : ""}`);
};

const month = (monthKey, date, ndci, status = "measured") => ({ month: monthKey, status, date, ndci, cloudPct: 5, error: null });

// 7 elevated in 31 clear scenes → about 1 in 4, and the line prints 31.
const many = Array.from({ length: 31 }, (_, index) =>
  month(`2024-${String((index % 12) + 1).padStart(2, "0")}`, `2024-${String((index % 12) + 1).padStart(2, "0")}-1${index % 9}`, index < 7 ? 0.12 : 0.01),
);
const measured = summarizeHistory(many, 0.05);
check("31 clear scenes counted", measured.clearScenes === 31, `${measured.clearScenes}`);
check("7 elevated scenes counted", measured.elevatedScenes === 7, `${measured.elevatedScenes}`);
check("probability says 1 in 4", measured.probability?.oneIn === 4, `${measured.probability?.oneIn}`);
check("probability prints the clear count", measured.probability?.text.includes("of 31 clear scenes") === true, measured.probability?.text);
check("status measured at 31 clear scenes", measured.status === "measured");

// Thin history: counts only, no probability and no invented share.
const thinReads = [
  month("2025-01", "2025-01-10", 0.09),
  month("2025-02", "2025-02-11", 0.02),
  month("2025-03", "2025-03-12", 0.07),
];
const thin = summarizeHistory(thinReads, 0.05);
check(`thin below ${MIN_CLEAR_SCENES} clear scenes`, thin.status === "thin" && thin.clearScenes === 3);
check("thin gives no probability", thin.probability === null);
check("thin line is refused under 8", probabilityLine(5, 7) === null);

// Zero elevated is not "never" and carries no number.
const none = summarizeHistory(
  Array.from({ length: 12 }, (_, index) => month(`2024-${String(index + 1).padStart(2, "0")}`, `2024-${String(index + 1).padStart(2, "0")}-05`, 0.01)),
  0.05,
);
check("zero elevated keeps no one-in number", none.probability?.oneIn === null);
check("zero elevated says it is not proof", none.probability?.text.includes("not proof") === true, none.probability?.text);

// Only clear scenes count: no-scene, no-water and failed reads are not zeros.
const mixed = summarizeHistory(
  [
    ...Array.from({ length: 9 }, (_, index) => month(`2024-${String(index + 1).padStart(2, "0")}`, `2024-${String(index + 1).padStart(2, "0")}-08`, 0.06)),
    month("2024-10", null, null, "no-scene"),
    month("2024-11", null, null, "no-water-pixels"),
    month("2024-12", null, null, "incomplete"),
  ],
  0.05,
);
check("failed months are not clear scenes", mixed.clearScenes === 9, `${mixed.clearScenes}`);
check("failed months are not elevations", mixed.elevatedScenes === 9, `${mixed.elevatedScenes}`);

// The strongest period needs at least two scenes, and the last elevated date is real.
check("strongest month skips a single scene", measured.strongest === null || measured.strongest.scenes >= 2);
check("last elevated date is the latest one", measured.lastElevated?.date === "2024-07-16", measured.lastElevated?.date);

// The window is the last 24 whole months, newest first, no current month.
const months = historyMonths(new Date(Date.UTC(2026, 11, 9)));
check("24 whole months", months.length === 24, `${months.length}`);
check("newest window is last month", months[0] === "2026-11", months[0]);
check("oldest window is 24 months back", months[23] === "2024-12", months[23]);

console.log(failures === 0 ? "\nbloom history: all checks passed" : `\nbloom history: ${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
