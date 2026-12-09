"use client";

import { useEffect, useMemo, useState } from "react";
import { countryAt, viewportGrid, type OccurrenceGridFeatureCollection, type OccurrenceIndex } from "@/lib/occurrence-index";

export interface OccurrenceLayer {
  /** Cells inside the current view, or null before the index arrives. */
  grid: OccurrenceGridFeatureCollection | null;
  /** Country whose box holds the map centre. */
  country: { code: string; name: string } | null;
  /** GBIF totals for that whole country, as the country table holds them. */
  totals: { records: number; withCoordinates: number } | null;
  /** Set when the index file could not be read, so the map can say so. */
  error: string | null;
}

/**
 * Read the static index once and keep the drawn part in step with the camera.
 *
 * The file is one fetch for the whole page load, so it is not refetched on
 * every move. A missing or broken file is reported, not hidden: the map then
 * draws no dots and the country line says why.
 */
export function useOccurrenceLayer(cam: { lat: number; lon: number; zoom: number }): OccurrenceLayer {
  const [index, setIndex] = useState<OccurrenceIndex | null>(null);
  const [viewport, setViewport] = useState({ w: 1200, h: 800 });
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/occurrence-index.json")
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((json) => {
        if (cancelled) return;
        if (!json?.cells?.length) throw new Error("no cells");
        setIndex(json as OccurrenceIndex);
        setError(null);
      })
      .catch(() => {
        // Say it out loud: a missing index means no dots and no country
        // totals, and a silent blank map would look like empty water.
        if (!cancelled) setError("The GBIF occurrence index could not be loaded, so no dots and no country totals are shown.");
      });
    const measure = () => setViewport({ w: window.innerWidth, h: window.innerHeight });
    measure();
    window.addEventListener("resize", measure);
    return () => {
      cancelled = true;
      window.removeEventListener("resize", measure);
    };
  }, []);

  const country = useMemo(
    () => (index ? countryAt(index, cam.lat, cam.lon) : null),
    [index, cam.lat, cam.lon],
  );

  // Records without coordinates count in this total and never make a dot, so
  // the two numbers can differ honestly.
  const totals = useMemo(
    () => (index && country ? index.countries.find((c) => c.code === country.code) ?? null : null),
    [index, country],
  );

  const grid = useMemo(
    () => (index ? viewportGrid(index, cam, viewport.w, viewport.h) : null),
    [index, cam, viewport],
  );

  return { grid, country, totals, error };
}
