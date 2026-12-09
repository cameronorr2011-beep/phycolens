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
}

/**
 * Read the static index once and keep the drawn part in step with the camera.
 *
 * The file is one fetch for the whole page load, so it is not refetched on
 * every move. A missing or broken file leaves the map alone: no dots and no
 * country line, rather than an error.
 */
export function useOccurrenceLayer(cam: { lat: number; lon: number; zoom: number }): OccurrenceLayer {
  const [index, setIndex] = useState<OccurrenceIndex | null>(null);
  const [viewport, setViewport] = useState({ w: 1200, h: 800 });

  useEffect(() => {
    let cancelled = false;
    fetch("/occurrence-index.json")
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (!cancelled && json?.cells) setIndex(json as OccurrenceIndex);
      })
      .catch(() => {
        /* The map still works without the dots. */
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

  return { grid, country, totals };
}
