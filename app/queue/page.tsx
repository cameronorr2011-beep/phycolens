"use client";

import { useCallback, useEffect, useState } from "react";

interface QueueItem {
  id: string;
  submittedAt: string;
  submittedAgo: string;
  observedAt: string;
  observedAgo: string;
  lat: number;
  lon: number;
  waterName: string | null;
  note: string;
  appearance: string | null;
  bloomVisible: boolean | null;
  measurements: { waterTempC: number | null; airTempC: number | null; clarityM: number | null; chlorophyllUgL: number | null };
  photoUrl: string | null;
  reasons: string[];
  evidence: { check: string; verdict: string; detail: string; source?: string; date?: string | null }[];
}

const KEY_STORAGE = "phycolens-moderator-key";

/**
 * /queue — the review queue.
 *
 * Deterministic checks put items here; a person decides. The same data is at
 * GET /api/queue?format=json and ?format=csv with the moderator key in
 * `x-moderator-key`, so an agent can read the identical queue and act on it.
 */
export default function QueuePage() {
  const [key, setKey] = useState("");
  const [remember, setRemember] = useState(true);
  const [items, setItems] = useState<QueueItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [counts, setCounts] = useState<Record<string, number> | null>(null);

  useEffect(() => {
    const saved = sessionStorage.getItem(KEY_STORAGE);
    if (saved) setKey(saved);
  }, []);

  const load = useCallback(
    async (withKey: string) => {
      setError(null);
      setNotice(null);
      try {
        const res = await fetch("/api/queue?format=json&limit=200", { headers: { "x-moderator-key": withKey }, cache: "no-store" });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
        setItems(json.queue as QueueItem[]);
        setCounts(json.counts ?? null);
        if (remember) sessionStorage.setItem(KEY_STORAGE, withKey);
        else sessionStorage.removeItem(KEY_STORAGE);
      } catch (err) {
        setItems(null);
        setError(err instanceof Error ? err.message : "Could not load the queue.");
      }
    },
    [remember],
  );

  async function act(id: string, action: "approve" | "reject") {
    setBusyId(id);
    setNotice(null);
    try {
      const res = await fetch("/api/queue", {
        method: "POST",
        headers: { "content-type": "application/json", "x-moderator-key": key },
        body: JSON.stringify({ id, action }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      setItems((prev) => (prev ?? []).filter((i) => i.id !== id));
      setNotice(`${action === "approve" ? "Approved" : "Rejected"} ${id.slice(0, 8)} — recorded in the moderation log.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not record the decision.");
    } finally {
      setBusyId(null);
    }
  }

  async function download(format: "csv" | "json") {
    try {
      const res = await fetch(`/api/queue?format=${format}&limit=500`, { headers: { "x-moderator-key": key } });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        throw new Error(json.error ?? `HTTP ${res.status}`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `phycolens-review-queue.${format}`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Export failed.");
    }
  }

  return (
    <main className="grain min-h-screen w-full overflow-x-hidden bg-abyss px-3 py-4 sm:px-6">
      <div className="mx-auto flex w-full min-w-0 max-w-4xl flex-col gap-4">
        <header className="flex min-w-0 flex-col gap-1">
          <h1 className="text-lg font-semibold text-foam">Observation review queue</h1>
          <p className="text-[12px] text-mist">
            Items the deterministic checks could not clear. Nothing here was flagged by an AI service — each reason is a comparison you can redo.
          </p>
        </header>

        <section className="flex min-w-0 flex-col gap-2 rounded-lg border border-line bg-panel/60 p-3">
          <label className="text-[10px] font-semibold uppercase tracking-[0.12em] text-mist" htmlFor="moderator-key">
            Moderator key (PHYCOLENS_MODERATOR_KEY)
          </label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              id="moderator-key"
              type="password"
              className="w-full min-w-0 rounded-md border border-line bg-deep px-2.5 py-2 text-[13px] text-foam outline-none focus:border-aqua/60"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              autoComplete="off"
            />
            <button
              type="button"
              onClick={() => load(key)}
              disabled={!key}
              className="w-full shrink-0 rounded-md border border-aqua/50 bg-aqua/10 px-3 py-2 text-[12px] font-semibold text-aqua disabled:opacity-50 sm:w-auto"
            >
              Load queue
            </button>
          </div>
          <label className="flex items-center gap-2 text-[10px] text-mist">
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> remember for this tab
          </label>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => download("csv")} disabled={!key} className="rounded border border-line px-2 py-1 text-[11px] text-foam disabled:opacity-50">
              Export CSV
            </button>
            <button type="button" onClick={() => download("json")} disabled={!key} className="rounded border border-line px-2 py-1 text-[11px] text-foam disabled:opacity-50">
              Export JSON
            </button>
          </div>
          {counts ? (
            <p className="text-[10px] text-mist">
              auto-checked {counts["auto-checked"] ?? 0} · queued {counts.queued ?? 0} · approved {counts.approved ?? 0} · rejected {counts.rejected ?? 0}
            </p>
          ) : null}
          {error ? <p className="text-[11px] text-rose">{error}</p> : null}
          {notice ? <p className="text-[11px] text-aqua">{notice}</p> : null}
        </section>

        {items == null ? null : items.length === 0 ? (
          <p className="rounded-lg border border-line bg-panel/40 p-3 text-[12px] text-mist">Queue is empty.</p>
        ) : (
          <ul className="flex min-w-0 flex-col gap-3">
            {items.map((item) => (
              <li key={item.id} className="flex min-w-0 flex-col gap-2 rounded-lg border border-line border-l-2 border-l-amber bg-panel/50 p-3">
                <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-[11px]">
                  <span className="font-semibold text-foam">{item.waterName ?? "unnamed water"}</span>
                  <span className="text-mist">
                    {item.lat.toFixed(4)}, {item.lon.toFixed(4)}
                  </span>
                  <span className="text-mist">submitted {item.submittedAgo}</span>
                  <span className="text-mist">observed {item.observedAgo}</span>
                </div>
                <p className="whitespace-pre-line break-words text-[13px] text-foam/90">{item.note}</p>
                {item.photoUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={item.photoUrl} alt="Attached photo" className="max-h-56 w-full max-w-full rounded border border-line object-cover" />
                ) : null}
                <ul className="flex flex-col gap-1">
                  {item.reasons.map((r, i) => (
                    <li key={i} className="text-[11px] text-amber">
                      • {r}
                    </li>
                  ))}
                </ul>
                <details className="rounded border border-line/70 p-2">
                  <summary className="text-[10px] uppercase tracking-[0.12em] text-mist">Evidence ({item.evidence.length} checks)</summary>
                  <ul className="mt-1 flex flex-col gap-1">
                    {item.evidence.map((e, i) => (
                      <li key={i} className="break-words text-[10px] text-mist">
                        <span className={e.verdict === "flag" ? "text-amber" : e.verdict === "pass" ? "text-aqua" : "text-mist"}>{e.verdict.toUpperCase()}</span>{" "}
                        <span className="text-foam/80">{e.check}</span>: {e.detail}
                        {e.source ? ` [${e.source}${e.date ? `, ${String(e.date).slice(0, 10)}` : ""}]` : ""}
                      </li>
                    ))}
                  </ul>
                </details>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <button
                    type="button"
                    onClick={() => act(item.id, "approve")}
                    disabled={busyId === item.id}
                    className="w-full rounded-md border border-aqua/50 bg-aqua/10 px-3 py-1.5 text-[11px] font-semibold text-aqua disabled:opacity-50 sm:w-auto"
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    onClick={() => act(item.id, "reject")}
                    disabled={busyId === item.id}
                    className="w-full rounded-md border border-rose/50 bg-rose/10 px-3 py-1.5 text-[11px] font-semibold text-rose disabled:opacity-50 sm:w-auto"
                  >
                    Reject
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </main>
  );
}
