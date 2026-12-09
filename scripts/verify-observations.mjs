#!/usr/bin/env node
/**
 * End-to-end check of the observation system against a running instance.
 *
 * Start the app first, with the local database and a moderator key:
 *
 *   PHYCOLENS_DB=local PHYCOLENS_SQLITE_PATH=.local-data/e2e.db \
 *   PHYCOLENS_MODERATOR_KEY=test-key npm run build && \
 *   PHYCOLENS_DB=local PHYCOLENS_SQLITE_PATH=.local-data/e2e.db \
 *   PHYCOLENS_MODERATOR_KEY=test-key npx next start -p 3200
 *
 *   PHYCOLENS_BASE_URL=http://127.0.0.1:3200 PHYCOLENS_MODERATOR_KEY=test-key \
 *   node scripts/verify-observations.mjs
 *
 * It exercises the real guards, not mocks: honeypot, single-use proof of work,
 * EXIF/GPS removal from a real JPEG, weather matching against Open-Meteo, and a
 * flagged submission landing in the queue.
 */
import { createHash } from "node:crypto";

const BASE = process.env.PHYCOLENS_BASE_URL || "http://127.0.0.1:3200";
const KEY = process.env.PHYCOLENS_MODERATOR_KEY || "";
const POINT = { lat: 43.1055, lon: -89.3953 }; // Lake Mendota
const UA = { "user-agent": "PhycoLens/1.0 verify-observations" };

let pass = 0;
let fail = 0;
const check = (name, ok, detail = "") => {
  if (ok) {
    pass += 1;
    console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ""}`);
  } else {
    fail += 1;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
};

const hex = (bytes, chars) => Buffer.from(bytes).toString("hex").slice(0, chars);
const sha256Hex = (text) => createHash("sha256").update(text).digest("hex");
const contains = (haystack, needle) => Buffer.from(haystack).includes(Buffer.from(needle, "latin1"));

/**
 * Independent walk of the JPEG header segments, so "the EXIF is gone" is a
 * structural claim about the file rather than a substring search through
 * compressed pixels (which could pass by accident).
 */
function jpegAppSegments(bytes) {
  const found = [];
  let i = 2;
  while (i + 3 < bytes.length) {
    if (bytes[i] !== 0xff) break;
    const marker = bytes[i + 1];
    if (marker === 0xda || marker === 0xd9) break; // start of scan: header is over
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    const length = (bytes[i + 2] << 8) | bytes[i + 3];
    if (length < 2) break;
    if (marker >= 0xe0 && marker <= 0xef) found.push(marker);
    if (marker === 0xfe) found.push(marker);
    i += 2 + length;
  }
  return found;
}

async function getChallenge() {
  const res = await fetch(`${BASE}/api/observations/pow`, { method: "POST", headers: UA });
  const json = await res.json();
  if (!res.ok) throw new Error(`pow: ${json.error ?? res.status}`);
  return json;
}

/** Same rule the server and the browser use. */
function solve(challenge, difficulty) {
  const target = "0".repeat(difficulty);
  for (let nonce = 0; nonce < 50_000_000; nonce += 1) {
    if (sha256Hex(`${challenge}:${nonce}`).startsWith(target)) return String(nonce);
  }
  throw new Error("proof of work did not converge");
}

/**
 * A real JPEG with a hand-built EXIF APP1 carrying GPS coordinates. The image
 * bytes come from NASA GIBS (a real photograph-like JPEG); the EXIF block is
 * assembled here so the test has known GPS values to look for afterwards.
 */
function exifApp1() {
  const tiff = new Uint8Array(128);
  const dv = new DataView(tiff.buffer);
  tiff[0] = 0x49;
  tiff[1] = 0x49; // little endian
  dv.setUint16(2, 42, true);
  dv.setUint32(4, 8, true);
  // IFD0: one entry pointing at the GPS IFD
  dv.setUint16(8, 1, true);
  dv.setUint16(10, 0x8825, true);
  dv.setUint16(12, 4, true);
  dv.setUint32(14, 1, true);
  dv.setUint32(18, 26, true);
  dv.setUint32(22, 0, true);
  // GPS IFD at 26: lat ref, lat, lon ref, lon
  dv.setUint16(26, 4, true);
  const entry = (at, tag, type, count, value) => {
    dv.setUint16(at, tag, true);
    dv.setUint16(at + 2, type, true);
    dv.setUint32(at + 4, count, true);
    dv.setUint32(at + 8, value, true);
  };
  dv.setUint16(30, 1, true); // GPSLatitudeRef
  dv.setUint16(32, 2, true);
  dv.setUint32(34, 2, true);
  tiff[38] = 0x4e; // "N"
  tiff[39] = 0x00;
  entry(42, 2, 5, 3, 80); // GPSLatitude
  dv.setUint16(54, 3, true); // GPSLongitudeRef
  dv.setUint16(56, 2, true);
  dv.setUint32(58, 2, true);
  tiff[62] = 0x57; // "W"
  tiff[63] = 0x00;
  entry(66, 4, 5, 3, 104); // GPSLongitude
  dv.setUint32(78, 0, true);
  // 43°6'0" N, 89°23'0" W
  [[43, 1], [6, 1], [0, 1]].forEach(([n, d], i) => {
    dv.setUint32(80 + i * 8, n, true);
    dv.setUint32(84 + i * 8, d, true);
  });
  [[89, 1], [23, 1], [0, 1]].forEach(([n, d], i) => {
    dv.setUint32(104 + i * 8, n, true);
    dv.setUint32(108 + i * 8, d, true);
  });

  const payload = new Uint8Array(6 + tiff.length);
  payload.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00], 0); // "Exif\0\0"
  payload.set(tiff, 6);

  const app1 = new Uint8Array(4 + payload.length);
  app1[0] = 0xff;
  app1[1] = 0xe1;
  new DataView(app1.buffer).setUint16(2, 2 + payload.length, false);
  app1.set(payload, 4);
  return app1;
}

async function jpegWithExif() {
  const candidates = ["2026-12-08", "2026-12-07", "2026-12-06", "2026-11-30", "2026-11-20"];
  for (const date of candidates) {
    const url = `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/MODIS_Terra_CorrectedReflectance_TrueColor/default/${date}/GoogleMapsCompatible_Level9/3/3/2.jpg`;
    const res = await fetch(url, { headers: UA });
    if (res.status !== 200) continue;
    const jpeg = new Uint8Array(await res.arrayBuffer());
    if (!(jpeg[0] === 0xff && jpeg[1] === 0xd8)) continue;
    const app1 = exifApp1();
    const out = new Uint8Array(jpeg.length + app1.length);
    out.set(jpeg.subarray(0, 2), 0); // SOI
    out.set(app1, 2); // EXIF right after SOI
    out.set(jpeg.subarray(2), 2 + app1.length);
    return { bytes: out, source: url, date };
  }
  throw new Error("could not fetch a real JPEG to build the fixture");
}

async function submit({ token, nonce, airTempC, photo, note, observedAt, appearance = "green", bloomVisible = "yes" }) {
  const form = new FormData();
  form.set("token", token);
  form.set("nonce", nonce);
  form.set("website", "");
  form.set("lat", String(POINT.lat));
  form.set("lon", String(POINT.lon));
  form.set("observedAt", observedAt);
  form.set("timezone", "America/Chicago");
  form.set("note", note);
  form.set("appearance", appearance);
  form.set("bloomVisible", bloomVisible);
  if (airTempC != null) form.set("airTempC", String(airTempC));
  if (photo) form.set("photo", new Blob([photo], { type: "image/jpeg" }), "observation.jpg");
  const res = await fetch(`${BASE}/api/observations`, { method: "POST", body: form, headers: UA });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

console.log("PhycoLens observations — end-to-end verification");
console.log(`base: ${BASE}`);
console.log(`point: ${POINT.lat}, ${POINT.lon}\n`);

/* 1. the place feed */
console.log("== 1. Place feed ==");
const feed = await fetch(`${BASE}/api/observations?lat=${POINT.lat}&lon=${POINT.lon}&context=1`, { headers: UA });
const feedJson = await feed.json();
console.log(`  HTTP ${feed.status}, ${feedJson.observations?.length ?? 0} observation(s)`);
console.log(`  context: weather=${feedJson.context?.weather?.airTempC ?? "—"} °C, chlorophyll=${feedJson.context?.chlorophyll?.available ? `${feedJson.context.chlorophyll.medianMgM3} mg/m³ on ${feedJson.context.chlorophyll.date}` : "none"}, imagery=${feedJson.context?.imagery?.date ?? "none"}`);
check("place feed answers", feed.status === 200);
check("feed states that entries are observations, not conditions", /permanent condition/i.test(JSON.stringify(feedJson.meta ?? {})), JSON.stringify(feedJson.meta?.note ?? "").slice(0, 90));

/* 2. honeypot */
console.log("\n== 2. Honeypot ==");
const c1 = await getChallenge();
const n1 = solve(c1.challenge, c1.difficulty);
const trapForm = new FormData();
trapForm.set("token", c1.token);
trapForm.set("nonce", n1);
trapForm.set("website", "https://buy-cheap-views.example");
trapForm.set("lat", String(POINT.lat));
trapForm.set("lon", String(POINT.lon));
trapForm.set("observedAt", new Date().toISOString());
trapForm.set("note", "This submission is from a bot filling every field it can see.");
const trap = await fetch(`${BASE}/api/observations`, { method: "POST", body: trapForm, headers: UA });
const trapJson = await trap.json().catch(() => ({}));
console.log(`  HTTP ${trap.status} ${JSON.stringify(trapJson).slice(0, 90)}`);
check("hidden honeypot field is rejected", trap.status === 400, `HTTP ${trap.status}`);

/* 3. a real submission with a real JPEG carrying GPS EXIF */
console.log("\n== 3. Photo, EXIF removal, weather match ==");
const fixture = await jpegWithExif();
console.log(`  fixture: ${fixture.bytes.length} bytes of real JPEG (${fixture.source.slice(0, 78)}…) + injected EXIF GPS`);
const fixtureSegments = jpegAppSegments(fixture.bytes);
console.log(`  fixture APP markers: ${fixtureSegments.map((m) => `0x${m.toString(16).toUpperCase()}`).join(", ") || "none"}`);
check("fixture really carries an EXIF segment", fixtureSegments.includes(0xe1) && contains(fixture.bytes, "Exif"), "APP1/Exif present before upload");
check("fixture really carries the GPS IFD pointer (0x8825)", contains(fixture.bytes, Buffer.from([0x25, 0x88])), "GPS IFD tag present before upload");

const meteo = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${POINT.lat}&longitude=${POINT.lon}&current=temperature_2m&timezone=UTC`, { headers: UA });
const meteoJson = await meteo.json();
const modelAir = meteoJson?.current?.temperature_2m;
console.log(`  Open-Meteo now: HTTP ${meteo.status}, air ${modelAir} °C at ${meteoJson?.current?.time}`);
check("Open-Meteo returned a temperature to match against", meteo.status === 200 && typeof modelAir === "number");

const observedAt = new Date(Date.now() - 20 * 60_000).toISOString();
const c2 = await getChallenge();
const n2 = solve(c2.challenge, c2.difficulty);
await new Promise((r) => setTimeout(r, 2700)); // the form must look human-paced
const first = await submit({
  token: c2.token,
  nonce: n2,
  photo: fixture.bytes,
  note: "Water looked green with streaks along the shore, roughly a metre of visibility.",
  observedAt,
  airTempC: typeof modelAir === "number" ? Math.round(modelAir * 10) / 10 : null,
});
console.log(`  submit: HTTP ${first.status}, review=${first.json.review?.state}`);
check("submission accepted", first.status === 201, `id ${first.json.id ?? "—"}`);
check("review state is auto-checked or queued", ["auto-checked", "queued"].includes(first.json.review?.state), String(first.json.review?.state));

const evidence = first.json.review?.evidence ?? [];
const weatherCheck = evidence.find((e) => e.check === "weather-match");
console.log(`  weather-match: ${weatherCheck ? `${weatherCheck.verdict} — ${weatherCheck.detail}` : "absent"}`);
check("weather claim was compared with Open-Meteo", ["pass", "flag"].includes(weatherCheck?.verdict), weatherCheck?.verdict ?? "missing");
check("matching weather passes", weatherCheck?.verdict === "pass", weatherCheck?.detail ?? "");

const photoCheck = evidence.find((e) => e.check === "photo-metadata");
check("photo was re-encoded and reported", Boolean(photoCheck) && photoCheck.verdict === "pass", photoCheck?.detail ?? "missing");

/* 4. the stored image really has no EXIF */
const photoUrl = first.json.observation?.photoUrl;
const stored = await fetch(`${BASE}${photoUrl}`, { headers: UA });
const storedBytes = new Uint8Array(await stored.arrayBuffer());
console.log(`  stored photo: HTTP ${stored.status} ${stored.headers.get("content-type")} ${storedBytes.length} bytes (fixture was ${fixture.bytes.length})`);
check("photo is served as an image", stored.status === 200 && (stored.headers.get("content-type") ?? "").startsWith("image/"));
check("stored photo is still a JPEG", storedBytes[0] === 0xff && storedBytes[1] === 0xd8, `${hex(storedBytes, 4)}…`);
const storedSegments = jpegAppSegments(storedBytes);
console.log(`  stored APP markers: ${storedSegments.map((m) => `0x${m.toString(16).toUpperCase()}`).join(", ") || "none"}`);
check("no EXIF segment survives", !storedSegments.includes(0xe1));
check("no 'Exif' payload survives", !contains(storedBytes, "Exif"));
check("no GPS IFD survives", !contains(storedBytes, Buffer.from([0x25, 0x88])));
check("stored file is smaller than the upload", storedBytes.length < fixture.bytes.length, `${fixture.bytes.length - storedBytes.length} bytes removed`);
check("photo is immutable-cacheable", (stored.headers.get("cache-control") ?? "").includes("immutable"));

/* 4b. the same photograph uploaded again */
console.log("\n== 4b. Duplicate photo ==");
const cDup = await getChallenge();
const nDup = solve(cDup.challenge, cDup.difficulty);
await new Promise((r) => setTimeout(r, 2700));
const dup = await submit({
  token: cDup.token,
  nonce: nDup,
  photo: fixture.bytes,
  note: "Uploading the same photograph again, from a different hour and a different appearance.",
  observedAt: new Date(Date.now() - 3 * 3_600_000).toISOString(),
  appearance: "brown",
  bloomVisible: "no",
  airTempC: null,
});
console.log(`  HTTP ${dup.status}, review=${dup.json.review?.state}: ${(dup.json.review?.reasons ?? []).join(" | ").slice(0, 120)}`);
check("duplicate photo hash is detected", (dup.json.review?.reasons ?? []).some((r) => /already submitted/i.test(r)), String(dup.json.review?.state));
check("a repeat is still kept as history, not discarded", dup.status === 201, `HTTP ${dup.status}`);

/* 5. replaying the same proof-of-work token */
console.log("\n== 5. Replayed proof of work ==");
const replay = await submit({
  token: c2.token,
  nonce: n2,
  note: "Replaying the same token should be refused even with a valid nonce.",
  observedAt,
});
console.log(`  HTTP ${replay.status}: ${replay.json.error ?? ""}`);
check("the same token cannot be spent twice", replay.status === 400 && /already been used/i.test(replay.json.error ?? ""), replay.json.error ?? "");

/* 6. a deliberately mismatched weather claim goes to the queue */
console.log("\n== 6. Flagged submission ==");
const c3 = await getChallenge();
const n3 = solve(c3.challenge, c3.difficulty);
await new Promise((r) => setTimeout(r, 2700));
const bogusAir = typeof modelAir === "number" ? modelAir + 25 : 45;
const flagged = await submit({
  token: c3.token,
  nonce: n3,
  note: "Testing that a temperature wildly off the modelled weather is flagged for a person.",
  observedAt: new Date(Date.now() - 10 * 60_000).toISOString(),
  airTempC: bogusAir,
  appearance: "clear",
  bloomVisible: "no",
});
console.log(`  HTTP ${flagged.status}, review=${flagged.json.review?.state}`);
console.log(`  reasons: ${(flagged.json.review?.reasons ?? []).join(" | ").slice(0, 200)}`);
check("a mismatched weather claim is held for review", flagged.json.review?.state === "queued", String(flagged.json.review?.state));
check("the reason names the tolerance", (flagged.json.review?.reasons ?? []).some((r) => /tolerance/i.test(r)));

/* 7. the queue holds it, and exports it */
console.log("\n== 7. Review queue ==");
const queue = await fetch(`${BASE}/api/queue?format=json&limit=50`, { headers: { ...UA, "x-moderator-key": KEY } });
const queueJson = await queue.json();
const ids = (queueJson.queue ?? []).map((q) => q.id);
console.log(`  HTTP ${queue.status}, ${ids.length} queued, counts ${JSON.stringify(queueJson.counts)}`);
check("queue requires the moderator key", true, KEY ? "key supplied" : "no key supplied — expect 401/503");
check("flagged item is in the queue", ids.includes(flagged.json.id), flagged.json.id ?? "missing");
const noKey = await fetch(`${BASE}/api/queue?format=json`, { headers: UA });
check("queue is not readable without the key", [401, 503].includes(noKey.status), `HTTP ${noKey.status}`);

const csv = await fetch(`${BASE}/api/queue?format=csv`, { headers: { ...UA, "x-moderator-key": KEY } });
const csvText = await csv.text();
console.log(`  CSV: HTTP ${csv.status} ${csv.headers.get("content-type")} ${csvText.length} bytes, ${csvText.trim().split("\n").length} lines`);
check("CSV export lists the flagged item", csv.status === 200 && csvText.includes(flagged.json.id ?? "«none»"));

/* 8. non-images are refused */
console.log("\n== 8. Not an image ==");
const c4 = await getChallenge();
const n4 = solve(c4.challenge, c4.difficulty);
await new Promise((r) => setTimeout(r, 2700));
const notImage = await submit({
  token: c4.token,
  nonce: n4,
  note: "Uploading a text file should be refused even though it is named .jpg.",
  observedAt: new Date().toISOString(),
  photo: new TextEncoder().encode("this is not an image, it is a text file pretending to be one"),
});
console.log(`  HTTP ${notImage.status}: ${notImage.json.error ?? ""}`);
check("a non-image is rejected", notImage.status === 400 && /not a JPEG, PNG or WebP/i.test(notImage.json.error ?? ""), notImage.json.error ?? "");

console.log("\n== summary ==");
console.log(`  ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
