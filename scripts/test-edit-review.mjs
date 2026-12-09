#!/usr/bin/env node
/**
 * Tests the edit-review pipeline with a mocked Groq endpoint.
 * No Groq key is read and no network call is made.
 *
 *   node scripts/test-edit-review.mjs
 */
import { EDIT_REVIEW_RULES, DEFAULT_GROQ_MODEL, MAX_EDIT_INPUT_CHARS } from "../config/edit-review.mjs";
import { buildEditReviewInput, containsMarkup, reviewEdit } from "../lib/edits/review.ts";

let pass = 0;
let fail = 0;

function check(name, cond, detail = "") {
  if (cond) {
    pass += 1;
    console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ""}`);
  } else {
    fail += 1;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

function rulesWith(fails = {}) {
  return EDIT_REVIEW_RULES.map((rule) => ({
    rule: rule.id,
    pass: !(rule.id in fails),
    reason: fails[rule.id] ?? "Passes this rule.",
  }));
}

function groqReply(verdict, fails = {}, summary = "") {
  const content = JSON.stringify({ verdict, summary: summary || `Mock ${verdict}.`, rules: rulesWith(fails) });
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

/** A tiny stand-in for gpt-oss: it reads the edit text and applies simple rules. */
let lastRequest = null;
async function mockGroq(url, init) {
  lastRequest = { url, init, body: JSON.parse(init.body) };
  const user = init.body ? JSON.parse(init.body).messages.find((m) => m.role === "user").content : "";
  const lower = user.toLowerCase();
  if (lower.includes("buy now") || lower.includes("shop")) {
    const fails = { spam: "The text is an advert with a shop link." };
    if (/\+?\d[\d\s-]{7,}\d/.test(user) || /[\w.+-]+@[\w-]+\.[\w.]+/.test(user)) {
      fails["personal-data"] = "The text contains a private phone number or email address.";
    }
    return groqReply("decline", fails, "This is promotional text with contact details.");
  }
  if (lower.includes("<script")) {
    return groqReply("decline", { "safe-markup": "The text contains a script tag." }, "The edit contains markup.");
  }
  if (lower.includes("doi.org") || lower.includes("institution")) {
    return groqReply("accept", {}, "A cited, on-topic edit with no rule failures.");
  }
  return groqReply("hold", {}, "The edit needs a person to judge it.");
}

const goodEdit = {
  name: "Walvis Bay salt pan",
  lat: 23.61,
  lon: 57.98,
  waterType: "hypersaline",
  habitat: "Coastal salt pan, 60 cm deep, evaporites",
  speciesObserved: "Dunaliella salina (red bloom observed)",
  description: "Sampled on 7 December 2026. The pan was 32 °C and pink. A published survey of the site is at https://doi.org/10.1000/example.",
  sources: [{ label: "Journal of Applied Phycology, 2024 survey", url: "https://doi.org/10.1000/example" }],
  genera: { dunaliella: 3 },
  summary: "Added the cited red bloom observation",
};

const badEdit = {
  name: "Cheap algae shop",
  lat: 0,
  lon: 0,
  waterType: "unknown",
  habitat: "Buy now at our shop",
  speciesObserved: "Best strain",
  description: "BUY NOW! Cheap algae cultures, call +1 555 123 4567 or email seller@example.com. Visit our shop for prices.",
  sources: [],
  genera: {},
  summary: "Advert",
};

console.log("PhycoLens edit-review test (mocked Groq)\n");

try {
  // 1. A good, cited edit is accepted.
  const goodInput = await buildEditReviewInput(goodEdit);
  const good = await reviewEdit(goodInput, null, { apiKey: "test-key", fetchImpl: mockGroq });
  check("good cited edit is accepted", good.verdict === "accept", good.summary);
  check("accept scores all seven rules", good.rules.length === EDIT_REVIEW_RULES.length && good.rules.every((r) => r.pass === true));
  check("review carries a source and model", good.source === "groq" && good.model === DEFAULT_GROQ_MODEL, good.model);
  check("model call uses the default model", lastRequest?.body.model === DEFAULT_GROQ_MODEL, lastRequest?.body.model);
  check("model call sends the key only as a bearer header", lastRequest?.init.headers.authorization === "Bearer test-key");
  check("model call asks for JSON", lastRequest?.body.response_format?.type === "json_object");

  // 2. A bad edit is declined.
  const badInput = await buildEditReviewInput(badEdit);
  const bad = await reviewEdit(badInput, null, { apiKey: "test-key", fetchImpl: mockGroq });
  check("spam advert is declined", bad.verdict === "decline", bad.summary);
  check("spam rule fails with a reason", bad.rules.find((r) => r.rule === "spam")?.pass === false, bad.rules.find((r) => r.rule === "spam")?.reason);
  check("personal data rule fails with a reason", bad.rules.find((r) => r.rule === "personal-data")?.pass === false, bad.rules.find((r) => r.rule === "personal-data")?.reason);

  // 3. Markup cannot break the site, even if the model misses it.
  const markupInput = await buildEditReviewInput({ ...goodEdit, description: "Red bloom <script>alert(1)</script> at the pan." });
  check("markup is detected", containsMarkup(markupInput.text));
  const markup = await reviewEdit(markupInput, null, { apiKey: "test-key", fetchImpl: mockGroq });
  check("markup is declined", markup.verdict === "decline" && markup.rules.find((r) => r.rule === "safe-markup")?.pass === false);

  // 4. A duplicate of an accepted edit is declined even when Groq says accept.
  const duplicate = await reviewEdit(goodInput, { id: "review-123", summary: "Added the cited red bloom observation" }, { apiKey: "test-key", fetchImpl: mockGroq });
  check("duplicate is declined despite a model accept", duplicate.verdict === "decline", duplicate.summary);
  check("duplicate rule fails", duplicate.rules.find((r) => r.rule === "duplicate")?.pass === false, duplicate.rules.find((r) => r.rule === "duplicate")?.reason);

  // 5. No key falls back to hold without a call.
  let called = false;
  const noKey = await reviewEdit(goodInput, null, { apiKey: "", fetchImpl: async () => { called = true; return groqReply("accept"); } });
  check("no key falls back to hold", noKey.verdict === "hold" && noKey.source === "fallback", noKey.fallbackReason);
  check("no key makes no network call", called === false);
  check("fallback scores every rule as not scored", noKey.rules.length === EDIT_REVIEW_RULES.length && noKey.rules.every((r) => r.pass === null));

  // 6. An API error falls back to hold.
  const apiError = await reviewEdit(goodInput, null, {
    apiKey: "test-key",
    fetchImpl: async () => new Response("nope", { status: 503 }),
  });
  check("API error falls back to hold", apiError.verdict === "hold" && /HTTP 503/.test(apiError.fallbackReason ?? ""), apiError.fallbackReason);

  // 7. A timeout falls back to hold.
  // Keep the event loop alive until the app's own timeout signal fires.
  const timeoutFetch = (_url, init) =>
    new Promise((_resolve, reject) => {
      const keepAlive = setTimeout(() => {}, 5000);
      init.signal.addEventListener("abort", () => {
        clearTimeout(keepAlive);
        const err = new Error("timed out");
        err.name = "TimeoutError";
        reject(err);
      });
    });
  const timedOut = await reviewEdit(goodInput, null, { apiKey: "test-key", fetchImpl: timeoutFetch, timeoutMs: 25 });
  check("timeout falls back to hold", timedOut.verdict === "hold" && /timed out/.test(timedOut.fallbackReason ?? ""), timedOut.fallbackReason);

  // 8. The input cap is enforced before the call.
  const big = await buildEditReviewInput({
    ...goodEdit,
    description: "x".repeat(20_000),
    sources: Array.from({ length: 12 }, (_, i) => ({ label: `Source ${i} `.padEnd(240, "s"), url: `https://example.org/${String(i).repeat(480)}` })),
  });
  check("input is capped", big.text.length <= MAX_EDIT_INPUT_CHARS && big.truncated === true, `${big.text.length} chars`);
  await reviewEdit(big, null, { apiKey: "test-key", fetchImpl: mockGroq });
  const sent = lastRequest.body.messages.find((m) => m.role === "user").content;
  check("the capped text is what is sent", sent.length <= MAX_EDIT_INPUT_CHARS, `${sent.length} chars`);

  // 9. An unreadable model reply is a hold, never an accept.
  const garbled = await reviewEdit(goodInput, null, {
    apiKey: "test-key",
    fetchImpl: async () => new Response(JSON.stringify({ choices: [{ message: { content: "looks fine to me" } }] }), { status: 200 }),
  });
  check("unreadable reply holds", garbled.verdict === "hold" && garbled.source === "fallback", garbled.fallbackReason);
} catch (err) {
  fail += 1;
  console.error("  FAIL  test crashed:", err);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
