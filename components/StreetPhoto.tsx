"use client";

import { useEffect, useState } from "react";

interface StreetInfo {
  available: true;
  provider: "mapillary" | "google";
  imageUrl: string;
  capturedAt: string | null;
  distanceM: number;
  attribution: string;
  licence: string;
  note: string;
}

type State =
  | { status: "idle" | "loading" }
  | { status: "ready"; info: StreetInfo }
  | { status: "none"; reason: string }
  | { status: "error"; message: string };

/**
 * Offers a real street-level photo when a Street View or Mapillary key is set
 * and the provider has coverage within 60 m. Without coverage it says so and
 * the terrain/imagery ground view stays exactly as it is.
 */
export default function StreetPhoto({ lat, lon }: { lat: number; lon: number }) {
  const [state, setState] = useState<State>({ status: "idle" });
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setOpen(false);
    setState({ status: "loading" });
    const load = async () => {
      try {
        const response = await fetch(`/api/streetimagery?lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}`, { cache: "no-store" });
        const body = await response.json();
        if (cancelled) return;
        if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
        if (body.available) setState({ status: "ready", info: body as StreetInfo });
        else setState({ status: "none", reason: body.reason ?? "No street-level photo here." });
      } catch (error) {
        if (!cancelled) setState({ status: "error", message: (error as Error).message });
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [lat, lon]);

  if (state.status === "ready") {
    return (
      <>
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="mt-1.5 w-full rounded-md border border-sky/40 bg-sky/10 px-2 py-1.5 text-left text-[10px] text-sky hover:bg-sky/15"
        >
          <span className="block">
            Real street photo · {state.info.provider === "google" ? "Street View" : "Mapillary"} · {state.info.distanceM} m away
          </span>
          <span className="block text-[8px] text-mist/60">
            {state.info.capturedAt ? `Captured ${state.info.capturedAt.slice(0, 10)} · ` : "Date not given · "}
            {state.info.attribution} · {state.info.licence}
          </span>
        </button>
        {open ? (
          <div className="fixed inset-0 z-[60] flex items-center justify-center bg-abyss/85 p-3" role="dialog" aria-label="Street-level photo">
            <div className="glass w-full max-w-2xl overflow-hidden rounded-xl">
              <div className="flex items-center justify-between gap-2 border-b border-line/70 px-3 py-2">
                <div className="min-w-0">
                  <div className="text-[11px] font-medium text-foam">
                    {state.info.provider === "google" ? "Google Street View" : "Mapillary"} · {state.info.distanceM} m from this point
                  </div>
                  <div className="truncate text-[9px] text-mist/60">
                    {state.info.capturedAt ? `Captured ${state.info.capturedAt.slice(0, 10)} · ` : ""}
                    {state.info.attribution} · {state.info.licence}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  className="shrink-0 rounded px-2 py-1 text-[11px] text-mist hover:bg-line/40 hover:text-foam"
                >
                  Close
                </button>
              </div>
              {/* The provider image is not next/image: it is a dated still, not an optimised asset. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={state.info.imageUrl} alt="Street-level photo near the standing point" className="max-h-[70vh] w-full object-contain bg-black" />
              <p className="px-3 py-2 text-[9px] leading-snug text-mist/60">{state.info.note}</p>
            </div>
          </div>
        ) : null}
      </>
    );
  }

  if (state.status === "none" || state.status === "error") {
    const full = state.status === "none" ? state.reason : `Street photo check failed: ${state.message}.`;
    const reason = full.length > 190 ? `${full.slice(0, 187).trimEnd()}…` : full;
    return (
      <p className="mt-1.5 text-[9px] leading-snug text-mist/50" title={full}>
        Street photo: none here — {reason} The tile ground view is the view.
      </p>
    );
  }

  return <p className="mt-1.5 text-[9px] text-mist/35">Checking for a street photo…</p>;
}
