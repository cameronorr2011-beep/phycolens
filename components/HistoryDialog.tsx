"use client";

import { useEffect, useState } from "react";
import type { Site, SitePayload } from "@/lib/types";

interface Rev {
  revision: number;
  editor: string;
  summary: string | null;
  createdAt: string;
  status: string;
  snapshot: SitePayload | null;
}

const FIELDS: [keyof SitePayload, string][] = [
  ["name", "Name"],
  ["lat", "Latitude"],
  ["lon", "Longitude"],
  ["habitat", "Habitat"],
  ["description", "Description"],
  ["waterType", "Water type"],
  ["speciesObserved", "Species observed"],
  ["salinityMinPsu", "Salinity min (PSU)"],
  ["salinityMaxPsu", "Salinity max (PSU)"],
  ["salinityTypicalPsu", "Salinity typical (PSU)"],
  ["observedSalinityPsu", "Observed salinity (PSU)"],
  ["tempMinC", "Temp min (°C)"],
  ["tempMaxC", "Temp max (°C)"],
  ["observedTempC", "Observed temp (°C)"],
  ["phMin", "pH min"],
  ["phMax", "pH max"],
  ["genera", "Genera"],
  ["sources", "Sources"],
  ["links", "Links"],
  ["photos", "Photos"],
  ["editor", "Editor"],
];

function short(v: unknown): string {
  if (v == null) return "—";
  if (typeof v === "string") return v.length > 180 ? `${v.slice(0, 180)}…` : v;
  const json = JSON.stringify(v);
  return json.length > 180 ? `${json.slice(0, 180)}…` : json;
}

function diff(a: SitePayload | null, b: SitePayload | null) {
  if (!a || !b) return [];
  const rows: { label: string; from: string; to: string }[] = [];
  for (const [key, label] of FIELDS) {
    const before = JSON.stringify(a[key] ?? null);
    const after = JSON.stringify(b[key] ?? null);
    if (before !== after) rows.push({ label, from: short(a[key]), to: short(b[key]) });
  }
  return rows;
}

export default function HistoryDialog({
  slug,
  name,
  initialRevision,
  onClose,
  onReverted,
}: {
  slug: string;
  name: string;
  initialRevision?: number | null;
  onClose: () => void;
  onReverted: (site: Site) => void;
}) {
  const [revisions, setRevisions] = useState<Rev[]>([]);
  const [selected, setSelected] = useState<number | null>(initialRevision ?? null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editor, setEditor] = useState(() => (typeof window === "undefined" ? "" : window.localStorage.getItem("phycolens.rater") || ""));

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/sites/${slug}/history`);
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Could not load history");
        if (cancelled) return;
        setRevisions(data.revisions as Rev[]);
        setSelected((prev) => prev ?? (data.revisions[0]?.revision as number) ?? 1);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "Could not load history");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [slug]);

  const latestRevision = revisions[0]?.revision ?? null;
  const current = revisions.find((r) => r.revision === selected) ?? null;
  const previous = revisions.find((r) => r.revision === (selected ?? 0) - 1) ?? null;
  const rows = diff(previous?.snapshot ?? null, current?.snapshot ?? null);

  const revert = async () => {
    if (!selected) return;
    if (!window.confirm(`Restore the content of revision ${selected}? This appends a new revision and keeps all history.`)) return;
    setBusy(true);
    setError(null);
    try {
      if (editor.trim()) window.localStorage.setItem("phycolens.rater", editor.trim());
      const res = await fetch(`/api/sites/${slug}/revert`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ revision: selected, editor, summary: `Reverted to revision ${selected}` }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Revert failed");
      onReverted(data.site as Site);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Revert failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-abyss/75 p-0 backdrop-blur-sm md:items-center md:p-6">
      <div className="glass flex max-h-[92dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl md:rounded-xl">
        <div className="flex items-center justify-between border-b border-line/80 px-4 py-3">
          <div>
            <h2 className="text-sm font-semibold text-foam">History · {name}</h2>
            <p className="text-[10px] text-mist/60">Every save is a revision. Compare, then restore any version without losing history.</p>
          </div>
          <button type="button" onClick={onClose} className="rounded p-1 text-mist hover:bg-line/40 hover:text-foam" aria-label="Close">
            ✕
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {loading ? <p className="text-[11px] text-mist">Loading revisions…</p> : null}
          {error ? <div className="mb-2 rounded border border-rose/40 bg-rose/10 px-2.5 py-2 text-[11px] text-rose">{error}</div> : null}

          {!loading && revisions.length === 0 ? <p className="text-[11px] text-mist">No revisions recorded.</p> : null}

          {revisions.length ? (
            <>
              <div className="mb-3 flex gap-1.5 overflow-x-auto pb-1">
                {revisions.map((r) => (
                  <button
                    key={r.revision}
                    type="button"
                    onClick={() => setSelected(r.revision)}
                    className={`shrink-0 rounded border px-2 py-1 text-left text-[10px] ${
                      r.revision === selected ? "border-aqua/60 bg-aqua/10 text-aqua" : "border-line text-mist hover:border-aqua/40"
                    }`}
                  >
                    <div className="font-medium">rev {r.revision}</div>
                    <div className="text-[9px] opacity-70">{r.createdAt.slice(0, 10)}</div>
                    {r.status === "hidden" ? <div className="text-[9px] text-rose">hidden</div> : null}
                  </button>
                ))}
              </div>

              <div className="mb-2 rounded border border-line/70 bg-deep/50 p-2.5 text-[11px]">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="font-medium text-foam">Revision {current?.revision}</span>
                  <span className="text-[10px] text-mist/60">
                    {current?.editor} · {current?.createdAt?.replace("T", " ").slice(0, 16)}
                  </span>
                </div>
                <p className="mt-0.5 text-[10px] text-mist/70">{current?.summary ?? "no summary"}</p>
              </div>

              <h3 className="mb-1 text-[10px] uppercase tracking-wider text-mist/60">
                Changes {previous ? `from revision ${previous.revision} → ${current?.revision}` : "(first revision)"}
              </h3>
              {rows.length ? (
                <div className="space-y-1">
                  {rows.map((row) => (
                    <div key={row.label} className="rounded border border-line/60 bg-deep/40 px-2 py-1.5">
                      <div className="text-[10px] uppercase tracking-wider text-mist/60">{row.label}</div>
                      <div className="mt-0.5 grid gap-0.5 text-[10px] leading-snug">
                        <div className="text-rose/80">
                          <span className="mr-1 text-mist/40">−</span>
                          {row.from}
                        </div>
                        <div className="text-aqua/90">
                          <span className="mr-1 text-mist/40">+</span>
                          {row.to}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-[11px] text-mist/60">{previous ? "No field differences between these revisions." : "This is the first revision — there is nothing before it to diff against."}</p>
              )}
            </>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line/80 px-4 py-2.5">
          <div className="flex items-center gap-2">
            <input
              value={editor}
              onChange={(e) => setEditor(e.target.value)}
              placeholder="Your name"
              className="w-32 rounded border border-line bg-panel px-2 py-1 text-[10px] text-foam placeholder:text-mist/40"
              maxLength={60}
            />
            <p className="text-[9px] text-mist/45">shown in history</p>
          </div>
          <div className="flex gap-1.5">
            <button type="button" onClick={onClose} className="rounded border border-line px-3 py-1.5 text-[11px] text-mist hover:text-foam">
              Close
            </button>
            <button
              type="button"
              onClick={revert}
              disabled={busy || !selected || selected === latestRevision}
              className="rounded border border-amber/50 bg-amber/10 px-3 py-1.5 text-[11px] font-medium text-amber hover:bg-amber/20 disabled:opacity-40"
            >
              {busy
                ? "Restoring…"
                : selected === latestRevision
                  ? "This is the current revision"
                  : `Restore revision ${selected ?? ""}`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
