#!/usr/bin/env node
/**
 * End-to-end smoke test against a running server (default http://127.0.0.1:3000).
 * Exercises read paths, rating, create, edit, history, revert and moderation.
 * Usage: node scripts/smoke-test.mjs [baseUrl]
 *
 * Note: with a Groq key set, the create-site step can fail because the edit
 * reviewer declines the example.org fixture as an unreal source. It passes with
 * no key, where the review falls back to hold.
 */
const base = (process.argv[2] || "http://127.0.0.1:3000").replace(/\/$/, "");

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

async function json(path, init) {
  const res = await fetch(`${base}${path}`, init);
  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = text.slice(0, 200);
  }
  return { status: res.status, body, headers: res.headers };
}

const run = async () => {
  console.log(`PhycoLens smoke test → ${base}\n`);

  const list = await json("/api/sites");
  check("GET /api/sites", list.status === 200 && Array.isArray(list.body.sites), `${list.body.sites?.length} sites`);
  check("seed is not empty", (list.body.sites?.length ?? 0) > 100, `${list.body.meta?.dataSites} data / ${list.body.meta?.editorialSites} editorial`);
  check("real record counts present", (list.body.meta?.records ?? 0) > 1000, `${list.body.meta?.records} records`);
  const dataSite = list.body.sites.find((s) => s.kind === "data");
  const editorial = list.body.sites.find((s) => s.kind === "editorial");
  check("data-derived and editorial sites both exist", Boolean(dataSite && editorial), `${dataSite?.name} / ${editorial?.name}`);

  const detail = await json(`/api/sites/${dataSite.slug}`);
  check("GET /api/sites/[slug]", detail.status === 200 && detail.body.site?.slug === dataSite.slug);
  check("confidence has two parts", detail.body.site?.confidence?.modelParts?.length === 5 && detail.body.site?.confidence?.communityParts?.length === 2);
  check("source citations attached", (detail.body.site?.sources?.length ?? 0) > 0, `${detail.body.site?.sources?.length} source links`);
  check("revision 1 exists", detail.body.revisions?.length >= 1);

  const assessSite = await json(`/api/assess?site=${dataSite.slug}`);
  const a = assessSite.body.assessment;
  check("GET /api/assess?site=", assessSite.status === 200 && typeof a?.score === "number", `score ${a?.score}/10`);
  const weights = [...a.location.parts, ...a.strain.parts].reduce((s, p) => s + p.weight, 0);
  check("published weights total 100", weights === 100, `${weights}`);
  const locSum = a.location.parts.reduce((s, p) => s + p.weight * p.sub, 0) / 55;
  const strainSum = a.strain.parts.reduce((s, p) => s + p.weight * p.sub, 0) / 45;
  check("score matches published formula", Math.abs(a.score - (locSum * 5.5 + strainSum * 4.5)) < 0.11, `${a.score} vs ${(locSum * 5.5 + strainSum * 4.5).toFixed(2)}`);
  check("live environment attached", Boolean(assessSite.body.environment?.current), assessSite.body.environment?.observedAt ?? "none");
  check("candidates have reasons", (a.candidates?.length ?? 0) > 0 && a.candidates[0].reasons.length > 0, a.candidates?.[0]?.label);
  check("risk guidance present", (a.risks?.length ?? 0) >= 3, `${a.risks?.length} rules fired`);

  const env = await json(`/api/environment?lat=41.28&lon=-112.55`);
  check("GET /api/environment", env.status === 200 && env.body.environment?.current?.airTempC != null, `${env.body.environment?.current?.airTempC} °C air`);
  check("environment carries a fetch timestamp", Boolean(env.body.environment?.fetchedAt));
  check("environment has hourly history", (env.body.environment?.history?.time?.length ?? 0) > 12, `${env.body.environment?.history?.time?.length} hours`);
  check("marine API reported unavailable inland", env.body.environment?.marineAvailable === false);

  const point = await json(`/api/assess?lat=23.5&lon=57.9&elevation=120`);
  check("GET /api/assess?lat&lon", point.status === 200 && typeof point.body.assessment?.score === "number", `score ${point.body.assessment?.score}/10`);
  check("point assessment states missing/present salinity provenance", typeof point.body.assessment?.inputs?.salinitySource === "string", point.body.assessment?.inputs?.salinitySource);

  const editorialAssess = await json(`/api/assess?site=${editorial.slug}`);
  check("editorial site scores with cited habitat data", editorialAssess.status === 200, `score ${editorialAssess.body.assessment?.score}/10`);
  check("editorial model confidence is capped", (editorialAssess.body.assessment?.evidenceConfidence?.model ?? 100) <= 45, `${editorialAssess.body.assessment?.evidenceConfidence?.model}`);

  const badCoord = await json(`/api/assess?lat=999&lon=0`);
  check("invalid coordinates rejected", badCoord.status === 400);

  const rate = await json(`/api/sites/${dataSite.slug}/rate`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ plausibility: 4, strainInterest: 5, rater: "smoke test", note: "automated check" }),
  });
  check("POST rating", rate.status === 200 && rate.body.ratings?.raters === 1, `community ${rate.body.community?.score}/100`);
  check("one rater does not imply high community confidence", (rate.body.ratings?.raters !== 1) || (rate.body.community?.score ?? 100) < 40, `${rate.body.community?.score}`);

  const rateBad = await json(`/api/sites/${dataSite.slug}/rate`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ plausibility: 9 }),
  });
  check("out-of-range rating rejected", rateBad.status === 400);

  const created = await json("/api/sites", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      name: "Smoke Test Pan",
      lat: 23.61,
      lon: 57.98,
      habitat: "Coastal salt pan, automated test entry",
      description: "Created by the smoke test to verify revision flow.",
      waterType: "hypersaline",
      editor: "smoke test",
      salinityMinPsu: 80,
      salinityMaxPsu: 160,
      speciesObserved: "Dunaliella (test)",
      sources: [{ label: "Test source", url: "https://example.org/reference" }],
    }),
  });
  check("POST /api/sites", created.status === 201 && created.body.site?.slug, created.body.site?.slug);
  const createReview = created.body.review;
  check("new site reply carries the edit review", Boolean(createReview) && ["accept", "hold"].includes(createReview.verdict), `${createReview?.verdict} via ${createReview?.source}`);
  check("edit review scores every rule", (createReview?.rules?.length ?? 0) === 7, `${createReview?.rules?.length} rules`);

  const newSite = await json(`/api/sites/${created.body.site.slug}`);
  check("community site is flagged unreviewed", newSite.body.site?.unreviewed === true);
  check("community model confidence capped at 30", (newSite.body.site?.confidence?.model ?? 100) <= 30, `${newSite.body.site?.confidence?.model}`);
  check("zero-rater community confidence is 0", newSite.body.site?.confidence?.community === 0, `${newSite.body.site?.confidence?.community}`);

  const edited = await json(`/api/sites/${created.body.site.slug}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      revision: newSite.body.site.currentRevision,
      editor: "smoke editor",
      summary: "Added a species observation",
      changes: { speciesObserved: "Dunaliella salina (red bloom observed)" },
    }),
  });
  check("PATCH creates revision 2", edited.status === 200 && edited.body.revision === 2, `revision ${edited.body.revision}`);
  const editReview = edited.body.review;
  if (editReview?.verdict === "hold") {
    check("held public edit is marked pending review", edited.body.site?.reviewPending === true, `rev ${edited.body.site?.reviewPendingRevision}`);
  } else {
    check("accepted public edit is visible without a pending flag", edited.body.site?.reviewPending === false, `verdict ${editReview?.verdict}`);
  }

  const stale = await json(`/api/sites/${created.body.site.slug}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ revision: 1, editor: "stale", changes: { habitat: "should not apply" } }),
  });
  check("stale revision is rejected", stale.status === 409);

  const history = await json(`/api/sites/${created.body.site.slug}/history`);
  check("history returns both revisions with snapshots", (history.body.revisions?.length ?? 0) === 2 && Boolean(history.body.revisions[1].snapshot));
  check("history records who and when", history.body.revisions?.[0]?.editor === "smoke editor" && Boolean(history.body.revisions[0].createdAt));

  const reverted = await json(`/api/sites/${created.body.site.slug}/revert`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ revision: 1, editor: "smoke reverting" }),
  });
  check("revert appends revision 3", reverted.status === 200 && reverted.body.site?.currentRevision === 3, `revision ${reverted.body.site?.currentRevision}`);
  check("revert restores old content", reverted.body.site?.speciesObserved === "Dunaliella (test)", String(reverted.body.site?.speciesObserved));

  const header = await json("/", { headers: { accept: "text/html" } });
  check("homepage renders", header.status === 200);
  for (const page of ["/methodology", "/community", "/moderation"]) {
    const p = await json(page, { headers: { accept: "text/html" } });
    check(`page ${page}`, p.status === 200);
  }

  const mod = await json("/api/moderation");
  check("moderation queue is public", mod.status === 200 && Array.isArray(mod.body.recentEdits), `${mod.body.recentEdits?.length} recent edits`);
  check("moderation reports whether a key is configured", typeof mod.body.enabled === "boolean", `enabled=${mod.body.enabled}`);
  check("queue exposes a pending-review list", Array.isArray(mod.body.pending), `${mod.body.pending?.length} pending`);
  check(
    "moderation queue exposes the machine review",
    Array.isArray(mod.body.reviews) && mod.body.reviews.some((r) => r.slug === created.body.site.slug),
    `${mod.body.reviews?.length} reviews`,
  );
  if (editReview?.verdict === "hold") {
    check("the public edit is in the pending queue", (mod.body.pending ?? []).some((p) => p.slug === created.body.site.slug));
    check("pending sites are not double-listed as unreviewed", !(mod.body.unreviewed ?? []).some((u) => u.slug === created.body.site.slug));
    const pendingItem = (mod.body.pending ?? []).find((p) => p.slug === created.body.site.slug);
    check("pending edit shows its review next to it", Boolean(pendingItem?.review?.review?.rules?.length), pendingItem?.review?.verdict);
  } else {
    check("an accepted edit is not in the pending queue", !(mod.body.pending ?? []).some((p) => p.slug === created.body.site.slug));
  }

  const modKey = process.env.PHYCOLENS_MODERATOR_KEY || "";

  if (!mod.body.enabled) {
    const blocked = await json("/api/moderation", {
      method: "POST",
      headers: { "content-type": "application/json", "x-moderator-key": "anything" },
      body: JSON.stringify({ action: "hide-site", slug: created.body.site.slug }),
    });
    check("moderation fails closed without a key", blocked.status === 503);

    // The zero-key deployment must stay useful: the edit is live and readable.
    const stillReadable = await json(`/api/sites/${created.body.site.slug}`);
    check("edits stay live and readable without a key", stillReadable.status === 200 && stillReadable.body.site?.reviewPending === true);
    const moderationPage = await json("/moderation", { headers: { accept: "text/html" } });
    check("moderation page renders without a key", moderationPage.status === 200);
  }

  if (mod.body.enabled && modKey) {
    const wrong = await json("/api/moderation", {
      method: "POST",
      headers: { "content-type": "application/json", "x-moderator-key": "definitely-not-the-key" },
      body: JSON.stringify({ action: "hide-site", slug: created.body.site.slug }),
    });
    check("wrong moderator key rejected", wrong.status === 401);

    const approved = await json("/api/moderation", {
      method: "POST",
      headers: { "content-type": "application/json", "x-moderator-key": modKey },
      body: JSON.stringify({ action: "approve-site", slug: created.body.site.slug, note: "smoke test approval" }),
    });
    check("approve-site with a key", approved.status === 200);
    const afterApproveQueue = await json("/api/moderation");
    check("approval clears the pending flag", !(afterApproveQueue.body.pending ?? []).some((p) => p.slug === created.body.site.slug));
    const cleared = await json(`/api/sites/${created.body.site.slug}`);
    check("site no longer pending after approval", cleared.body.site?.reviewPending === false);

    const hidden = await json("/api/moderation", {
      method: "POST",
      headers: { "content-type": "application/json", "x-moderator-key": modKey },
      body: JSON.stringify({ action: "hide-site", slug: created.body.site.slug, note: "smoke test hide" }),
    });
    check("hide-site with a key", hidden.status === 200);
    const hiddenGet = await json(`/api/sites/${created.body.site.slug}`);
    check("a hidden site 404s by slug", hiddenGet.status === 404);

    const unhidden = await json("/api/moderation", {
      method: "POST",
      headers: { "content-type": "application/json", "x-moderator-key": modKey },
      body: JSON.stringify({ action: "unhide-site", slug: created.body.site.slug }),
    });
    check("unhide-site with a key", unhidden.status === 200);
    const back = await json(`/api/sites/${created.body.site.slug}`);
    check("unhidden site is readable again", back.status === 200);

    const secondEdit = await json(`/api/sites/${created.body.site.slug}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ revision: back.body.site.currentRevision, editor: "smoke editor", changes: { habitat: "Second public edit" } }),
    });
    const secondHeld = secondEdit.body.review?.verdict === "hold";
    check(
      "a later public edit follows its review verdict",
      secondHeld ? secondEdit.body.site?.reviewPending === true : secondEdit.body.site?.reviewPending === false,
      `verdict ${secondEdit.body.review?.verdict}`,
    );
    if (secondHeld) {
      const hidePending = await json("/api/moderation", {
        method: "POST",
        headers: { "content-type": "application/json", "x-moderator-key": modKey },
        body: JSON.stringify({ action: "hide-revision", slug: created.body.site.slug, revision: secondEdit.body.revision, note: "smoke hiding pending rev" }),
      });
      check(
        "hiding a revision does not fake-settle a live pending edit",
        hidePending.status === 200 && (hidePending.body.pending ?? []).some((p) => p.slug === created.body.site.slug),
      );
    }
  } else if (mod.body.enabled) {
    console.log("  SKIP  privileged moderation checks — set PHYCOLENS_MODERATOR_KEY in the test env to run them");
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
};

run().catch((err) => {
  console.error("smoke test crashed:", err);
  process.exit(1);
});
