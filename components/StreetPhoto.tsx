"use client";

import { useState } from "react";
import { STREET_NONE_TEXT } from "@/lib/occurrence-panel";
import { streetProviderName, useStreetPhoto, type StreetInfo, type StreetPhotoState } from "@/lib/use-street-photo";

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
 * first; Mapillary and Street View run only when their key works.
 *
 * The photo is always an optional extra. A missing photo, a slow provider or a
 * failed check leaves one short plain line: "No street-level photo here."
 * There is no error code and no stack message.
 *
 * `inline` is for the occurrence dot panel: no "checking" text, so the algae
 * facts show first and this line arrives later.
 */
export default function StreetPhoto({
  lat,
  lon,
  state: given,
  inline = false,
}: {
  lat: number;
  lon: number;
  /** A state the parent already read. When absent, this component reads it. */
  state?: StreetPhotoState;
  inline?: boolean;
}) {
  const own = useStreetPhoto(lat, lon, given == null);
  const state = given ?? own;
  const [open, setOpen] = useState(false);

  if (state.status === "ready") {
    return (
      <>
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="mt-1.5 w-full rounded-md border border-sky/40 bg-sky/10 px-2 py-1.5 text-[10px] text-sky hover:bg-sky/15"
        >
          Real street photo · {streetProviderName(state.info)} · {state.info.distanceM} m away
        </button>
        {open ? (
          <div className="fixed inset-0 z-[60] flex items-center justify-center bg-abyss/85 p-3" role="dialog" aria-label="Street-level photo">
            <div className="glass w-full max-w-2xl overflow-hidden rounded-xl">
              <div className="flex items-center justify-between gap-2 border-b border-line/70 px-3 py-2">
                <div className="min-w-0">
                  <div className="text-[11px] font-medium text-foam">
                    {streetProviderName(state.info)} · {state.info.distanceM} m from this point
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
    return <p className="mt-1.5 text-[9px] leading-snug text-mist/40">{STREET_NONE_TEXT}</p>;
  }

  return inline ? null : <p className="mt-1.5 text-[9px] text-mist/35">Checking for a street photo…</p>;
}
