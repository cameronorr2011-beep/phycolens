"use client";

import { useRef, useState } from "react";
import type { PlaceHit } from "@/lib/place-search-core";

/**
 * Address, place or ZIP search for the map screen.
 *
 * Submit-only by design: Nominatim's usage policy forbids an autocomplete
 * stream, so nothing is requested while the reader types. Enter or the Search
 * button asks once; the route caches the answer for ten minutes.
 *
 * Phone first: a 44 px field, a 16 px text size so iOS does not zoom on focus,
 * a clear button inside the field, and a Search button that is never under the
 * map's zoom control (the caller leaves that corner free).
 *
 * A miss and a failed lookup are different sentences. Neither moves the map.
 */
export default function PlaceSearchBox({
  onPlace,
  autoFocus = false,
}: {
  onPlace: (place: PlaceHit) => void;
  autoFocus?: boolean;
}) {
  const [query, setQuery] = useState("");
  const [others, setOthers] = useState<PlaceHit[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);

  const choose = (place: PlaceHit, rest: PlaceHit[]) => {
    setNote(place.centreNote ?? `Showing ${place.label}. The score is for this point.`);
    setError(null);
    setOthers(rest.length ? rest.slice(0, 4) : null);
    onPlace(place);
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setError("Type at least two characters: a street address, a place or a ZIP.");
      setOthers(null);
      return;
    }
    controller.current?.abort();
    const next = new AbortController();
    controller.current = next;
    setLoading(true);
    setError(null);
    setNote(null);
    setOthers(null);
    try {
      const response = await fetch(`/api/place-search?q=${encodeURIComponent(trimmed)}`, {
        signal: next.signal,
        headers: { accept: "application/json" },
        cache: "no-store",
      });
      const body = (await response.json()) as { hits?: PlaceHit[]; error?: string };
      if (!response.ok) throw new Error(body.error || `The place lookup returned HTTP ${response.status}.`);
      const hits = Array.isArray(body.hits) ? body.hits : [];
      if (!hits.length) {
        setError(`No place matched “${trimmed}”. Check the spelling, or add a town and state.`);
        return;
      }
      choose(hits[0], hits.slice(1));
    } catch (err) {
      if ((err as Error).name === "AbortError") return;
      const message = (err as Error).message || "no answer";
      setError(
        /failed to fetch|networkerror|load failed/i.test(message)
          ? "The place lookup needs a network connection and it failed. The map did not move."
          : `${message} The map did not move.`,
      );
    } finally {
      setLoading(false);
    }
  };

  const clear = () => {
    controller.current?.abort();
    setQuery("");
    setOthers(null);
    setError(null);
    setNote(null);
    setLoading(false);
  };

  return (
    <div className="relative min-w-0">
      <form onSubmit={submit} className="flex items-stretch gap-1.5" role="search">
        <div className="relative min-w-0 flex-1">
          <span aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[13px] text-mist/50">
            ⌕
          </span>
          <input
            value={query}
            autoFocus={autoFocus}
            onChange={(event) => {
              setQuery(event.target.value);
              setError(null);
              setNote(null);
              setOthers(null);
            }}
            type="text"
            inputMode="search"
            enterKeyHint="search"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            aria-label="Search a street address, place or ZIP code"
            placeholder="Address, place or ZIP"
            className="h-11 w-full rounded-lg border border-line bg-deep/80 pl-8 pr-10 text-base text-foam placeholder:text-mist/40 focus:border-aqua/60 focus:outline-none sm:h-9 sm:text-[12px]"
          />
          {query ? (
            <button
              type="button"
              onClick={clear}
              aria-label="Clear the search"
              className="absolute right-0.5 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-md text-[13px] text-mist/70 hover:bg-line/40 hover:text-foam"
            >
              ✕
            </button>
          ) : null}
        </div>
        <button
          type="submit"
          disabled={loading}
          aria-label="Search for this place"
          className="h-11 shrink-0 rounded-lg border border-aqua/50 bg-aqua/15 px-3 text-[12px] font-semibold text-aqua transition hover:bg-aqua/25 disabled:opacity-50 sm:h-9"
        >
          {loading ? "…" : "Search"}
        </button>
      </form>

      {loading ? (
        <p role="status" className="mt-1 text-[10px] leading-snug text-mist/70">
          Looking up the place…
        </p>
      ) : null}

      {error ? (
        <p role="alert" className="mt-1 text-[10px] leading-snug text-rose/90">
          {error}
        </p>
      ) : null}

      {note ? (
        <p role="status" className="mt-1 text-[10px] leading-snug text-mist/70">
          {note}
        </p>
      ) : null}

      {others ? (
        <div className="absolute left-0 right-0 top-[calc(100%+4px)] z-50 max-h-64 overflow-y-auto rounded-lg border border-line-bright bg-panel/98 p-1 shadow-2xl backdrop-blur-xl">
          <p className="px-2 py-1 text-[9px] uppercase tracking-[0.14em] text-mist/50">Other matches</p>
          {others.map((place) => (
            <button
              key={`${place.source}-${place.lat}-${place.lon}-${place.label}`}
              type="button"
              onClick={() => choose(place, others.filter((row) => row !== place))}
              className="block w-full rounded px-2 py-2 text-left transition hover:bg-line/40"
            >
              <span className="block truncate text-[11px] text-foam">{place.label}</span>
              <span className="block truncate text-[9px] text-mist/55">{place.detail}</span>
            </button>
          ))}
          <p className="px-2 py-1 text-[8px] text-mist/35">
            Addresses and places by OpenStreetMap Nominatim · ODbL · ZIP centres by Zippopotam.us
          </p>
        </div>
      ) : null}
    </div>
  );
}
