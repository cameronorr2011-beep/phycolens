#!/usr/bin/env node
/**
 * Checks the satellite history chart rules without a network:
 * sorting, de-duplication, missing months as gaps, short-history wording,
 * the caption's cell size, phone-safe geometry, and the unchanged score.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  HISTORY_CAPTION,
  HISTORY_UNIT,
  MIN_TREND_SCENES,
  buildHistoryChart,
  historyVerdict,
  normalizeHistory,
} from "../lib/bloom-history-chart.ts";
import { WEIGHTS } from "../lib/predict/engine.ts";
import { DENSITY_WEIGHTS } from "../lib/predict/density.ts";
import { temperatureSuitability } from "../lib/predict/temperature.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let pass = 0;
let fail = 0;
function check(name, condition, detail = "") {
  if (condition) {
    pass += 1;
    console.log(`  PASS  ${name}`);
  } else {
    fail += 1;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

const reading = (date, ndci, extra = {}) => ({ date, ndci, ...extra });

console.log("PhycoLens satellite history chart test\n");

// --- sort and de-duplicate --------------------------------------------------
const normalized = normalizeHistory([
  reading("2026-09-01", 0.21),
  reading("2026-07-03", 0.11),
  reading("2026-09-01", 0.24, { sceneId: "S2B_36KTF_20260901" }),
  reading("2026-08-10", null),
  reading("not-a-date", 0.4),
]);
check("dates sort oldest first", normalized.map((row) => row.date).join(",") === "2026-07-03,2026-09-01", normalized.map((row) => row.date).join(","));
check("duplicate dates are removed", normalized.length === 2, String(normalized.length));
check("a duplicate keeps the source scene", normalized[1]?.sceneId === "S2B_36KTF_20260901", String(normalized[1]?.sceneId));
check("a null NDCI is dropped, not made zero", !normalized.some((row) => row.ndci === 0 && row.date === "2026-08-10"));

// --- a missing month is a gap ----------------------------------------------
const gapped = [reading("2026-07-03", 0.11), reading("2026-09-12", 0.23)];
const gapChart = buildHistoryChart(gapped, { width: 390, windowMonths: ["2026-07", "2026-08", "2026-09"] });
check("a missing month makes two line runs", gapChart.segments.length === 2, String(gapChart.segments.length));
check("a missing month is listed", gapChart.missingMonths.includes("2026-08"), gapChart.missingMonths.join(","));
check("only real points are plotted", gapChart.points.length === 2, String(gapChart.points.length));
check("no gap point is plotted as zero", !gapChart.points.some((point) => point.ndci === 0));
check("the zero line is separate from the points", gapChart.points.every((point) => point.y !== gapChart.zeroY));

const adjacent = [reading("2026-07-03", 0.11), reading("2026-08-12", 0.16)];
const adjacentChart = buildHistoryChart(adjacent, { width: 390, windowMonths: ["2026-07", "2026-08"] });
check("adjacent months join one line run", adjacentChart.segments.length === 1, String(adjacentChart.segments.length));
check("adjacent months have no missing window", adjacentChart.missingMonths.length === 0, adjacentChart.missingMonths.join(","));

const emptyChart = buildHistoryChart([], { width: 390, windowMonths: ["2026-07", "2026-08"] });
check("an empty series has no points or line", emptyChart.points.length === 0 && emptyChart.segments.length === 0);
check("an empty series lists the missing windows", emptyChart.missingMonths.length === 2, emptyChart.missingMonths.join(","));

// --- short series does not claim a trend ------------------------------------
const one = historyVerdict([reading("2026-11-01", 0.22)]);
check("one scene is too short", one.kind === "short" && one.sentence.includes("too short"), one.sentence);
check("one scene prints no direction", !/rising|falling|flat|increased|decreased/i.test(one.sentence), one.sentence);

const three = historyVerdict([
  reading("2026-07-03", 0.11),
  reading("2026-08-12", 0.18),
  reading("2026-10-01", 0.25),
]);
check("three scenes are too short", three.kind === "short", three.sentence);
check("the short sentence prints the count and span", three.sentence.includes("3 clear scenes") && three.sentence.includes("90 days"), three.sentence);
check("the short threshold is stated", three.sentence.includes(String(MIN_TREND_SCENES)), three.sentence);

const fourShortSpan = historyVerdict([
  reading("2026-07-03", 0.11),
  reading("2026-07-20", 0.13),
  reading("2026-08-05", 0.15),
  reading("2026-08-25", 0.17),
]);
check("four scenes inside 90 days are still short", fourShortSpan.kind === "short" && fourShortSpan.spanDays < 90, `${fourShortSpan.kind} ${fourShortSpan.spanDays}`);

const enough = historyVerdict([
  reading("2026-01-03", 0.10),
  reading("2026-04-12", 0.16),
  reading("2026-08-01", 0.22),
  reading("2026-11-20", 0.27),
]);
check("four scenes over 90 days can state a change", enough.kind === "enough", enough.sentence);
check("the change prints both values and dates", enough.sentence.includes("0.100 on 2026-01-03") && enough.sentence.includes("0.270 on 2026-11-20"), enough.sentence);
check("the change is labelled descriptive, not a forecast", /descriptive change/.test(enough.sentence) && /not a fitted trend or a forecast/.test(enough.sentence), enough.sentence);

// --- caption and cell size --------------------------------------------------
check("the caption names the 3 km cell", HISTORY_CAPTION.includes("3 km window"), HISTORY_CAPTION);
check("the caption names the 20 m sampling", HISTORY_CAPTION.includes("20 m"), HISTORY_CAPTION);
check("the caption says it is not an exact-point measurement", HISTORY_CAPTION.includes("not a measurement at the exact point"), HISTORY_CAPTION);
check("the caption says a gap is not zero", HISTORY_CAPTION.includes("never zero"), HISTORY_CAPTION);
check("the unit is named", HISTORY_UNIT.includes("NDCI") && HISTORY_UNIT.includes("unitless"), HISTORY_UNIT);

// --- phone layout -----------------------------------------------------------
const phone = buildHistoryChart([reading("2026-07-03", 0.11), reading("2026-09-12", 0.23)], { width: 390 });
check("phone chart stays inside 390 px", phone.width <= 390 && phone.left + phone.plotWidth <= phone.width, `${phone.width}`);
check("phone chart has a positive plot area", phone.plotWidth > 0 && phone.plotHeight > 0);
const chartSource = readFileSync(path.join(root, "components/BloomHistoryChart.tsx"), "utf8");
check("the chart uses a responsive full-width viewBox", /viewBox=/.test(chartSource) && /block w-full/.test(chartSource));
check("the chart has min-w-0 containers", (chartSource.match(/min-w-0/g) ?? []).length >= 3);
check("the chart does not set a fixed pixel width", !/width:\s*\d+px/.test(chartSource));

// --- score is unchanged -----------------------------------------------------
check("headline weights unchanged", WEIGHTS.map((entry) => entry.weight).join(",") === "22,18,18,12,8,22", WEIGHTS.map((entry) => entry.weight).join(","));
check(
  "density weights unchanged",
  DENSITY_WEIGHTS.nutrients === 35 && DENSITY_WEIGHTS.temperature === 25 && DENSITY_WEIGHTS.light === 25 && DENSITY_WEIGHTS.water === 15,
  JSON.stringify(DENSITY_WEIGHTS),
);
check("temperature curve unchanged at 20 °C", Math.abs(temperatureSuitability(20) - 1) < 1e-9, String(temperatureSuitability(20)));
check("temperature curve unchanged at −10 °C", Math.abs(temperatureSuitability(-10) - 0.475) < 1e-9, String(temperatureSuitability(-10)));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
