"use client";

import { useState } from "react";

type State =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; text: string; source: "groq" | "template"; model: string | null }
  | { status: "error"; message: string };

/**
 * Asks /api/explain for a written summary of facts that are already on screen.
 * The numbers stay exactly as rendered; this only adds words. A failure shows
 * the error and leaves the page as it was.
 */
export default function PlainWords({
  kind,
  gbifKey,
  label = "Write a plain-words summary",
}: {
  kind: "methodology" | "evidence" | "species";
  gbifKey?: string;
  label?: string;
}) {
  const [state, setState] = useState<State>({ status: "idle" });

  const run = async () => {
    setState({ status: "loading" });
    try {
      const query = `/api/explain?kind=${kind}${gbifKey ? `&key=${encodeURIComponent(gbifKey)}` : ""}`;
      const response = await fetch(query, { cache: "no-store" });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || `Explain returned HTTP ${response.status}`);
      setState({ status: "ready", text: body.text, source: body.source, model: body.model ?? null });
    } catch (error) {
      setState({ status: "error", message: (error as Error).message });
    }
  };

  return (
    <div className="rounded-lg border border-sky/25 bg-sky/5 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[9px] uppercase tracking-[0.16em] text-sky/80">Plain words</span>
        <button
          type="button"
          onClick={() => void run()}
          disabled={state.status === "loading"}
          className="ml-auto rounded-md border border-sky/40 bg-sky/10 px-2.5 py-1 text-[10px] text-sky hover:bg-sky/15 disabled:opacity-50"
        >
          {state.status === "loading" ? "Writing…" : label}
        </button>
      </div>
      {state.status === "ready" ? (
        <>
          <p className="mt-2 text-[11px] leading-relaxed text-foam/90">{state.text}</p>
          <p className="mt-1 text-[9px] text-mist/45">
            {state.source === "groq" ? `Written by Groq (${state.model}). ` : "Template text: no Groq key is set. "}
            Words only; every number on this page is computed in code.
          </p>
        </>
      ) : null}
      {state.status === "error" ? (
        <p className="mt-2 text-[10px] text-amber-200/80">Could not write the summary: {state.message}. The page is unchanged.</p>
      ) : null}
    </div>
  );
}
