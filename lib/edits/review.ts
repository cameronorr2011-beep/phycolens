/**
 * Automatic review of community edits by Groq.
 *
 * The machine judges the text only. It never touches the scientific score,
 * the weights or the evidence. Its verdict is one of:
 *   - accept: every rule passes, the edit may go live
 *   - decline: a rule clearly fails, the edit must not go live
 *   - hold: the machine cannot decide, or it is unavailable; a person decides
 *
 * The call is server-only. It has a hard input cap and a timeout, and any
 * missing key, timeout or API error becomes `hold` with a logged reason so the
 * site keeps working.
 */
import {
  DEFAULT_GROQ_MODEL,
  EDIT_REVIEW_RULES,
  GROQ_TIMEOUT_MS,
  MAX_EDIT_INPUT_CHARS,
} from "../../config/edit-review.mjs";

export type EditVerdict = "accept" | "decline" | "hold";

export interface EditRuleScore {
  rule: string;
  title: string;
  /** null means "not scored", used when the review could not run. */
  pass: boolean | null;
  reason: string;
}

export interface EditReview {
  verdict: EditVerdict;
  summary: string;
  rules: EditRuleScore[];
  model: string;
  source: "groq" | "fallback" | "moderator";
  /** A short, safe reason when source is fallback. Never contains the edit text. */
  fallbackReason?: string;
  truncated?: boolean;
  createdAt: string;
  override?: { by: "moderator"; at: string; note: string | null };
}

export interface EditReviewContent {
  name?: string | null;
  habitat?: string | null;
  description?: string | null;
  speciesObserved?: string | null;
  editorialNote?: string | null;
  caption?: string | null;
  summary?: string | null;
  waterType?: string | null;
  lat?: number | null;
  lon?: number | null;
  sources?: { label?: string | null; url?: string | null }[] | null;
  links?: { label?: string | null; url?: string | null }[] | null;
  photos?: string[] | null;
  genera?: Record<string, number> | null;
}

export interface BuiltReviewInput {
  text: string;
  /** Stable hash of the substantive text, used for duplicate detection. */
  textKey: string;
  truncated: boolean;
}

export interface DuplicateMatch {
  id: string;
  summary: string | null;
}

export interface ReviewOptions {
  /** Injected in tests. Defaults to the global fetch. */
  fetchImpl?: typeof fetch;
  apiKey?: string;
  model?: string;
  baseUrl?: string;
  timeoutMs?: number;
}

const oneLine = (v: unknown, max = 240): string =>
  typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "";

const text = (v: unknown, max = 4000): string => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** A simple, explainable signature: the words, lowercased, with spacing fixed. */
function normaliseForKey(parts: (string | null | undefined)[]): string {
  return parts
    .map((p) => (typeof p === "string" ? p : ""))
    .join("\n")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function sourceLines(items: { label?: string | null; url?: string | null }[] | null | undefined): string {
  if (!Array.isArray(items)) return "";
  return items
    .slice(0, 12)
    .map((s) => [text(s?.label, 240), text(s?.url, 500)].filter(Boolean).join(" — "))
    .filter(Boolean)
    .join("\n");
}

/**
 * Turn the edit into plain text for the model. The total is hard-capped at
 * MAX_EDIT_INPUT_CHARS before it can leave the server.
 */
export async function buildEditReviewInput(content: EditReviewContent): Promise<BuiltReviewInput> {
  const genera = content.genera
    ? Object.entries(content.genera)
        .filter(([, n]) => typeof n === "number" && n > 0)
        .slice(0, 30)
        .map(([k, n]) => `${k}: ${n}`)
        .join(", ")
    : "";
  const photos = Array.isArray(content.photos)
    ? content.photos.slice(0, 8).map((p) => text(p, 500)).filter(Boolean).join("\n")
    : "";

  const lines = [
    ["Site name", text(content.name, 120)],
    ["Coordinates", [content.lat, content.lon].every((n) => typeof n === "number") ? `${content.lat}, ${content.lon}` : ""],
    ["Water type", text(content.waterType, 30)],
    ["Habitat", text(content.habitat, 300)],
    ["Strain or species claimed", text(content.speciesObserved, 600)],
    ["Editor's note", text(content.description, 4000)],
    ["Editorial note", text(content.editorialNote, 1000)],
    ["Photo caption", text(content.caption, 600)],
    ["Genera claimed", genera],
    ["Sources", sourceLines(content.sources)],
    ["Other links", sourceLines(content.links)],
    ["Photo links", photos],
    ["Edit summary", text(content.summary, 300)],
  ]
    .filter(([, value]) => Boolean(value))
    .map(([label, value]) => `${label}:\n${value}`)
    .join("\n\n");

  const marker = `\n[input truncated at ${MAX_EDIT_INPUT_CHARS} characters]`;
  const truncated = lines.length > MAX_EDIT_INPUT_CHARS;
  const capped = truncated ? `${lines.slice(0, MAX_EDIT_INPUT_CHARS - marker.length)}${marker}` : lines;

  // The key leaves out the site name, the coordinates and the editor, so the
  // same copied text is a duplicate even when it is pasted onto another site.
  const key = await sha256(
    normaliseForKey([
      content.habitat,
      content.description,
      content.speciesObserved,
      content.editorialNote,
      content.caption,
      sourceLines(content.sources),
      sourceLines(content.links),
      content.summary,
    ]),
  );

  return { text: capped, textKey: key, truncated };
}

/** True when the text carries markup that could change how the site renders. */
export function containsMarkup(value: string): boolean {
  return /<\/?[a-z][^>]*>|<\s*script|<\s*iframe|on[a-z]+\s*=|javascript:/i.test(value);
}

export function configuredRules(): { id: string; title: string; instruction: string }[] {
  return EDIT_REVIEW_RULES;
}

/** The not-scored rule list used when a machine review cannot run. */
function unscoredRules(reason: string): EditRuleScore[] {
  return EDIT_REVIEW_RULES.map((rule) => ({
    rule: rule.id,
    title: rule.title,
    pass: null,
    reason: `Not scored: ${reason}`,
  }));
}

function fallbackReview(reason: string, model: string, truncated: boolean): EditReview {
  return {
    verdict: "hold",
    summary: `Held for a person to review: ${reason}`,
    rules: unscoredRules(reason),
    model,
    source: "fallback",
    fallbackReason: reason,
    truncated,
    createdAt: new Date().toISOString(),
  };
}

/** A short, safe message to show a submitter when the machine declined. */
export function reviewDeclineMessage(review: EditReview): string {
  const failed = review.rules
    .filter((rule) => rule.pass === false)
    .map((rule) => `${rule.title}: ${rule.reason}`)
    .join(" ");
  return `Automatic review declined this edit. ${failed || review.summary}`.slice(0, 900);
}

/** A review recorded when the moderator key was presented. The person overrides. */
export function moderatorReview(note = "Submitted with the moderator key; no machine review was needed."): EditReview {
  return {
    verdict: "accept",
    summary: note,
    rules: EDIT_REVIEW_RULES.map((rule) => ({
      rule: rule.id,
      title: rule.title,
      pass: null,
      reason: "Not scored: a person with the moderator key submitted or accepted this edit.",
    })),
    model: "moderator",
    source: "moderator",
    createdAt: new Date().toISOString(),
  };
}

function systemPrompt(): string {
  const rules = EDIT_REVIEW_RULES.map(
    (rule, i) => `${i + 1}. rule "${rule.id}" — ${rule.title}: ${rule.instruction}`,
  ).join("\n");
  return [
    "You are the automatic reviewer for community edits on PhycoLens, a microalgae habitat map.",
    "Judge only the text of the edit. Never judge, change or mention the scientific score.",
    "Score every rule below as pass or fail, with one short reason each. Do not repeat any personal data in a reason; name the kind of data instead.",
    "A missing detail is not a false claim. Fail a rule only when the edit states something wrong or harmful, or breaks that rule's instruction. Do not invent requirements.",
    rules,
    "Decide one verdict:",
    '- "accept" only when every rule passes.',
    '- "decline" when a rule clearly fails.',
    '- "hold" when you cannot tell, or the edit needs a person.',
    "Reply with JSON only, in this shape:",
    '{"verdict":"accept|decline|hold","summary":"one short sentence","rules":[{"rule":"source","pass":true,"reason":"short reason"}]}',
    "Use exactly the rule ids given above, once each.",
  ].join("\n");
}

function parseJson(content: string): any | null {
  const trimmed = content.trim().replace(/^```(?:json)?\s*/i, "").replace(/```$/, "").trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    try {
      return JSON.parse(trimmed.slice(start, end + 1));
    } catch {
      return null;
    }
  }
}

function validVerdict(v: unknown): v is EditVerdict {
  return v === "accept" || v === "decline" || v === "hold";
}

function normaliseRules(raw: any): EditRuleScore[] | null {
  if (!Array.isArray(raw)) return null;
  const byId = new Map<string, { pass: boolean; reason: string }>();
  for (const item of raw) {
    const id = typeof item?.rule === "string" ? item.rule : "";
    if (!EDIT_REVIEW_RULES.some((r) => r.id === id)) continue;
    const pass = item?.pass === true ? true : item?.pass === false ? false : null;
    if (pass === null) continue;
    byId.set(id, { pass, reason: oneLine(item?.reason, 240) || (pass ? "Passes this rule." : "Fails this rule.") });
  }
  // An incomplete scorecard is not a verdict a person can audit.
  if (byId.size !== EDIT_REVIEW_RULES.length) return null;
  return EDIT_REVIEW_RULES.map((rule) => ({
    rule: rule.id,
    title: rule.title,
    pass: byId.get(rule.id)!.pass,
    reason: byId.get(rule.id)!.reason,
  }));
}

/**
 * Run one review. Never throws: every failure is a `hold` with a logged reason.
 */
export async function reviewEdit(
  input: BuiltReviewInput,
  duplicate: DuplicateMatch | null,
  opts: ReviewOptions = {},
): Promise<EditReview> {
  const apiKey =
    opts.apiKey ??
    (process.env.GROQ_API_KEY || process.env.GROQ || process.env.PHYCOLENS_GROQ_KEY || process.env.phycolens) ??
    "";
  const model = opts.model || process.env.GROQ_MODEL || DEFAULT_GROQ_MODEL;
  const baseUrl = (opts.baseUrl || process.env.PHYCOLENS_GROQ_BASE || "https://api.groq.com/openai/v1").replace(/\/$/, "");
  const fetchImpl = opts.fetchImpl ?? fetch;

  const fullUserText = [
    "Edit under review:",
    input.text,
    duplicate ? `\nServer duplicate check: this exact text was already accepted (review ${duplicate.id}). The duplicate rule must fail.` : "",
  ]
    .filter(Boolean)
    .join("\n");
  // The cap covers everything sent as the user turn, wrapper included.
  const userText = fullUserText.slice(0, MAX_EDIT_INPUT_CHARS);
  const truncated = input.truncated || fullUserText.length > MAX_EDIT_INPUT_CHARS;

  if (!apiKey) {
    const reason = "GROQ_API_KEY is not set, so no automatic review could run.";
    console.warn(`[edit-review] ${reason} Falling back to hold.`);
    return fallbackReview(reason, model, truncated);
  }

  let review: EditReview | null = null;
  let failure: string | null = null;
  try {
    const res = await fetchImpl(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model,
        temperature: 0,
        max_completion_tokens: 1200,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: systemPrompt() },
          { role: "user", content: userText },
        ],
      }),
      signal: AbortSignal.timeout(opts.timeoutMs ?? GROQ_TIMEOUT_MS),
    });

    if (!res.ok) {
      failure = `The Groq API answered HTTP ${res.status}.`;
    } else {
      const data: any = await res.json();
      const content = data?.choices?.[0]?.message?.content;
      const parsed = typeof content === "string" ? parseJson(content) : null;
      if (!parsed || !validVerdict(parsed.verdict)) {
        failure = "The Groq reply was not a readable accept/decline/hold verdict.";
      } else {
        const rules = normaliseRules(parsed.rules);
        if (!rules) {
          failure = "The Groq reply did not score every rule.";
        } else {
          review = {
            verdict: parsed.verdict,
            summary: oneLine(parsed.summary, 300) || "Groq returned a verdict without a summary.",
            rules,
            model,
            source: "groq",
            truncated,
            createdAt: new Date().toISOString(),
          };
        }
      }
    }
  } catch (err) {
    const aborted = err instanceof Error && (err.name === "AbortError" || err.name === "TimeoutError");
    failure = aborted ? `The Groq call timed out after ${opts.timeoutMs ?? GROQ_TIMEOUT_MS} ms.` : "The Groq call failed.";
  }

  if (!review) {
    const reason = failure ?? "The Groq review could not run.";
    console.warn(`[edit-review] ${reason} Falling back to hold.`);
    return fallbackReview(reason, model, truncated);
  }

  // Safety nets the model cannot overrule: markup is a hard fail, and a known
  // duplicate is a hard fail even if the model missed it.
  const markup = containsMarkup(input.text);
  review.rules = review.rules.map((rule) => {
    if (rule.rule === "safe-markup" && markup) {
      return { ...rule, pass: false, reason: "The text contains HTML, script-like markup or a javascript: link." };
    }
    if (rule.rule === "duplicate" && duplicate) {
      return { ...rule, pass: false, reason: `This exact text was already accepted (review ${duplicate.id}).` };
    }
    return rule;
  });

  const anyFail = review.rules.some((r) => r.pass === false);
  if (review.verdict === "accept" && anyFail) {
    review.verdict = "decline";
    review.summary = `Declined: ${review.rules.filter((r) => r.pass === false).map((r) => r.reason).join(" ")}`.slice(0, 320);
  }
  if (duplicate || markup) {
    review.verdict = "decline";
    review.summary = `Declined: ${review.rules.filter((r) => r.pass === false).map((r) => r.reason).join(" ")}`.slice(0, 320);
  }

  return review;
}
