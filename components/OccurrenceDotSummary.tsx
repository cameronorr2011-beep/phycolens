"use client";

import type { DotPanelLine } from "@/lib/occurrence-panel";
import { Section } from "./ui";

/**
 * What was recorded in the clicked 0.5° box, at the top of the panel.
 *
 * These lines are built before any street-imagery answer arrives and do not
 * depend on it. The photo is an optional line at the bottom of the panel.
 */
export default function OccurrenceDotSummary({ lines }: { lines: DotPanelLine[] }) {
  return (
    <Section title="Algae recorded here" hint="GBIF + OBIS · 0.5° box">
      <dl className="rounded-md border border-line/70 bg-deep/40 px-2.5 py-2 text-[10px] leading-snug">
        {lines.map((line) => (
          <div key={line.key} className="flex min-w-0 items-baseline gap-2 border-t border-line/30 py-0.5 first:border-t-0 first:pt-0">
            <dt className="min-w-0 shrink text-mist/60">{line.label}</dt>
            <dd
              className={`tabular ml-auto min-w-0 break-words text-right font-medium ${
                line.key === "probability" || line.key === "suitability" ? "text-aqua" : "text-foam"
              }`}
            >
              {line.value}
            </dd>
          </div>
        ))}
      </dl>
      <p className="mt-1 text-[9px] leading-snug text-mist/40">
        One dot is a 0.5° box with at least one target-genus record, not one record. The bloom probability is an estimate.
        Habitat suitability is an index, not a probability.
      </p>
    </Section>
  );
}
