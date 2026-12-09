"use client";

import { useEffect, useState } from "react";

type Provider = "kartaview" | "mapillary" | "google";

interface StreetInfo {
  available: true;
  provider: Provider;
  providerLabel?: string;
  imageUrl: string;
  capturedAt: string | null;
  dateIsCapture?: boolean;
  distanceM: number;
  attribution: string;
  licence: string;
  licenceGiven?: boolean;
  author?: string | null;
  note: string;
  radiusM?: number;
}

type State =
  | { status: "idle" | "loading" }
  | { status: "ready"; info: StreetInfo }
  | { status: "none"; reason: string; radiusM: number; notes: string[] }
  | { status: "error"; message: string };

const PROVIDER_LABEL: Record<string, string> = {
  kartaview: "KartaView",
  mapillary: "Mapillary",
  google: "Google Street View",
};

function providerName(info: StreetInfo): string {
  return info.providerLabel ?? PROVIDER_LABEL[info.provider] ?? "Street photo";
}

function dateLine(info: StreetInfo): string {
  if (!info.capturedAt) return "Capture date not given";
  const date = info.capturedAt.slice(0, 10);
  return info.dateIsCapture === false ? `Uploaded ${date}` : `Captured ${date}`;
}

function creditLine(info: StreetInfo): string {
  const author = info.author ?? "Author not given";
  return `${author} · ${info.licence}`;
}

/**
 * Offers a real street-level photo near the point. KartaView is keyless and
 * first; Mapillary and Street View run only when their key works. Without a
 * photo within 500 m it says so, names the distance searched, and the
 * terrain/imagery ground view stays exactly as it is. It never shows a photo
 * from another place.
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
        else
          setState({
            status: "none",
            reason: body.reason ?? "No street-level photo near this point.",
            radiusM: typeof body.radiusM === "number" ? body.radiusM : 500,
            notes: Array.isArray(body.notes) ? body.notes : [],
          });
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
          className="mt-1.5 w-full rounded-md border border-sky/40 bg-sky/10 px-2 py-1.5 text-[10px] text-sky hover:bg-sky/15"
        >
          Real street photo · {providerName(state.info)} · {state.info.distanceM} m away
        </button>
        {open ? (
          <div className="fixed inset-0 z-[60] flex items-center justify-center bg-abyss/85 p-3" role="dialog" aria-label="Street-level photo">
            <div className="glass w-full max-w-2xl overflow-hidden rounded-xl">
              <div className="flex items-center justify-between gap-2 border-b border-line/70 px-3 py-2">
                <div className="min-w-0">
                  <div className="text-[11px] font-medium text-foam">
                    {providerName(state.info)} · {state.info.distanceM} m from this point
                  </div>
                  <div className="truncate text-[9px] text-mist/60" title={`${dateLine(state.info)} · ${creditLine(state.info)}`}>
                    {dateLine(state.info)} · {creditLine(state.info)}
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
    const title =
      state.status === "none" ? [state.reason, ...state.notes].join(" ") : `Street photo check failed: ${state.message}.`;
    const text =
      state.status === "none"
        ? `Street photo: none within ${state.radiusM} m · the ground view is the tiles.`
        : "Street photo: check failed · the ground view is the tiles.";
    return (
      <p className="mt-1.5 text-[9px] leading-snug text-mist/40" title={title}>
        {text}
      </p>
    );
  }

  return <p className="mt-1.5 text-[9px] text-mist/35">Checking for a street photo…</p>;
}
