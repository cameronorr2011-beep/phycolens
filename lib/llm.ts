/**
 * OPTIONAL Groq pass, off unless a key is set and the caller asks for it.
 *
 * The deterministic score never depends on this. Any failure returns null and
 * the UI falls back to the generated deterministic summary. See lib/groq.ts for
 * the model name and the key lookup.
 */
import { GROQ_SYSTEM, groqText } from "./groq";

export async function optionalNarrative(prompt: string): Promise<string | null> {
  return groqText({
    system: `${GROQ_SYSTEM} Write 3 short sentences for an experienced microalgae culturist.`,
    user: `Facts:\n${prompt}\n\nWrite the summary. Do not change any score.`,
    maxTokens: 320,
    temperature: 0.3,
  });
}
