"use client";

/**
 * The click-to-prediction wiring, kept out of MapApp.
 *
 * MapApp is the largest file in the app, so the whole feature lives here: this
 * hook owns the /api/predict call, the follow-up /api/bloom call, the loading
 * and error states, the open flag and the panel element. Wiring it into the map
 * is four lines — import, call, call `at` from the map click handler, render
 * `panel`.
 *
 * The two reads are separate because the platform allows 18 subrequests per
 * Worker invocation: the habitat score and the bloom read each fit on their own,
 * but together on a cold click they do not. The score shows first and the BLOOM
 * NOW block fills in when its route answers.
 */
import { useCallback, useRef, useState } from "react";
import PredictPanel, { type PredictUiState } from "./PredictPanel";
import { skippedBloom } from "@/lib/predict/bloom-view";
import { readBloomHistory } from "@/lib/bloom-history";
import type { Prediction, SourceSection } from "@/lib/predict/types";

export interface PredictionClickOptions {
  /** Move the map to a point: the "Fly here" button and the water jump link. */
  onFlyTo?: (lat: number, lon: number) => void;
  /**
   * The AI mode switch. When false the request carries `ai=0`, so the server
   * returns the deterministic template and makes no Groq call.
   */
  aiMode?: boolean;
}

export interface PredictionClick {
  state: PredictUiState;
  open: boolean;
  /** Run the prediction for one click and open the panel. */
  at: (lat: number, lon: number) => Promise<void>;
  close: () => void;
  /** The panel element, or null when it is closed. Render it in a panel slot. */
  panel: React.ReactElement | null;
}

export function usePredictionClick(options: PredictionClickOptions = {}): PredictionClick {
  const [state, setState] = useState<PredictUiState>({ state: "idle" });
  const [open, setOpen] = useState(false);
  const runs = useRef(0);

  const onFlyTo = options.onFlyTo;
  const aiMode = options.aiMode ?? false;

  const at = useCallback(async (lat: number, lon: number) => {
    const run = runs.current + 1;
    runs.current = run;
    setOpen(true);
    setState({ state: "loading", lat, lon });

    try {
      const response = await fetch(`/api/predict?lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}&ai=${aiMode ? "1" : "0"}`, {
        headers: { accept: "application/json" },
      });
      if (!response.ok) throw new Error(`/api/predict answered HTTP ${response.status}`);
      const body = (await response.json()) as Prediction | { ok: false; error?: string };
      if (run !== runs.current) return;
      if (body.ok === false) throw new Error(body.error ?? "the route returned no prediction");

      const prediction = body;
      const dry = prediction.water.status !== "on-water";
      setState({
        state: "ready",
        lat,
        lon,
        body: prediction,
        bloom: dry
          ? skippedBloom(
              prediction.water.status === "near-water"
                ? "The click is on land; the score is for the nearest water, and its bloom status is not read at this point."
                : prediction.water.status === "no-water"
                  ? "The click is on dry land with no water within 10 km, so there is no water body to check for a bloom."
                  : "The water checks did not complete, so there is no confirmed water body to check for a bloom.",
            )
          : null,
        bloomError: null,
        sources: null,
        sourcesError: null,
        history: null,
        historyError: null,
        historyStage: null,
      });

      // The three keyless sources run in their own Worker invocation, so a
      // slow or dead one can never delay or break the score. On water they read
      // the click, or the nearest wet pixel; on dry land they return three
      // "not read" checks without an upstream call.
      const sourcePoint =
        prediction.water.status === "on-water"
          ? { lat, lon }
          : prediction.water.status === "near-water" && prediction.water.nearest
            ? { lat: prediction.water.nearest.lat, lon: prediction.water.nearest.lon }
            : null;
      const sourceQuery = sourcePoint
        ? `lat=${sourcePoint.lat.toFixed(4)}&lon=${sourcePoint.lon.toFixed(4)}&wet=1`
        : `lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}&wet=0&reason=${encodeURIComponent(
            prediction.water.status === "no-water"
              ? "the click is dry land, so there is no water body to sample"
              : "the water check did not complete, so there is no confirmed water body to sample",
          )}`;
      void (async () => {
        try {
          const sourcesRes = await fetch(`/api/sources?${sourceQuery}`, {
            headers: { accept: "application/json" },
            signal: AbortSignal.timeout(9000),
          });
          if (!sourcesRes.ok) throw new Error(`/api/sources answered HTTP ${sourcesRes.status}`);
          const sources = (await sourcesRes.json()) as SourceSection;
          if (run !== runs.current) return;
          setState((previous) =>
            previous.state === "ready" && run === runs.current ? { ...previous, sources, sourcesError: null } : previous,
          );
        } catch (error) {
          if (run !== runs.current) return;
          const message =
            (error as Error).name === "TimeoutError" ? "no answer within 9 s" : (error as Error).message;
          setState((previous) =>
            previous.state === "ready" && run === runs.current
              ? { ...previous, sourcesError: message }
              : previous,
          );
        }
      })();

      if (dry) return;

      // BLOOM HISTORY runs beside BLOOM NOW: it asks the month route once per
      // month for the last 24 months, adds the answers up, and caches the result
      // in this browser for a day. Numbers first; the words come last.
      void readBloomHistory({
        lat,
        lon,
        ai: aiMode,
        onProgress: (detail) => {
          if (run !== runs.current) return;
          setState((previous) =>
            previous.state === "ready" && run === runs.current ? { ...previous, historyStage: detail } : previous,
          );
        },
      })
        .then((history) => {
          if (run !== runs.current) return;
          setState((previous) =>
            previous.state === "ready" && run === runs.current
              ? { ...previous, history, historyStage: null, historyError: null }
              : previous,
          );
        })
        .catch((error) => {
          if (run !== runs.current) return;
          setState((previous) =>
            previous.state === "ready" && run === runs.current
              ? { ...previous, historyStage: null, historyError: (error as Error).message }
              : previous,
          );
        });

      try {
        const bloomRes = await fetch(`/api/bloom?lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}`, {
          headers: { accept: "application/json" },
        });
        if (!bloomRes.ok) throw new Error(`/api/bloom answered HTTP ${bloomRes.status}`);
        const bloom = await bloomRes.json();
        if (run !== runs.current) return;
        if (bloom?.ok === false) throw new Error(bloom.error ?? "the bloom route returned no status");
        setState((previous) =>
          previous.state === "ready" && run === runs.current ? { ...previous, bloom, bloomError: null } : previous,
        );

        // The trend is a third invocation: current scene and earlier scene in
        // one Worker request passes the subrequest cap on a cold click.
        if (bloom.status === "measured" && bloom.scene?.date && bloom.ndci != null) {
          try {
            const trendRes = await fetch(
              `/api/bloom?lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}&trend=${bloom.scene.date}&ndci=${bloom.ndci}`,
              { headers: { accept: "application/json" } },
            );
            const trend = trendRes.ok ? await trendRes.json() : null;
            if (run !== runs.current) return;
            setState((previous) =>
              previous.state === "ready" && previous.bloom && run === runs.current
                ? {
                    ...previous,
                    bloom: {
                      ...previous.bloom,
                      trend: trend?.trend ?? previous.bloom.trend,
                      notes: [...previous.bloom.notes, ...(Array.isArray(trend?.notes) ? trend.notes : [])],
                    },
                  }
                : previous,
            );
          } catch {
            // The current band still stands; the trend line says it was not read.
          }
        }
      } catch (error) {
        if (run !== runs.current) return;
        setState((previous) =>
          previous.state === "ready" && run === runs.current
            ? { ...previous, bloomError: (error as Error).message }
            : previous,
        );
      }
    } catch (error) {
      if (run !== runs.current) return;
      // A failed lookup is a failed lookup, never a finding about the point.
      setState({ state: "error", lat, lon, message: (error as Error).message });
    }
  }, [aiMode]);

  const close = useCallback(() => setOpen(false), []);

  const fly = useCallback(
    (lat: number, lon: number) => {
      setOpen(false);
      onFlyTo?.(lat, lon);
    },
    [onFlyTo],
  );

  const panel = open ? (
    <PredictPanel state={state} onClose={close} onFly={fly} onJump={(lat, lon) => onFlyTo?.(lat, lon)} />
  ) : null;

  return { state, open, at, close, panel };
}
