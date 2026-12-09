"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";

interface RuleScore {
  rule: string;
  title: string;
  pass: boolean | null;
  reason: string;
}

interface Review {
  verdict: string;
  summary: string;
  rules: RuleScore[];
  model: string;
  source: string;
  fallbackReason?: string;
  createdAt: string;
}

interface ReviewItem {
  id: string;
  slug: string;
  revision: number | null;
  baseRevision: number | null;
  editor: string | null;
  summary: string | null;
  verdict: string;
  review: Review | null;
  createdAt: string;
}

interface Queue {
  enabled: boolean;
  groqEnabled: boolean;
  pending: { slug: string; name: string; revision: number; editor: string; at: string; review: ReviewItem | null }[];
  hidden: { slug: string; name: string; kind: string; updatedAt: string }[];
  unreviewed: { slug: string; name: string; updatedAt: string }[];
  recentEdits: { slug: string; siteName: string; revision: number; editor: string; summary: string | null; createdAt: string; status: string; review: ReviewItem | null }[];
  reviews: ReviewItem[];
  log: { action: string; target: string; actor: string | null; note: string | null; created_at: string }[];
}

const VERDICT_STYLE: Record<string, string> = {
  accept: "border-aqua/50 bg-aqua/10 text-aqua",
  decline: "border-rose/50 bg-rose/10 text-rose",
  hold: "border-amber/50 bg-amber/10 text-amber",
};

function VerdictBadge({ verdict }: { verdict: string }) {
  return (
    <span className={`rounded border px-1 py-0.5 text-[9px] uppercase tracking-wider ${VERDICT_STYLE[verdict] ?? "border-line text-mist"}`}>
      {verdict}
    </span>
  );
}

function ReviewLine({ item }: { item: ReviewItem | null }) {
  if (!item?.review) return null;
  return (
    <div className="mt-1 text-[9px] leading-snug text-mist/60">
      <VerdictBadge verdict={item.verdict} /> <span className="ml-1">{item.review.summary}</span>
      {item.review.source === "fallback" ? <span className="ml-1 text-amber/80">(no machine review ran)</span> : null}
    </div>
  );
}

export default function ModerationPage() {
  const [queue, setQueue] = useState<Queue | null>(null);
  const [key, setKey] = useState(() => (typeof window === "undefined" ? "" : window.sessionStorage.getItem("phycolens.moderator") || ""));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState("");

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/moderation", { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not load the queue");
      setQueue(data as Queue);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load the queue");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // An empty queue is only claimed once it has actually loaded.
  const emptyText = (text: string) =>
    queue !== null ? text : error ? "Queue unavailable — see the error above." : "Loading the queue…";

  const actReview = async (action: "accept-edit" | "decline-edit", reviewId: string) => {
    if (key.trim()) window.sessionStorage.setItem("phycolens.moderator", key.trim());
    setBusy(`${action}:${reviewId}`);
    setError(null);
    try {
      const res = await fetch("/api/moderation", {
        method: "POST",
        headers: { "content-type": "application/json", "x-moderator-key": key.trim() },
        body: JSON.stringify({ action, reviewId, note: note || null }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Action failed");
      setQueue(data as Queue);
      setNote("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Action failed");
    } finally {
      setBusy(null);
    }
  };

  const act = async (action: string, slug: string, revision?: number) => {
    if (key.trim()) window.sessionStorage.setItem("phycolens.moderator", key.trim());
    setBusy(`${action}:${slug}:${revision ?? ""}`);
    setError(null);
    try {
      const res = await fetch("/api/moderation", {
        method: "POST",
        headers: { "content-type": "application/json", "x-moderator-key": key.trim() },
        body: JSON.stringify({ action, slug, revision, note: note || null }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Action failed");
      setQueue(data as Queue);
      setNote("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Action failed");
    } finally {
      setBusy(null);
    }
  };

  return (
    <main className="min-h-dvh bg-abyss">
      <div className="mx-auto max-w-3xl px-4 py-8 md:px-6">
        <div className="mb-6 flex items-start justify-between gap-3">
          <div>
            <div className="text-[10px] uppercase tracking-[0.2em] text-rose">PhycoLens moderation</div>
            <h1 className="text-2xl font-semibold tracking-tight text-foam">Queue and actions</h1>
            <p className="mt-1 text-[12px] leading-relaxed text-mist/70">
              Hiding and approving require the server-side moderator key. The queue itself is public so the community can see what is hidden. Every edit is
              also read by Groq before it is saved; the verdict and each rule&apos;s reason are shown next to it.
            </p>
          </div>
          <Link href="/" className="shrink-0 rounded-lg border border-line px-3 py-1.5 text-[11px] text-mist hover:border-aqua/50 hover:text-foam">
            ← Map
          </Link>
        </div>

        {queue && !queue.groqEnabled ? (
          <div className="mb-4 rounded-lg border border-amber/40 bg-amber/10 px-3 py-2.5 text-[11px] leading-relaxed text-amber/90">
            <div className="font-medium">The automatic review is off on this deployment.</div>
            No <code className="rounded bg-abyss/60 px-1">GROQ_API_KEY</code> is set, so every edit is held for a person. Add the key in Sites → Secrets and
            redeploy to let Groq accept or decline edits.
          </div>
        ) : null}

        {queue && !queue.enabled ? (
          <div className="mb-4 rounded-lg border border-amber/40 bg-amber/10 px-3 py-2.5 text-[11px] leading-relaxed text-amber/90">
            <div className="font-medium">Review actions are off on this deployment.</div>
            No <code className="rounded bg-abyss/60 px-1">PHYCOLENS_MODERATOR_KEY</code> is set, so approve, hide and unhide are disabled.
            Everything else still works: edits save immediately, are marked <span className="font-medium">pending review</span> on the site, and
            collect in the list below. Add the key in Sites → Secrets and redeploy to act on them.
          </div>
        ) : null}

        {queue?.enabled ? (
        <div className="mb-4 rounded-lg border border-line/70 bg-deep/40 p-3">
          <label className="mb-1 block text-[10px] uppercase tracking-wider text-mist/60" htmlFor="mod-key">
            Moderator key (kept in this tab only)
          </label>
          <div className="flex gap-1.5">
            <input
              id="mod-key"
              type="password"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              placeholder="PHYCOLENS_MODERATOR_KEY"
              className="flex-1 rounded border border-line bg-panel px-2 py-1.5 text-[11px] text-foam"
            />
            <button type="button" onClick={() => setKey("")} className="rounded border border-line px-2.5 py-1.5 text-[11px] text-mist hover:text-foam">
              Clear
            </button>
          </div>
          <label className="mb-1 mt-2 block text-[10px] uppercase tracking-wider text-mist/60" htmlFor="mod-note">
            Reason (recorded in the public log)
          </label>
          <input
            id="mod-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="e.g. coordinates land in the ocean; no source given"
            className="w-full rounded border border-line bg-panel px-2 py-1.5 text-[11px] text-foam"
            maxLength={500}
          />
        </div>
        ) : null}

        {error ? <div className="mb-4 rounded border border-rose/40 bg-rose/10 px-3 py-2 text-[11px] text-rose">{error}</div> : null}

        <section className="mb-6">
          <h2 className="mb-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-mist">Pending review</h2>
          <p className="mb-2 text-[10px] leading-snug text-mist/55">
            Live edits and new sites waiting for a moderator. Public edits are never blocked; they are flagged here until someone approves them.
          </p>
          {queue?.pending.length ? (
            <ul className="space-y-1">
              {queue.pending.map((p) => (
                <li key={p.slug} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber/30 bg-amber/5 px-3 py-2">
                  <div className="min-w-0">
                    <Link href={`/?site=${p.slug}`} className="text-[11px] text-foam hover:text-aqua">
                      {p.name}
                    </Link>
                    <div className="text-[9px] text-mist/55">
                      rev {p.revision} · {p.editor} · {p.at.slice(0, 16).replace("T", " ")} · live, awaiting review
                    </div>
                    <ReviewLine item={p.review} />
                  </div>
                  <div className="flex gap-1">
                    <button
                      type="button"
                      disabled={busy != null || !queue?.enabled}
                      title={queue?.enabled ? "Clear the pending flag" : "Needs PHYCOLENS_MODERATOR_KEY on the server"}
                      onClick={() => void act("approve-site", p.slug)}
                      className="rounded border border-aqua/50 bg-aqua/10 px-2 py-1 text-[10px] text-aqua disabled:opacity-40"
                    >
                      Approve
                    </button>
                    <button
                      type="button"
                      disabled={busy != null || !queue?.enabled}
                      title={queue?.enabled ? "Hide this site" : "Needs PHYCOLENS_MODERATOR_KEY on the server"}
                      onClick={() => void act("hide-site", p.slug)}
                      className="rounded border border-rose/50 bg-rose/10 px-2 py-1 text-[10px] text-rose disabled:opacity-40"
                    >
                      Hide
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[11px] text-mist/60">{emptyText("Nothing awaiting review.")}</p>
          )}
        </section>

        <section className="mb-6">
          <h2 className="mb-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-mist">Unreviewed community sites</h2>
          {queue?.unreviewed.length ? (
            <ul className="space-y-1">
              {queue.unreviewed.map((s) => (
                <li key={s.slug} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line/70 bg-deep/40 px-3 py-2">
                  <div className="min-w-0">
                    <Link href={`/?site=${s.slug}`} className="text-[11px] text-foam hover:text-aqua">
                      {s.name}
                    </Link>
                    <div className="text-[9px] text-mist/50">{s.slug} · updated {s.updatedAt.slice(0, 16).replace("T", " ")}</div>
                  </div>
                  <div className="flex gap-1">
                    <button
                      type="button"
                      disabled={busy != null || !queue?.enabled}
                      title={queue?.enabled ? "Approve this site" : "Needs PHYCOLENS_MODERATOR_KEY on the server"}
                      onClick={() => void act("approve-site", s.slug)}
                      className="rounded border border-aqua/50 bg-aqua/10 px-2 py-1 text-[10px] text-aqua disabled:opacity-40"
                    >
                      Approve
                    </button>
                    <button
                      type="button"
                      disabled={busy != null || !queue?.enabled}
                      title={queue?.enabled ? "Hide this site" : "Needs PHYCOLENS_MODERATOR_KEY on the server"}
                      onClick={() => void act("hide-site", s.slug)}
                      className="rounded border border-rose/50 bg-rose/10 px-2 py-1 text-[10px] text-rose disabled:opacity-40"
                    >
                      Hide
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[11px] text-mist/60">{emptyText("Queue empty.")}</p>
          )}
        </section>

        <section className="mb-6">
          <h2 className="mb-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-mist">Hidden sites</h2>
          {queue?.hidden.length ? (
            <ul className="space-y-1">
              {queue.hidden.map((s) => (
                <li key={s.slug} className="flex items-center justify-between gap-2 rounded-lg border border-line/70 bg-deep/40 px-3 py-2">
                  <span className="min-w-0 truncate text-[11px] text-mist">{s.name}</span>
                  <button
                    type="button"
                    disabled={busy != null || !queue?.enabled}
                    title={queue?.enabled ? "Restore this site" : "Needs PHYCOLENS_MODERATOR_KEY on the server"}
                    onClick={() => void act("unhide-site", s.slug)}
                    className="shrink-0 rounded border border-line px-2 py-1 text-[10px] text-mist hover:text-foam disabled:opacity-40"
                  >
                    Unhide
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[11px] text-mist/60">{emptyText("Nothing hidden.")}</p>
          )}
        </section>

        <section className="mb-6">
          <h2 className="mb-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-mist">Automatic edit reviews</h2>
          <p className="mb-2 text-[10px] leading-snug text-mist/55">
            Groq reads the text of each community edit against the published rules and returns accept, decline or hold with one reason per rule. It never
            changes a scientific score. A moderator can override either verdict here.
          </p>
          {queue?.reviews.length ? (
            <ul className="space-y-1">
              {queue.reviews.slice(0, 20).map((r) => (
                <li key={r.id} className="rounded-lg border border-line/70 bg-deep/40 px-3 py-2">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <VerdictBadge verdict={r.verdict} />
                        <Link href={`/?site=${r.slug}`} className="text-[11px] text-foam hover:text-aqua">
                          {r.slug}
                        </Link>
                        <span className="text-[9px] text-mist/50">{r.revision != null ? `rev ${r.revision}` : "not saved"}</span>
                      </div>
                      <div className="text-[9px] text-mist/55">
                        {r.editor ?? "anonymous"} · {r.createdAt.slice(0, 16).replace("T", " ")} · {r.review?.model ?? "unknown model"}
                      </div>
                      <div className="mt-1 text-[10px] leading-snug text-mist/75">{r.review?.summary ?? "No summary stored."}</div>
                    </div>
                    <div className="flex shrink-0 gap-1">
                      {r.verdict !== "accept" ? (
                        <button
                          type="button"
                          disabled={busy != null || !queue?.enabled}
                          title={queue?.enabled ? "Accept this edit despite the machine verdict" : "Needs PHYCOLENS_MODERATOR_KEY on the server"}
                          onClick={() => void actReview("accept-edit", r.id)}
                          className="rounded border border-aqua/50 bg-aqua/10 px-2 py-1 text-[10px] text-aqua disabled:opacity-40"
                        >
                          Accept
                        </button>
                      ) : null}
                      {r.verdict !== "decline" && r.revision != null ? (
                        <button
                          type="button"
                          disabled={busy != null || !queue?.enabled}
                          title={queue?.enabled ? "Take this edit down despite the machine verdict" : "Needs PHYCOLENS_MODERATOR_KEY on the server"}
                          onClick={() => void actReview("decline-edit", r.id)}
                          className="rounded border border-rose/50 bg-rose/10 px-2 py-1 text-[10px] text-rose disabled:opacity-40"
                        >
                          Decline
                        </button>
                      ) : null}
                    </div>
                  </div>
                  {r.review?.rules?.length ? (
                    <details className="mt-1">
                      <summary className="cursor-pointer text-[9px] uppercase tracking-wider text-mist/50">Rules and reasons</summary>
                      <ul className="mt-1 space-y-0.5">
                        {r.review.rules.map((rule) => (
                          <li key={rule.rule} className="text-[10px] leading-snug">
                            <span className={rule.pass === true ? "text-aqua" : rule.pass === false ? "text-rose" : "text-mist/50"}>
                              {rule.pass === true ? "pass" : rule.pass === false ? "fail" : "not scored"}
                            </span>{" "}
                            <span className="text-foam/90">{rule.title}</span> <span className="text-mist/60">— {rule.reason}</span>
                          </li>
                        ))}
                      </ul>
                    </details>
                  ) : null}
                  {r.review?.fallbackReason ? <div className="mt-1 text-[9px] text-amber/80">{r.review.fallbackReason}</div> : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[11px] text-mist/60">{emptyText("No machine reviews yet.")}</p>
          )}
        </section>

        <section className="mb-6">
          <h2 className="mb-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-mist">Recent revisions</h2>
          {queue?.recentEdits.length ? (
            <ul className="divide-y divide-line/60 overflow-hidden rounded-lg border border-line/70">
              {queue.recentEdits.slice(0, 20).map((e, i) => (
                <li key={`${e.slug}-${e.revision}-${i}`} className="flex items-start justify-between gap-2 bg-deep/30 px-3 py-2">
                  <div className="min-w-0">
                    <Link href={`/?site=${e.slug}`} className="text-[11px] text-foam hover:text-aqua">
                      {e.siteName || e.slug}
                    </Link>
                    <div className="text-[9px] text-mist/55">
                      rev {e.revision} · {e.editor} · {e.status}
                    </div>
                    <ReviewLine item={e.review} />
                  </div>
                  <div className="flex shrink-0 gap-1">
                    <button
                      type="button"
                      disabled={busy != null || !queue?.enabled}
                      title={queue?.enabled ? "Hide this revision" : "Needs PHYCOLENS_MODERATOR_KEY on the server"}
                      onClick={() => void act("hide-revision", e.slug, e.revision)}
                      className="rounded border border-line px-2 py-1 text-[10px] text-mist hover:border-rose/50 hover:text-rose disabled:opacity-40"
                    >
                      Hide rev
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[11px] text-mist/60">No revisions yet.</p>
          )}
        </section>

        <section>
          <h2 className="mb-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-mist">Action log</h2>
          {queue?.log.length ? (
            <ul className="space-y-1 text-[10px] text-mist/70">
              {queue.log.map((l, i) => (
                <li key={i} className="rounded border border-line/60 bg-deep/30 px-2 py-1">
                  <span className="text-foam">{l.action}</span> · {l.target} · {l.actor ?? "moderator"} · {l.created_at.slice(0, 16).replace("T", " ")}
                  {l.note ? <span className="text-mist/50"> · {l.note}</span> : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[11px] text-mist/60">No moderation actions recorded.</p>
          )}
        </section>
      </div>
    </main>
  );
}
