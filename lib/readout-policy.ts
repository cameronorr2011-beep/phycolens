/**
 * Which readout the server may produce for one click.
 *
 * AI mode is a client switch, but the rule that stops a model call lives here
 * on the server. The client sends `ai=0` when the switch is off; the route then
 * returns the deterministic template and never reaches Groq. `text=0` keeps its
 * old meaning: no readout at all.
 *
 * This file has no imports so the unit test can run it directly with Node.
 */

export type ReadoutMode = "model" | "template" | "none";

export interface ReadoutPlan {
  /** True only when the caller asked for a model readout. */
  callModel: boolean;
  /** True when a readout (model or template) goes in the response. */
  includeReadout: boolean;
  /** Why the template is used, for the panel line. Null for a model call. */
  cause: "ai-off" | "no-key" | "call-failed" | "rate-limited" | null;
}

/** Read `text` and `ai` query values into one mode. `text=0` wins over `ai`. */
export function readoutMode(text: string | null, ai: string | null): ReadoutMode {
  if (text === "0") return "none";
  if (ai === "0") return "template";
  return "model";
}

export function readoutPlan(mode: ReadoutMode): ReadoutPlan {
  if (mode === "none") return { callModel: false, includeReadout: false, cause: null };
  if (mode === "template") return { callModel: false, includeReadout: true, cause: "ai-off" };
  return { callModel: true, includeReadout: true, cause: null };
}
