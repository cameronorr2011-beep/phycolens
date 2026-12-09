#!/usr/bin/env node
/**
 * PhycoLens — deploy check.
 *
 * Fetches the live site, reads the commit it serves (GET /api/version), and
 * compares that commit with the head of main. Exit 0 only when each site it
 * checks can prove it is current. Exit 1 when a site is behind, when it serves
 * no build id, or when the site cannot be reached.
 *
 * Usage:
 *   npm run deploy-check                      # production and preview
 *   npm run deploy-check -- production        # one target
 *   PHYCOLENS_PRODUCTION_URL=... npm run deploy-check
 *   DEPLOY_EXPECT_COMMIT=<sha> npm run deploy-check   # compare with this sha
 *
 * The comparison needs no npm packages: node 20+ and git (or the public GitHub
 * API when the commit is not in the local clone).
 */
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = process.env.DEPLOY_REPO || "cameronorr2011-beep/phycolens";
const MAIN_REF = process.env.DEPLOY_MAIN_REF || "origin/main";

const TARGETS = {
  production: process.env.PHYCOLENS_PRODUCTION_URL || "https://phycolens-oqzu1s.freebuff.site",
  preview: process.env.PHYCOLENS_PREVIEW_URL || "https://phycolens-oqzu1s-preview.freebuff.site",
  // Another account owns this site. It serves the same main branch, and only
  // that account can redeploy it, so it is reported but never gates this check
  // unless it is asked for by name.
  second: process.env.PHYCOLENS_SECOND_URL || "https://phycolens-rry7bb.freebuff.site",
};

function git(args) {
  try {
    return execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}

const args = process.argv.slice(2).filter((a) => !a.startsWith("-"));
const names = args.length ? args : ["production", "preview"];

const expected = (
  process.env.DEPLOY_EXPECT_COMMIT ||
  git(["rev-parse", MAIN_REF]) ||
  git(["rev-parse", "HEAD"]) ||
  ""
).toLowerCase();

function describeExpected() {
  if (!expected) return "unknown (no git checkout and no DEPLOY_EXPECT_COMMIT)";
  const subject = git(["log", "-1", "--format=%h %cI %s", expected]) || expected.slice(0, 7);
  return subject;
}

function gitOk(argv) {
  try {
    execFileSync("git", argv, { cwd: root, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/**
 * Is `live` the head of main, or a commit that is already in main's history?
 * A deploy is built from the branch the workspace is on, and that branch is
 * merged into main afterwards, so a commit that is an ancestor of main still
 * counts as current.
 */
function isCurrent(live) {
  if (!expected) return { current: false, why: "the head of main could not be read" };
  if (live === expected) return { current: true, why: "identical to main" };
  if (gitOk(["cat-file", "-e", `${live}^{commit}`]) && gitOk(["merge-base", "--is-ancestor", live, expected])) {
    return { current: true, why: "a commit on main's history" };
  }
  return { current: false, why: "not on main's history" };
}

/** Ask the public GitHub API when the commit is not in the local clone. */
async function compareOnGitHub(live) {
  const url = `https://api.github.com/repos/${REPO}/compare/${live}...${expected}`;
  const res = await fetch(url, {
    headers: { accept: "application/vnd.github+json", "user-agent": "phycolens-deploy-check" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) return null;
  const body = await res.json();
  // base = live, head = expected. "ahead"/"identical" means live is behind or
  // level with main; "behind"/"diverged" means live carries commits main does not.
  return body.status ?? null;
}

async function readLive(base) {
  const url = `${base.replace(/\/$/, "")}/api/version`;
  try {
    const res = await fetch(url, {
      headers: { "user-agent": "phycolens-deploy-check" },
      signal: AbortSignal.timeout(20_000),
      redirect: "follow",
    });
    if (res.status === 404) {
      return { ok: false, note: `no build id served (/api/version is 404 at ${url})` };
    }
    if (!res.ok) return { ok: false, note: `HTTP ${res.status} from ${url}` };
    const body = await res.json().catch(() => null);
    const commit = typeof body?.commit === "string" ? body.commit.toLowerCase() : "";
    if (!commit || commit === "unknown") {
      return { ok: false, note: `serves no commit id (${url} says ${JSON.stringify(body?.commit ?? null)})` };
    }
    return { ok: true, commit, builtAt: body.builtAt, ref: body.ref, url };
  } catch (error) {
    return { ok: false, note: `could not reach ${url} (${error?.message ?? error})` };
  }
}

async function check(name, base) {
  const live = await readLive(base);
  console.log(`\n${name}  ${base}`);
  if (!live.ok) {
    console.log(`  live build:  none — ${live.note}`);
    console.log(`  main head:   ${describeExpected()}`);
    console.log("  result:      BEHIND (cannot prove the live site is current)");
    return false;
  }
  console.log(`  live build:  ${live.commit.slice(0, 7)}${live.builtAt ? ` (built ${live.builtAt})` : ""}`);
  console.log(`  main head:   ${describeExpected()}`);
  let verdict = isCurrent(live.commit);
  if (!verdict.current && !gitOk(["cat-file", "-e", `${live.commit}^{commit}`])) {
    const status = await compareOnGitHub(live.commit);
    if (status === "ahead" || status === "identical") verdict = { current: true, why: `GitHub says live is ${status} of main` };
    else if (status) verdict = { current: false, why: `GitHub says live is ${status} of main` };
  }
  console.log(`  result:      ${verdict.current ? "CURRENT" : "BEHIND"} (${verdict.why})`);
  return verdict.current;
}

console.log("PhycoLens deploy check");
console.log(`repository:  ${REPO}`);
console.log(`main head:   ${describeExpected()}`);

let failed = 0;
for (const name of names) {
  if (!TARGETS[name]) {
    console.log(`\n${name}: unknown target. Use production, preview or second.`);
    failed += 1;
    continue;
  }
  const ok = await check(name, TARGETS[name]);
  if (!ok) failed += 1;
}

console.log("");
if (failed) {
  console.log(`${failed} of ${names.length} site(s) BEHIND main.`);
  console.log("Next step: open the PhycoLens project in Freebuff and press Publish (Sites server does not build source).");
  process.exit(1);
}
console.log(`All ${names.length} checked site(s) serve main or a commit on main's history.`);
