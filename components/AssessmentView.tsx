"use client";

import type { Assessment, EvidenceKind, ProvenanceRow, ScorePart, SuitabilityIndex } from "@/lib/types";
import { Callout } from "./ui";

const EVIDENCE_TONE: Record<EvidenceKind, string> = {
  measured: "text-aqua border-aqua/40 bg-aqua/10",
  modelled: "text-sky border-sky/40 bg-sky/10",
  inferred: "text-violet border-violet/40 bg-violet/10",
  proxy: "text-amber border-amber/40 bg-amber/10",
  missing: "text-rose border-rose/40 bg-rose/10",
};

const STATE_WORD: Record<EvidenceKind, string> = {
  measured: "measured",
  modelled: "modelled",
  inferred: "inferred",
  proxy: "proxy",
  missing: "missing",
};

function PartRow({ part }: { part: ScorePart }) {
  const pct = Math.round(part.sub * 100);
  return (
    <div className="border-t border-line/50 py-2 first:border-t-0 first:pt-0">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[11px] font-medium text-foam">{part.label}</span>
        <span className="tabular shrink-0 text-[10px] text-mist/70">
          {part.weight} pts · {pct}%
        </span>
      </div>
      <div className="mt-1 flex items-center gap-2">
        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-line/60">
          <div className="h-full rounded-full bg-aqua/80" style={{ width: `${Math.max(2, pct)}%` }} />
        </div>
        <span className="tabular w-9 text-right text-[10px] text-aqua">+{part.contribution}</span>
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-1.5">
        <span className={`rounded border px-1 py-[1px] text-[9px] uppercase tracking-wide ${EVIDENCE_TONE[part.evidence]}`}>{part.evidence}</span>
        <span className="tabular text-[10px] text-mist/80">{part.raw}</span>
      </div>
      <p className="mt-0.5 text-[10px] leading-snug text-mist/55">{part.note}</p>
    </div>
  );
}

function SeverityBadge({ severity }: { severity: "low" | "moderate" | "high" }) {
  const tone = severity === "high" ? "border-rose/40 bg-rose/10 text-rose" : severity === "moderate" ? "border-amber/40 bg-amber/10 text-amber" : "border-line bg-line/20 text-mist";
  return <span className={`rounded border px-1.5 py-0.5 text-[9px] uppercase tracking-wider ${tone}`}>{severity}</span>;
}

/** One of the three numbers. They sit beside each other and are never multiplied. */
function IndexCard({ index, tone }: { index: SuitabilityIndex; tone: string }) {
  const digits = index.scale === 100 ? 0 : 1;
  return (
    <div className="rounded-lg border border-line/70 bg-deep/50 p-2.5">
      <div className="text-[9px] uppercase tracking-[0.12em] text-mist/60">{index.label}</div>
      <div className="mt-0.5 flex items-baseline gap-1">
        <span className={`tabular text-xl font-semibold leading-none ${tone}`}>
          {index.index == null ? "—" : index.index.toFixed(digits)}
        </span>
        <span className="text-[9px] uppercase tracking-wider text-mist/50">
          {index.index == null ? "unavailable" : index.scale === 100 ? "of 100" : "of 10 index"}
        </span>
      </div>
      <div className="mt-1.5 space-y-0.5">
        {index.parts.slice(0, 3).map((part) => (
          <div key={`${index.key}-${part.label}`} className="flex items-start justify-between gap-2 text-[9px] leading-snug">
            <span className="min-w-0 text-mist/60">{part.label}</span>
            <span className="tabular min-w-0 max-w-[60%] break-words text-right text-mist/80">{part.value}</span>
          </div>
        ))}
      </div>
      <p className="mt-1.5 text-[9px] leading-snug text-mist/45">{index.note}</p>
    </div>
  );
}

function ProvenanceTable({ rows }: { rows: ProvenanceRow[] }) {
  const time = (value: string | null) => (value ? value.slice(0, 16).replace("T", " ") : "—");
  return (
    <div className="overflow-x-auto rounded-lg border border-line/70">
      <table className="w-full min-w-[560px] border-collapse text-left text-[9px]">
        <thead>
          <tr className="bg-deep/80 text-[8px] uppercase tracking-wider text-mist/60">
            <th className="px-2 py-1.5 font-medium">Variable</th>
            <th className="px-2 py-1.5 font-medium">Value</th>
            <th className="px-2 py-1.5 font-medium">Unit</th>
            <th className="px-2 py-1.5 font-medium">Source</th>
            <th className="px-2 py-1.5 font-medium">State</th>
            <th className="px-2 py-1.5 font-medium">Timestamp</th>
            <th className="px-2 py-1.5 text-right font-medium">Weight</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.variable} className="border-t border-line/40 align-top">
              <td className="px-2 py-1.5 text-foam">{row.variable}</td>
              <td className="tabular px-2 py-1.5 text-mist/85">{row.value}</td>
              <td className="px-2 py-1.5 text-mist/60">{row.unit}</td>
              <td className="px-2 py-1.5 text-mist/70">
                {row.source}
                <span className="block text-[8px] text-mist/40">{row.note}</span>
              </td>
              <td className="px-2 py-1.5">
                <span className={`rounded border px-1 py-[1px] text-[8px] uppercase tracking-wide ${EVIDENCE_TONE[row.state]}`}>
                  {STATE_WORD[row.state]}
                </span>
              </td>
              <td className="tabular px-2 py-1.5 text-mist/55">{time(row.timestamp)}</td>
              <td className="tabular px-2 py-1.5 text-right text-mist/70">{row.weight === 0 ? "not scored" : row.weight}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function AssessmentView({ assessment, showRisks = true }: { assessment: Assessment; showRisks?: boolean }) {
  const score = assessment.score;
  const circumference = 2 * Math.PI * 42;
  const dash = (score / 10) * circumference;
  const suitability = assessment.suitability;

  return (
    <div className="space-y-3">
      <div className="flex items-start gap-3 px-4 pt-3">
        <div className="relative h-24 w-24 shrink-0">
          <svg viewBox="0 0 100 100" className="h-24 w-24 -rotate-90">
            <circle cx="50" cy="50" r="42" fill="none" stroke="#17313d" strokeWidth="7" />
            <circle
              cx="50"
              cy="50"
              r="42"
              fill="none"
              stroke="url(#scoreGrad)"
              strokeWidth="7"
              strokeLinecap="round"
              strokeDasharray={`${dash} ${circumference}`}
            />
            <defs>
              <linearGradient id="scoreGrad" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor="#35e0c4" />
                <stop offset="100%" stopColor="#7dd3fc" />
              </linearGradient>
            </defs>
          </svg>
          <div className="absolute inset-0 flex flex-col items-center justify-center">
            <span className="tabular text-2xl font-semibold leading-none text-foam">{score.toFixed(1)}</span>
            <span className="text-[9px] uppercase tracking-widest text-mist/60">index of 10</span>
          </div>
        </div>
        <div className="min-w-0">
          <div className="text-[10px] uppercase tracking-[0.14em] text-aqua/80">{assessment.indexLabel}</div>
          <h2 className="text-sm font-semibold leading-tight text-foam">{assessment.verdict}</h2>
          <p className="mt-1 text-[11px] leading-relaxed text-mist/80">{assessment.summary}</p>
          <div className="mt-1.5 flex flex-wrap gap-1">
            <span className="rounded border border-line px-1.5 py-0.5 text-[9px] uppercase tracking-wide text-mist">
              deterministic v{assessment.methodologyVersion}
            </span>
            <span className="rounded border border-line px-1.5 py-0.5 text-[9px] uppercase tracking-wide text-mist">not a probability</span>
          </div>
        </div>
      </div>

      <div className="px-4">
        <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-mist">Three numbers, read together</h3>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <IndexCard index={suitability.environment} tone="text-aqua" />
          <IndexCard index={suitability.occurrence} tone="text-amber" />
          <IndexCard index={suitability.confidence} tone="text-sky" />
        </div>
        <p className="mt-1.5 text-[10px] leading-snug text-mist/55">
          These three are never multiplied into one headline. A place can be perfect for algae and never have been sampled, and a
          well-sampled place can be poor right now.
        </p>
      </div>

      <div className="px-4">
        <div className="mb-1.5 flex items-baseline justify-between">
          <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-mist">Index terms</h3>
          <span className="text-[10px] text-mist/60">location {assessment.location.weight}% · strain {assessment.strain.weight}%</span>
        </div>

        <div className="rounded-lg border border-line/70 bg-deep/50 p-2.5">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-[11px] font-medium text-foam">{assessment.location.label}</span>
            <span className="tabular text-[11px] text-aqua">{Math.round(assessment.location.score * 100)}%</span>
          </div>
          {assessment.location.parts.map((p) => (
            <PartRow key={p.key} part={p} />
          ))}
        </div>

        <div className="mt-2 rounded-lg border border-line/70 bg-deep/50 p-2.5">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-[11px] font-medium text-foam">{assessment.strain.label}</span>
            <span className="tabular text-[11px] text-aqua">{Math.round(assessment.strain.score * 100)}%</span>
          </div>
          {assessment.strain.parts.map((p) => (
            <PartRow key={p.key} part={p} />
          ))}
        </div>
      </div>

      <div className="px-4">
        <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-mist">Inputs and where they came from</h3>
        <ProvenanceTable rows={assessment.provenance} />
        <p className="mt-1 text-[9px] leading-snug text-mist/45">
          One row per variable: the value, its unit, its named source, whether it is measured, modelled or proxy, its timestamp, and
          the points it carries in the 0–100 weighted index. A weight of zero means the variable is reported but not scored.
        </p>
      </div>

      <div className="px-4">
        <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-mist">Plausible genera</h3>
        {assessment.candidates.length ? (
          <ul className="space-y-1.5">
            {assessment.candidates.map((c) => (
              <li key={c.genusId} className="rounded-lg border border-line/70 bg-deep/50 p-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-foam">{c.label}</span>
                  <span
                    className={`rounded border px-1.5 py-0.5 text-[9px] uppercase tracking-wider ${
                      c.band === "strong" ? "border-aqua/40 bg-aqua/10 text-aqua" : c.band === "possible" ? "border-amber/40 bg-amber/10 text-amber" : "border-line text-mist"
                    }`}
                  >
                    {c.band}
                  </span>
                </div>
                <ul className="mt-1 space-y-0.5">
                  {c.reasons.map((r) => (
                    <li key={r} className="text-[10px] leading-snug text-mist/70">
                      · {r}
                    </li>
                  ))}
                </ul>
                <div className="tabular mt-1 text-[9px] text-mist/45">
                  niche prior: {c.niche.salinity[0]}–{c.niche.salinity[1]} PSU · {c.niche.temp[0]}–{c.niche.temp[1]} °C · pH {c.niche.ph[0]}–{c.niche.ph[1]}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <Callout tone="warn">No target genus fits the measured conditions here. That does not mean nothing grows — it means none of the ten commercial genera is a good match.</Callout>
        )}
      </div>

      {showRisks ? (
        <div className="px-4">
          <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-mist">Corrosion, handling and culturing cautions</h3>
          <ul className="space-y-1.5">
            {assessment.risks.map((r) => (
              <li key={r.key} className="rounded-lg border border-line/70 bg-deep/50 p-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-foam">{r.title}</span>
                  <SeverityBadge severity={r.severity} />
                </div>
                <p className="mt-1 text-[10px] leading-relaxed text-mist/75">{r.detail}</p>
                <p className="mt-1 text-[9px] text-mist/45">{r.basis}</p>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="px-4 pb-4">
        <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-mist">Limits of this index</h3>
        <ul className="space-y-1">
          {assessment.caveats.map((c) => (
            <li key={c} className="text-[10px] leading-snug text-mist/60">
              · {c}
            </li>
          ))}
        </ul>
        {assessment.narrative ? (
          <div className="mt-2 rounded-lg border border-violet/30 bg-violet/5 p-2.5 text-[11px] leading-relaxed text-violet/90">
            <div className="mb-1 text-[9px] uppercase tracking-wider text-violet/70">Optional model narrative</div>
            {assessment.narrative}
          </div>
        ) : null}
      </div>
    </div>
  );
}
