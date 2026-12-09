/**
 * Groq writes words. It never writes a number that matters.
 *
 * Every score in this app is computed in lib/predict and lib/scoring from real
 * inputs. This module turns facts that are already final into short prose. If
 * no key is set, or the call fails, or the answer is empty, every caller falls
 * back to its deterministic template text. The map and the scores never depend
 * on this module.
 *
 * The default model name lives once, in config/edit-review.mjs, so the readout
 * writer and the edit reviewer always use the same model. Override it with
 * GROQ_MODEL.
 */

import { DEFAULT_GROQ_MODEL } from "@/config/edit-review.mjs";

export const GROQ_MODEL = process.env.GROQ_MODEL?.trim() || DEFAULT_GROQ_MODEL;

const ENDPOINT = "https://api.groq.com/openai/v1/chat/completions";

/**
 * GROQ_API_KEY is the conventional name and GROQ is the short name used by
 * this project. Freebuff also writes the saved project secret as `phycolens`,
 * so read that too. Never expose the value.
 */
export function groqKey(): string | null {
  const key =
    process.env.GROQ_API_KEY?.trim() ||
    process.env.GROQ?.trim() ||
    process.env.PHYCOLENS_GROQ_KEY?.trim() ||
    process.env.phycolens?.trim();
  return key ? key : null;
}

export function groqEnabled(): boolean {
  return groqKey() != null;
}

export interface GroqTextRequest {
  system: string;
  user: string;
  maxTokens?: number;
  temperature?: number;
  /** Ask for one JSON object. The caller still validates every field. */
  json?: boolean;
}

export async function groqText(request: GroqTextRequest): Promise<string | null> {
  const key = groqKey();
  if (!key) return null;
  try {
    const response = await fetch(ENDPOINT, {
      method: "POST",
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: GROQ_MODEL,
        ...(request.json ? { response_format: { type: "json_object" } } : {}),
        // gpt-oss is a reasoning model. Low effort keeps one short readout fast
        // and stops the answer from spending its token budget on reasoning.
        reasoning_effort: "low",
        temperature: request.temperature ?? 0.3,
        max_tokens: request.maxTokens ?? 420,
        messages: [
          { role: "system", content: request.system },
          { role: "user", content: request.user },
        ],
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) return null;
    const data = (await response.json()) as {
      choices?: { message?: { content?: string | null } }[];
    };
    const text = data.choices?.[0]?.message?.content;
    if (typeof text !== "string") return null;
    const trimmed = text.trim();
    return trimmed.length ? trimmed.slice(0, 1800) : null;
  } catch {
    return null;
  }
}

/** One fixed system rule for every readout this project asks for. */
export const GROQ_SYSTEM =
  "You are a careful phycology field writer for PhycoLens. Use ONLY the facts in the user message. " +
  "Never invent a measurement, a species, a place, a date, a source or a score. " +
  "Never change a number you were given. If the facts give no score, do not write one. " +
  "Write plain text only: no lists, no headings, no markdown. Keep it short and concrete.";
