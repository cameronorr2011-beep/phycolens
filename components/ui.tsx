"use client";

import type { ReactNode } from "react";
import type { ConfidencePart } from "@/lib/types";

export function Badge({
  children,
  tone = "neutral",
  className = "",
}: {
  children: ReactNode;
  tone?: "neutral" | "data" | "editorial" | "community" | "aqua" | "rose" | "amber";
  className?: string;
}) {
  const tones: Record<string, string> = {
    neutral: "border-line text-mist",
    data: "border-amber/40 text-amber bg-amber/10",
    editorial: "border-violet/40 text-violet bg-violet/10",
    community: "border-sky/40 text-sky bg-sky/10",
    aqua: "border-aqua/40 text-aqua bg-aqua/10",
    rose: "border-rose/40 text-rose bg-rose/10",
    amber: "border-amber/40 text-amber bg-amber/10",
  };
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium uppercase tracking-wider ${tones[tone]} ${className}`}>
      {children}
    </span>
  );
}

export function KindBadge({ kind, unreviewed }: { kind: string; unreviewed?: boolean }) {
  if (kind === "editorial") return <Badge tone="editorial">Editorial</Badge>;
  if (kind === "community")
    return (
      <span className="inline-flex items-center gap-1">
        <Badge tone="community">Community</Badge>
        {unreviewed ? <Badge tone="rose">Unreviewed</Badge> : null}
      </span>
    );
  return <Badge tone="data">Data-derived</Badge>;
}

export function Bar({
  value,
  max = 100,
  tone = "aqua",
  height = 6,
}: {
  value: number;
  max?: number;
  tone?: "aqua" | "amber" | "violet" | "sky" | "rose";
  height?: number;
}) {
  const pct = Math.max(0, Math.min(100, (value / max) * 100));
  const colors: Record<string, string> = {
    aqua: "bg-aqua",
    amber: "bg-amber",
    violet: "bg-violet",
    sky: "bg-sky",
    rose: "bg-rose",
  };
  return (
    <div className="w-full overflow-hidden rounded-full bg-line/60" style={{ height }}>
      <div className={`h-full rounded-full ${colors[tone]}`} style={{ width: `${pct}%` }} />
    </div>
  );
}

/** A small row of file links, not a toolbar. The label is a hint, the chips are the actions. */
export function DownloadLinks({
  label = "Download",
  links,
  className = "",
}: {
  label?: string;
  links: { label: string; href: string; title?: string }[];
  className?: string;
}) {
  return (
    <div className={`flex flex-wrap items-center gap-1.5 text-[9px] ${className}`}>
      <span className="uppercase tracking-[0.12em] text-mist/45">{label}</span>
      {links.map((link) => (
        <a
          key={link.href}
          href={link.href}
          download
          title={link.title}
          className="rounded border border-line/70 bg-deep/40 px-1.5 py-0.5 font-medium text-mist/75 transition hover:border-aqua/50 hover:text-aqua"
        >
          {link.label}
        </a>
      ))}
    </div>
  );
}

export function Section({ title, hint, children, className = "" }: { title: string; hint?: string; children: ReactNode; className?: string }) {
  return (
    <section className={`border-t border-line/70 px-4 py-3.5 ${className}`}>
      <div className="mb-2 flex items-baseline justify-between gap-2">
        <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-mist">{title}</h3>
        {hint ? <span className="text-[10px] text-mist/70">{hint}</span> : null}
      </div>
      {children}
    </section>
  );
}

export function Stat({ label, value, sub }: { label: string; value: ReactNode; sub?: string }) {
  return (
    <div className="min-w-0">
      <div className="text-[10px] uppercase tracking-wider text-mist/70">{label}</div>
      <div className="tabular truncate text-sm text-foam">{value}</div>
      {sub ? <div className="text-[10px] text-mist/60">{sub}</div> : null}
    </div>
  );
}

export function ConfidenceBreakdown({
  label,
  score,
  parts,
  tone,
  capNote,
  note,
}: {
  label: string;
  score: number;
  parts: ConfidencePart[];
  tone: "aqua" | "amber" | "violet" | "sky";
  capNote?: string | null;
  note?: string;
}) {
  return (
    <div className="rounded-lg border border-line/80 bg-deep/60 p-3">
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium text-foam">{label}</span>
        <span className="tabular text-sm text-foam">{score}<span className="text-[10px] text-mist/60">/100</span></span>
      </div>
      <Bar value={score} tone={tone} />
      <div className="mt-2 space-y-1">
        {parts.map((p) => (
          <div key={p.key} className="flex items-start justify-between gap-2 text-[10px] leading-tight">
            <div className="min-w-0">
              <span className="text-mist">{p.label}</span>
              <span className="text-mist/50"> · {p.detail}</span>
            </div>
            <span className="tabular shrink-0 text-mist/80">+{p.contribution.toFixed(1)}</span>
          </div>
        ))}
      </div>
      {capNote ? <p className="mt-2 text-[10px] leading-snug text-amber/80">{capNote}</p> : null}
      {note ? <p className="mt-1.5 text-[10px] leading-snug text-mist/50">{note}</p> : null}
    </div>
  );
}

export function Tabs({ tabs, active, onChange }: { tabs: { id: string; label: string }[]; active: string; onChange: (id: string) => void }) {
  return (
    <div className="flex gap-1 overflow-x-auto border-b border-line/80 px-2 py-1.5">
      {tabs.map((t) => (
        <button
          key={t.id}
          type="button"
          onClick={() => onChange(t.id)}
          className={`shrink-0 rounded-md px-2.5 py-1 text-[11px] transition ${
            active === t.id ? "bg-aqua/15 text-aqua" : "text-mist hover:bg-line/40 hover:text-foam"
          }`}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

export function Callout({ children, tone = "neutral" }: { children: ReactNode; tone?: "neutral" | "warn" | "info" }) {
  const tones = {
    neutral: "border-line/80 bg-deep/50 text-mist",
    warn: "border-amber/30 bg-amber/5 text-amber/90",
    info: "border-sky/25 bg-sky/5 text-sky/90",
  };
  return <div className={`rounded-lg border px-3 py-2 text-[11px] leading-relaxed ${tones[tone]}`}>{children}</div>;
}
