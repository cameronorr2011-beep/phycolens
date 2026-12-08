"use client";

import { useEffect, useState } from "react";
import Link from "next/link";

interface Queue {
  enabled: boolean;
  hidden: { slug: string; name: string; updatedAt: string }[];
  unreviewed: { slug: string; name: string; updatedAt: string }[];
  recentEdits: { slug: string; siteName: string; revision: number; editor: string; summary: string | null; createdAt: string; status: string }[];
}

export default function CommunityPage() {
  const [queue, setQueue] = useState<Queue | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/moderation", { cache: "no-store" })
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Could not load community activity");
        setQueue(data as Queue);
      })
      .catch((err) => setError(err instanceof Error ? err.message : "Could not load community activity"));
  }, []);

  return (
    <main className="min-h-dvh bg-abyss">
      <div className="mx-auto max-w-3xl px-4 py-8 md:px-6">
        <div className="mb-6 flex items-start justify-between gap-3">
          <div>
            <div className="text-[10px] uppercase tracking-[0.2em] text-sky">PhycoLens community</div>
            <h1 className="text-2xl font-semibold tracking-tight text-foam">Who changed what</h1>
            <p className="mt-1 text-[12px] leading-relaxed text-mist/70">
              Every page is editable, every save is a revision, and every revision can be diffed or restored. No account is required — the editor name you
              type is what appears in the history.
            </p>
          </div>
          <Link href="/" className="shrink-0 rounded-lg border border-line px-3 py-1.5 text-[11px] text-mist hover:border-aqua/50 hover:text-foam">
            ← Map
          </Link>
        </div>

        {error ? <div className="mb-4 rounded border border-rose/40 bg-rose/10 px-3 py-2 text-[11px] text-rose">{error}</div> : null}

        <section className="mb-6">
          <h2 className="mb-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-mist">Community-added sites</h2>
          {!queue ? (
            <p className="text-[11px] text-mist/60">Loading…</p>
          ) : queue.unreviewed.length ? (
            <ul className="space-y-1">
              {queue.unreviewed.map((s) => (
                <li key={s.slug} className="flex items-center justify-between gap-2 rounded-lg border border-line/70 bg-deep/40 px-3 py-2">
                  <Link href={`/?site=${s.slug}`} className="min-w-0 flex-1 truncate text-[11px] text-foam hover:text-aqua">
                    {s.name}
                  </Link>
                  <span className="shrink-0 rounded border border-rose/40 bg-rose/10 px-1.5 py-0.5 text-[9px] uppercase tracking-wider text-rose">unreviewed</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[11px] leading-relaxed text-mist/60">
              No unreviewed community sites yet. Use “Add site” on the map to contribute a remote or overlooked habitat. Community sites start with low
              model confidence until records or independent raters corroborate them.
            </p>
          )}
        </section>

        <section className="mb-6">
          <h2 className="mb-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-mist">Recent edits</h2>
          {queue?.recentEdits.length ? (
            <ul className="divide-y divide-line/60 overflow-hidden rounded-lg border border-line/70">
              {queue.recentEdits.map((e, i) => (
                <li key={`${e.slug}-${e.revision}-${i}`} className="flex items-start justify-between gap-2 bg-deep/30 px-3 py-2">
                  <div className="min-w-0">
                    <Link href={`/?site=${e.slug}`} className="text-[11px] text-foam hover:text-aqua">
                      {e.siteName || e.slug}
                    </Link>
                    <div className="text-[10px] text-mist/60">
                      rev {e.revision} · {e.summary ?? "no summary"}
                      {e.status === "hidden" ? <span className="ml-1 text-rose">hidden</span> : null}
                    </div>
                  </div>
                  <div className="shrink-0 text-right text-[9px] text-mist/50">
                    <div>{e.editor}</div>
                    <div>{e.createdAt.replace("T", " ").slice(0, 16)}</div>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[11px] text-mist/60">No edits recorded yet.</p>
          )}
        </section>

        <section className="rounded-lg border border-line/70 bg-deep/30 p-3 text-[11px] leading-relaxed text-mist/70">
          <div className="mb-1 font-medium text-foam">How editing works</div>
          Open any site, choose Edit site, and save. Your save becomes a new revision with a required diff view; older revisions stay available and can be
          restored without deleting anything. Moderators can hide a site or a single revision, which is logged publicly. The moderation key is a server secret
          — see the moderation page for how it is configured.
        </section>
      </div>
    </main>
  );
}
