"use client";

import { useRef, useState } from "react";

export interface SearchResult {
  id: number;
  name: string;
  displayName: string;
  lat: number;
  lon: number;
  category: string;
  type: string;
  bbox: [number, number, number, number] | null;
  geojson?: { type: "Polygon" | "MultiPolygon"; coordinates: number[][][] | number[][][][] } | null;
}

/**
 * Submit-only place search. Nominatim asks for no autocomplete and at most one
 * request per second, so this fires on Enter, not on each keystroke.
 */
export default function SearchBox({
  onPick,
  autoFocus = false,
}: {
  onPick: (result: SearchResult) => void;
  autoFocus?: boolean;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResult[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setError("Type at least two characters.");
      return;
    }
    controller.current?.abort();
    const next = new AbortController();
    controller.current = next;
    setLoading(true);
    setError(null);
    setResults(null);
    try {
      const response = await fetch(`/api/geocode?q=${encodeURIComponent(trimmed)}`, {
        signal: next.signal,
        cache: "no-store",
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Place search failed");
      setResults((data.results ?? []) as SearchResult[]);
    } catch (err) {
      if ((err as Error).name === "AbortError") return;
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="relative">
      <form onSubmit={submit} className="flex items-center gap-1">
        <div className="relative min-w-0 flex-1">
          <span className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-[11px] text-mist/50">⌕</span>
          <input
            value={query}
            autoFocus={autoFocus}
            onChange={(event) => {
              setQuery(event.target.value);
              if (results) setResults(null);
            }}
            placeholder="Search a lake, town or place"
            aria-label="Search a place"
            className="w-full rounded-md border border-line bg-deep/70 py-1.5 pl-6 pr-2 text-[11px] text-foam placeholder:text-mist/40 focus:border-aqua/60 focus:outline-none"
          />
        </div>
        <button
          type="submit"
          disabled={loading}
          className="shrink-0 rounded-md border border-line bg-deep/70 px-2 py-1.5 text-[10px] text-mist transition hover:border-aqua/50 hover:text-foam disabled:opacity-50"
        >
          {loading ? "…" : "Go"}
        </button>
      </form>

      {error ? <p className="mt-1 text-[10px] leading-snug text-rose/80">{error}</p> : null}

      {results ? (
        <div className="absolute left-0 right-0 top-[calc(100%+4px)] z-50 max-h-72 overflow-y-auto rounded-lg border border-line-bright bg-panel/98 p-1 shadow-2xl backdrop-blur-xl">
          {results.length === 0 ? (
            <p className="px-2 py-2 text-[10px] text-mist/60">No place matched. Try a longer name or a nearby town.</p>
          ) : (
            results.map((result) => (
              <button
                key={result.id}
                type="button"
                onClick={() => {
                  onPick(result);
                  setResults(null);
                  setQuery("");
                }}
                className="block w-full rounded px-2 py-1.5 text-left transition hover:bg-line/40"
              >
                <span className="block truncate text-[11px] text-foam">{result.name}</span>
                <span className="block truncate text-[9px] text-mist/55">
                  {result.displayName} · {result.type || result.category}
                </span>
              </button>
            ))
          )}
          <p className="px-2 py-1 text-[8px] text-mist/35">Search by OpenStreetMap Nominatim · ODbL · submit-only</p>
        </div>
      ) : null}
    </div>
  );
}
