/**
 * The temperature preference curve used by the point score and the
 * environmental heatmap. It has no hard cold cut-off: cold water is not
 * sterile, so the curve keeps a floor rather than removing a genus.
 */
import { clamp } from "@/lib/geo";

export function temperatureSuitability(tempC: number): number {
  if (tempC >= 12 && tempC <= 26) return 1;
  if (tempC > 26) return clamp(1 - (tempC - 26) / 14, 0.35, 1);
  if (tempC >= 6) return 0.85 + (tempC - 6) * 0.025;
  if (tempC >= 0) return 0.7 + tempC * 0.025;
  if (tempC >= -5) return 0.6 + (tempC + 5) * 0.02;
  return clamp(0.5 + (tempC + 5) * 0.005, 0.35, 0.6);
}
