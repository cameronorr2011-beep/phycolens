"use client";

/**
 * The click-to-prediction wiring, kept out of MapApp.
 *
 * MapApp is the largest file in the app, so the whole feature lives here: this
 * hook owns the /api/predict call, the loading and error states, the open flag
 * and the panel element. Wiring it into the map is four lines — import, call,
 * call `at` from the map click handler, render `panel`.
 */
import { useCallback, useRef, useState } from "react";
import PredictPanel, { type PredictUiState } from "./PredictPanel";
import type { Prediction } from "@/lib/predict/types";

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
      setState({ state: "ready", lat, lon, body });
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
