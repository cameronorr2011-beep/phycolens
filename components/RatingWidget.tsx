"use client";

import { useState } from "react";
import type { Site } from "@/lib/types";
import { Bar } from "./ui";

function Stars({ value, onChange, label }: { value: number | null; onChange: (v: number) => void; label: string }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-[11px] text-mist">{label}</span>
      <div className="flex gap-1">
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            type="button"
            aria-label={`${label}: ${n} of 5`}
            aria-pressed={value === n}
            onClick={() => onChange(n)}
            className={`h-6 w-6 rounded border text-[10px] transition ${
              value != null && n <= value ? "border-aqua/60 bg-aqua/20 text-aqua" : "border-line text-mist/60 hover:border-aqua/40"
            }`}
          >
            {n}
          </button>
        ))}
      </div>
    </div>
  );
}

export default function RatingWidget({ site, onRated }: { site: Site; onRated: (site: Site) => void }) {
  const [plausibility, setPlausibility] = useState<number | null>(null);
  const [strain, setStrain] = useState<number | null>(null);
  const [note, setNote] = useState("");
  const [rater, setRater] = useState(() => (typeof window === "undefined" ? "" : window.localStorage.getItem("phycolens.rater") || ""));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const submit = async () => {
    if (plausibility == null) {
      setMessage("Choose 1–5 for habitat plausibility first.");
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      if (rater.trim()) window.localStorage.setItem("phycolens.rater", rater.trim());
      const res = await fetch(`/api/sites/${site.slug}/rate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ plausibility, strainInterest: strain, note, rater }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Rating failed");
      onRated(data.site as Site);
      setMessage("Rating saved. One rating per client is kept — resubmitting replaces yours.");
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Rating failed");
    } finally {
      setBusy(false);
    }
  };

  const r = site.ratings;

  return (
    <div className="space-y-2">
      <div className="rounded-lg border border-line/70 bg-deep/50 p-2.5">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-[11px] text-foam">{r.raters} independent rater{r.raters === 1 ? "" : "s"}</span>
          <span className="tabular text-[10px] text-mist/70">
            {r.plausibilityMean != null ? `plausibility ${r.plausibilityMean.toFixed(1)}/5` : "no ratings yet"}
          </span>
        </div>
        <div className="mt-1.5">
          <Bar value={site.confidence.community} tone="sky" />
        </div>
        <p className="mt-1 text-[10px] text-mist/55">
          Community confidence {site.confidence.community}/100
          {r.agreement != null ? ` · agreement ${Math.round(r.agreement * 100)}%` : " · agreement needs 2+ raters"}
        </p>
      </div>

      <div className="space-y-1.5 rounded-lg border border-line/70 bg-deep/50 p-2.5">
        <Stars value={plausibility} onChange={setPlausibility} label="Could interesting strains live here?" />
        <Stars value={strain} onChange={setStrain} label="Worth a collection trip?" />
        <input
          value={rater}
          onChange={(e) => setRater(e.target.value)}
          placeholder="Your name or handle (optional)"
          maxLength={60}
          className="w-full rounded border border-line bg-panel px-2 py-1 text-[11px] text-foam placeholder:text-mist/40 focus:border-aqua/60 focus:outline-none"
        />
        <textarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="What have you seen here? Conditions, access, a species…"
          maxLength={600}
          rows={2}
          className="w-full resize-none rounded border border-line bg-panel px-2 py-1 text-[11px] text-foam placeholder:text-mist/40 focus:border-aqua/60 focus:outline-none"
        />
        <button
          type="button"
          onClick={submit}
          disabled={busy}
          className="w-full rounded-md bg-aqua/90 py-1.5 text-[11px] font-semibold text-abyss transition hover:bg-aqua disabled:opacity-50"
        >
          {busy ? "Saving…" : "Submit rating"}
        </button>
        {message ? <p className="text-[10px] leading-snug text-mist/70">{message}</p> : null}
        <p className="text-[9px] leading-snug text-mist/40">
          Ratings are deduplicated by a salted hash of your network fingerprint — no account needed, and no raw IP is stored.
        </p>
      </div>
    </div>
  );
}
