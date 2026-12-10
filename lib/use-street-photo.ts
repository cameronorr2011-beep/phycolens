"use client";

/**
 * One street-imagery lookup for a point, kept separate from every other read.
 *
 * A slow or failed provider can only change this one line in the panel. It
 * never blocks the species, the score or the record facts. The owner gets one
 * short sentence, never an HTTP code or a stack message.
 */
import { useEffect, useState } from "react";

export type StreetProvider = "kartaview" | "mapillary" | "google";

export interface StreetInfo {
  available: true;
  provider: StreetProvider;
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

export type StreetPhotoState =
  | { status: "loading" }
  | { status: "ready"; info: StreetInfo }
  | { status: "none" }
  | { status: "error" };

const PROVIDER_LABEL: Record<string, string> = {
  kartaview: "KartaView",
  mapillary: "Mapillary",
  google: "Google Street View",
};

export function streetProviderName(info: StreetInfo): string {
  return info.providerLabel ?? PROVIDER_LABEL[info.provider] ?? "Street photo";
}

/** Wait at most this long, then show the plain no-photo line. */
export const STREET_TIMEOUT_MS = 8000;

export function useStreetPhoto(lat: number, lon: number, enabled = true): StreetPhotoState {
  const [state, setState] = useState<StreetPhotoState>({ status: "loading" });

  useEffect(() => {
    if (!enabled) {
      setState({ status: "loading" });
      return;
    }
    let cancelled = false;
    setState({ status: "loading" });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), STREET_TIMEOUT_MS);

    void (async () => {
      try {
        const response = await fetch(`/api/streetimagery?lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        const body = await response.json().catch(() => null);
        if (cancelled) return;
        if (!response.ok) {
          setState({ status: "error" });
          return;
        }
        if (body && body.available) setState({ status: "ready", info: body as StreetInfo });
        else setState({ status: "none" });
      } catch {
        if (!cancelled) setState({ status: "error" });
      } finally {
        clearTimeout(timer);
      }
    })();

    return () => {
      cancelled = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, [lat, lon, enabled]);

  return state;
}
