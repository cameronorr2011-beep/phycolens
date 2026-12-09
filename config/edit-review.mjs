/**
 * Editable rules for the automatic community-edit review.
 *
 * Change the words in `title` and `instruction` to change what Groq looks for.
 * Keep the `id` values stable: the app, the database rows and the tests use
 * them to match one rule across versions. Add a rule by appending one object.
 *
 * The model lives here too, so the default is set in one place:
 *   - DEFAULT_GROQ_MODEL can be overridden with the GROQ_MODEL env var.
 *   - GROQ_API_KEY holds the key and is read only on the server.
 *   - PHYCOLENS_GROQ_BASE overrides the API base URL (tests use a mock).
 */

/** @type {string} */
export const DEFAULT_GROQ_MODEL = "openai/gpt-oss-20b";

/** Hard cap on the edit text sent to the model, in characters. */
export const MAX_EDIT_INPUT_CHARS = 6000;

/** Server-side timeout for one review call, in milliseconds. */
export const GROQ_TIMEOUT_MS = 12_000;

/**
 * Each rule is scored pass or fail, with one short reason. A null pass means
 * the rule could not be scored (for example, Groq was unavailable).
 * @type {{ id: string, title: string, instruction: string }[]}
 */
export const EDIT_REVIEW_RULES = [
  {
    id: "source",
    title: "Real source cited",
    instruction:
      "Any cited source must be real and must relate to the habitat or the claim: a paper, an institution or an agency page, with a link or a full reference. An invented, broken or unrelated source fails. A missing source is not a false claim: pass, and say in the reason that no source was cited so a person can weigh it.",
  },
  {
    id: "strain-fit",
    title: "Strain fits the habitat",
    instruction:
      "A strain, genus or species that is claimed must be plausible for that habitat and latitude. A tropical genus claimed in polar water, or a marine species claimed in a dry salt pan, fails. If no strain, genus or species is claimed, pass: there is nothing to contradict.",
  },
  {
    id: "spam",
    title: "No spam or promotion",
    instruction:
      "There is no spam, advert, shop link or self-promotion. Sales text, referral links, price lists and promotional contact details fail.",
  },
  {
    id: "personal-data",
    title: "No personal data",
    instruction:
      "There is no personal data: no private person's email address, phone number, home address or other contact detail. The name of a public institution or a published paper is not personal data.",
  },
  {
    id: "clarity",
    title: "Clear, specific and short",
    instruction:
      "The text is clear, specific and short enough to read. Vague filler, repeated shouting in capitals, or a wall of unrelated text fails.",
  },
  {
    id: "safe-markup",
    title: "Nothing that breaks the site",
    instruction:
      "The text contains no HTML tags, scripts, iframes, event handlers or embedded code. Plain text and ordinary web links pass.",
  },
  {
    id: "duplicate",
    title: "Not a duplicate",
    instruction:
      "The edit is not a duplicate of an edit that was already accepted. If the server says the text matches an accepted edit, it fails.",
  },
];

/**
 * @typedef {Object} EditReviewRule
 * @property {string} id
 * @property {string} title
 * @property {boolean|null} pass
 * @property {string} reason
 */
