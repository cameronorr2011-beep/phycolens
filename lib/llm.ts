/**
 * OPTIONAL model pass. Off unless BOTH:
 *   - OPENAI_API_KEY is set in the server environment, and
 *   - the caller explicitly asks for narrative=true.
 * The deterministic score never depends on this. Any failure returns null and
 * the UI falls back to the generated deterministic summary.
 */
export async function optionalNarrative(prompt: string): Promise<string | null> {
  const key = process.env.OPENAI_API_KEY;
  if (!key) return null;
  const base = process.env.PHYCOLENS_AI_BASE || "https://freebuff.com/api/v1/paid";
  const model = process.env.PHYCOLENS_AI_MODEL || "gpt-4o-mini";
  try {
    const res = await fetch(`${base.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model,
        temperature: 0.3,
        max_tokens: 320,
        messages: [
          {
            role: "system",
            content:
              "You are a phycology field assistant. Write 3 short sentences for an experienced microalgae culturist. Use ONLY the facts given. Never invent measurements, species or sources. If data is missing, say so.",
          },
          { role: "user", content: prompt },
        ],
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;
    const data: any = await res.json();
    const text = data?.choices?.[0]?.message?.content;
    return typeof text === "string" ? text.trim().slice(0, 1200) : null;
  } catch {
    return null;
  }
}
