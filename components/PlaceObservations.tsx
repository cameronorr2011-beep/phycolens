"use client";

import { useEffect, useMemo, useState } from "react";
import { APPEARANCE_LABELS, REVIEW_LABELS, relativeTime, type Appearance } from "@/lib/observations/model";

export interface PanelObservation {
  id: string;
  observedAt: string;
  observedAgo: string;
  note: string;
  appearance: Appearance | null;
  bloomVisible: boolean | null;
  waterName: string | null;
  measurements: { waterTempC: number | null; airTempC: number | null; clarityM: number | null; chlorophyllUgL: number | null };
  photoUrl: string | null;
  review: { state: "auto-checked" | "queued" | "approved" | "rejected"; reasons: string[] };
  weather: {
    time?: string;
    airTempC?: number | null;
    windKph?: number | null;
    precipitationMm?: number | null;
    waterTempC?: number | null;
    waveHeightM?: number | null;
    source?: string;
  } | null;
}

export interface PanelContext {
  weather: { time: string; airTempC: number | null; windKph: number | null; waterTempC: number | null; source: string; fetchedAt: string } | null;
  chlorophyll: { available: boolean; medianMgM3: number | null; date: string | null; dataset: string; resolutionKm: number; note: string } | null;
  imagery: { layer: string; date: string; url: string } | null;
}

interface Props {
  place: { lat: number; lon: number; label: string };
  initial: PanelObservation[];
  initialContext: PanelContext | null;
}

function firstHex(bytes: Uint8Array, chars: number): string {
  let out = "";
  for (const b of bytes) {
    out += b.toString(16).padStart(2, "0");
    if (out.length >= chars) break;
  }
  return out.slice(0, chars);
}

/** Browser-side proof of work: find a nonce whose digest starts with zeroes. */
async function solveChallenge(challenge: string, difficulty: number, onProgress: (n: number) => void): Promise<string> {
  const target = "0".repeat(difficulty);
  const encoder = new TextEncoder();
  let nonce = 0;
  for (;;) {
    const digest = await crypto.subtle.digest("SHA-256", encoder.encode(`${challenge}:${nonce}`));
    if (firstHex(new Uint8Array(digest), difficulty) === target) return String(nonce);
    nonce += 1;
    if (nonce % 400 === 0) {
      onProgress(nonce);
      await new Promise((r) => setTimeout(r, 0)); // keep the page responsive
    }
  }
}

const fieldClass =
  "w-full rounded-md border border-line bg-deep px-2.5 py-2 text-[13px] text-foam outline-none placeholder:text-mist/50 focus:border-aqua/60";
const labelClass = "mb-1 block text-[10px] font-semibold uppercase tracking-[0.12em] text-mist";

export function PlaceObservations({ place, initial, initialContext }: Props) {
  const [items, setItems] = useState<PanelObservation[]>(initial);
  const [context] = useState<PanelContext | null>(initialContext);
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState<null | string>(null);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [note, setNote] = useState("");
  const [appearance, setAppearance] = useState<Appearance | "">("");
  const [bloom, setBloom] = useState<"" | "yes" | "no">("");
  const [severity, setSeverity] = useState("");
  const [waterTempC, setWaterTempC] = useState("");
  const [airTempC, setAirTempC] = useState("");
  const [clarityM, setClarityM] = useState("");
  const [chlorophyllUgL, setChlorophyllUgL] = useState("");
  const [quotedLabel, setQuotedLabel] = useState("");
  const [quotedUrl, setQuotedUrl] = useState("");
  const [observedAt, setObservedAt] = useState(() => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16));
  const [honeypot, setHoneypot] = useState("");

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);

  const ageLine = useMemo(() => (items[0] ? `newest ${relativeTime(items[0].observedAt, now)}` : "nothing recorded here yet"), [items, now]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setMessage(null);
    setBusy("Requesting a challenge…");
    try {
      const challengeRes = await fetch("/api/observations/pow", { method: "POST" });
      const challenge = await challengeRes.json();
      if (!challengeRes.ok) throw new Error(challenge.error ?? "Could not start the form.");

      setBusy("Working out the anti-spam proof…");
      const nonce = await solveChallenge(challenge.challenge, challenge.difficulty, (n) => setBusy(`Working out the anti-spam proof… ${n} tries`));

      setBusy("Sending…");
      const form = new FormData();
      form.set("token", challenge.token);
      form.set("nonce", nonce);
      form.set("website", honeypot); // hidden from people; filled only by bots
      form.set("lat", String(place.lat));
      form.set("lon", String(place.lon));
      form.set("observedAt", new Date(observedAt).toISOString());
      form.set("timezone", Intl.DateTimeFormat().resolvedOptions().timeZone ?? "UTC");
      form.set("note", note);
      if (appearance) form.set("appearance", appearance);
      if (bloom) form.set("bloomVisible", bloom);
      if (severity) form.set("severity", severity);
      if (waterTempC) form.set("waterTempC", waterTempC);
      if (airTempC) form.set("airTempC", airTempC);
      if (clarityM) form.set("clarityM", clarityM);
      if (chlorophyllUgL) form.set("chlorophyllUgL", chlorophyllUgL);
      if (quotedLabel) form.set("quoted", JSON.stringify([{ label: quotedLabel, url: quotedUrl || null }]));
      const fileInput = (event.target as HTMLFormElement).elements.namedItem("photo") as HTMLInputElement | null;
      const file = fileInput?.files?.[0];
      if (file) form.set("photo", file);

      const res = await fetch("/api/observations", { method: "POST", body: form });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Submission failed.");

      if (json.observation) setItems((prev) => [json.observation as PanelObservation, ...prev]);
      setMessage({
        kind: "ok",
        text:
          json.review.state === "auto-checked"
            ? "Saved. It is shown as unreviewed, auto-checked."
            : `Saved, but held for review: ${json.review.reasons.join(" ")}`,
      });
      setNote("");
      setQuotedLabel("");
      setQuotedUrl("");
      setWaterTempC("");
      setAirTempC("");
      setClarityM("");
      setChlorophyllUgL("");
      setBloom("");
      setAppearance("");
      setSeverity("");
      if (fileInput) fileInput.value = "";
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "Submission failed." });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex w-full min-w-0 flex-col gap-4">
      <header className="flex min-w-0 flex-col gap-1">
        <h1 className="text-lg font-semibold text-foam">{place.label}</h1>
        <p className="text-[12px] text-mist">
          {items.length} observation{items.length === 1 ? "" : "s"} · {ageLine} · {place.lat.toFixed(4)}, {place.lon.toFixed(4)}
        </p>
        <p className="text-[11px] leading-relaxed text-mist/80">
          Everything below is one person&apos;s dated observation. None of it is a permanent condition of this water, and old entries stay as history.
        </p>
      </header>

      {/* Observed by a person */}
      <section className="flex min-w-0 flex-col gap-3 rounded-lg border border-line border-l-2 border-l-aqua bg-panel/60 p-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-[11px] font-semibold uppercase tracking-[0.16em] text-aqua">Observed by a person</h2>
          <span className="text-[10px] uppercase tracking-[0.12em] text-mist">dated entries, newest first</span>
        </div>

        {items.length === 0 ? (
          <p className="text-[12px] text-mist">No observations recorded here yet. Be the first — your entry stays as history.</p>
        ) : (
          <ul className="flex min-w-0 flex-col gap-3">
            {items.map((o) => (
              <li key={o.id} className="flex min-w-0 flex-col gap-2 rounded-md border border-line/70 bg-deep/60 p-2.5">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px]">
                  <span className="font-semibold text-foam">{relativeTime(o.observedAt, now)}</span>
                  <span className="text-mist">{new Date(o.observedAt).toISOString().slice(0, 16).replace("T", " ")} UTC</span>
                  <span className="rounded-full border border-line px-1.5 py-0.5 text-[9px] uppercase tracking-[0.1em] text-mist">
                    {REVIEW_LABELS[o.review.state]}
                  </span>
                </div>
                {o.photoUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={o.photoUrl} alt={`Photograph attached to the observation from ${new Date(o.observedAt).toISOString().slice(0, 10)}`} className="max-h-56 w-full max-w-full rounded border border-line object-cover" />
                ) : null}
                <p className="whitespace-pre-line break-words text-[13px] leading-relaxed text-foam/90">{o.note}</p>
                {o.appearance || o.bloomVisible != null || o.measurements.waterTempC != null || o.measurements.chlorophyllUgL != null ? (
                  <div className="flex flex-wrap gap-1.5 text-[10px]">
                    {o.appearance ? <span className="rounded border border-line px-1.5 py-0.5 text-mist">{APPEARANCE_LABELS[o.appearance]}</span> : null}
                    {o.bloomVisible === true ? <span className="rounded border border-amber/40 px-1.5 py-0.5 text-amber">bloom visible</span> : null}
                    {o.bloomVisible === false ? <span className="rounded border border-line px-1.5 py-0.5 text-mist">no bloom</span> : null}
                    {o.measurements.waterTempC != null ? <span className="rounded border border-line px-1.5 py-0.5 text-mist">water {o.measurements.waterTempC} °C</span> : null}
                    {o.measurements.clarityM != null ? <span className="rounded border border-line px-1.5 py-0.5 text-mist">clarity {o.measurements.clarityM} m</span> : null}
                    {o.measurements.chlorophyllUgL != null ? <span className="rounded border border-violet/40 px-1.5 py-0.5 text-violet">their chlorophyll {o.measurements.chlorophyllUgL} µg/L</span> : null}
                  </div>
                ) : null}
                {o.weather?.airTempC != null ? (
                  <p className="text-[10px] text-mist/80">
                    Modelled weather at that hour ({o.weather.source ?? "Open-Meteo"}): air {o.weather.airTempC} °C
                    {o.weather.windKph != null ? `, wind ${o.weather.windKph} km/h` : ""}
                    {o.weather.precipitationMm != null ? `, rain ${o.weather.precipitationMm} mm` : ""}
                    {o.weather.waterTempC != null ? `, water ${o.weather.waterTempC} °C` : ""}
                  </p>
                ) : null}
                {o.review.state === "queued" && o.review.reasons.length ? (
                  <p className="text-[10px] text-amber">Held for review: {o.review.reasons[0]}</p>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Measured by satellite — deliberately a separate, differently coloured block */}
      <section className="flex min-w-0 flex-col gap-2 rounded-lg border border-line border-l-2 border-l-violet bg-panel/40 p-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-[11px] font-semibold uppercase tracking-[0.16em] text-violet">Measured by satellite</h2>
          <span className="text-[10px] uppercase tracking-[0.12em] text-mist">not a person&apos;s observation</span>
        </div>
        <p className="text-[11px] leading-relaxed text-mist">
          These numbers come from models and sensors, not from anyone looking at the water. They are context for the entries above, never a condition of them.
        </p>
        <dl className="grid grid-cols-1 gap-2 text-[11px] sm:grid-cols-2">
          <div className="min-w-0 rounded border border-line/70 p-2">
            <dt className="text-[9px] uppercase tracking-[0.12em] text-mist">Atmospheric model</dt>
            <dd className="text-foam">
              {context?.weather?.airTempC != null ? `${context.weather.airTempC} °C air` : "unavailable"}
              {context?.weather?.waterTempC != null ? ` · ${context.weather.waterTempC} °C water` : ""}
            </dd>
            <dd className="mt-0.5 text-[9px] text-mist">{context?.weather ? `${context.weather.source}, hour ${context.weather.time}` : "no model hour"}</dd>
          </div>
          <div className="min-w-0 rounded border border-line/70 p-2">
            <dt className="text-[9px] uppercase tracking-[0.12em] text-mist">Ocean colour (chlorophyll)</dt>
            <dd className="text-foam">
              {context?.chlorophyll?.available && context.chlorophyll.medianMgM3 != null
                ? `${context.chlorophyll.medianMgM3} mg/m³ median`
                : "no value here"}
            </dd>
            <dd className="mt-0.5 text-[9px] text-mist">
              {context?.chlorophyll?.available
                ? `${context.chlorophyll.dataset}, ${context.chlorophyll.resolutionKm} km, ${context.chlorophyll.date}`
                : context?.chlorophyll?.note ?? "CoastWatch covers the ocean, not inland lakes."}
            </dd>
          </div>
          <div className="min-w-0 rounded border border-line/70 p-2 sm:col-span-2">
            <dt className="text-[9px] uppercase tracking-[0.12em] text-mist">Imagery date available</dt>
            <dd className="text-foam">{context?.imagery ? `${context.imagery.layer} — ${context.imagery.date}` : "no recent imagery confirmed"}</dd>
            <dd className="mt-0.5 break-all text-[9px] text-mist">{context?.imagery?.url ?? "NASA GIBS WMTS"}</dd>
          </div>
        </dl>
      </section>

      {/* Submit */}
      <form onSubmit={submit} className="flex min-w-0 flex-col gap-3 rounded-lg border border-line bg-panel/60 p-3">
        <h2 className="text-[11px] font-semibold uppercase tracking-[0.16em] text-foam">Add an observation</h2>

        {/* Honeypot: off-screen, not focusable, not announced. */}
        <div aria-hidden="true" className="pointer-events-none absolute -left-[9999px] h-0 w-0 overflow-hidden opacity-0">
          <label htmlFor="website">Website</label>
          <input id="website" name="website" tabIndex={-1} autoComplete="off" value={honeypot} onChange={(e) => setHoneypot(e.target.value)} />
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <div>
            <label className={labelClass} htmlFor="observedAt">When did you see it?</label>
            <input id="observedAt" type="datetime-local" className={fieldClass} value={observedAt} max={new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16)} onChange={(e) => setObservedAt(e.target.value)} required />
          </div>
          <div>
            <label className={labelClass} htmlFor="photo">Photo (optional)</label>
            <input id="photo" name="photo" type="file" accept="image/jpeg,image/png,image/webp" className="w-full text-[11px] text-mist file:mr-2 file:rounded file:border file:border-line file:bg-deep file:px-2 file:py-1 file:text-[11px] file:text-foam" />
          </div>
        </div>

        <div>
          <label className={labelClass} htmlFor="note">What did you see?</label>
          <textarea id="note" className={fieldClass} rows={3} maxLength={1200} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Water was green with streaks along the shore; a few centimetres of visibility…" required />
        </div>

        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          <div>
            <label className={labelClass} htmlFor="appearance">Appearance</label>
            <select id="appearance" className={fieldClass} value={appearance} onChange={(e) => setAppearance(e.target.value as Appearance | "")}>
              <option value="">not stated</option>
              {(Object.keys(APPEARANCE_LABELS) as Appearance[]).map((k) => (
                <option key={k} value={k}>{APPEARANCE_LABELS[k]}</option>
              ))}
            </select>
          </div>
          <div>
            <label className={labelClass} htmlFor="bloom">Visible bloom?</label>
            <select id="bloom" className={fieldClass} value={bloom} onChange={(e) => setBloom(e.target.value as "" | "yes" | "no")}>
              <option value="">not stated</option>
              <option value="yes">yes</option>
              <option value="no">no</option>
            </select>
          </div>
          <div>
            <label className={labelClass} htmlFor="severity">Severity 1–5</label>
            <input id="severity" type="number" min={1} max={5} className={fieldClass} value={severity} onChange={(e) => setSeverity(e.target.value)} />
          </div>
          <div>
            <label className={labelClass} htmlFor="waterTempC">Water °C</label>
            <input id="waterTempC" type="number" step="0.1" className={fieldClass} value={waterTempC} onChange={(e) => setWaterTempC(e.target.value)} />
          </div>
          <div>
            <label className={labelClass} htmlFor="airTempC">Air °C</label>
            <input id="airTempC" type="number" step="0.1" className={fieldClass} value={airTempC} onChange={(e) => setAirTempC(e.target.value)} />
          </div>
          <div>
            <label className={labelClass} htmlFor="clarityM">Clarity m</label>
            <input id="clarityM" type="number" step="0.1" className={fieldClass} value={clarityM} onChange={(e) => setClarityM(e.target.value)} />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <div>
            <label className={labelClass} htmlFor="chlorophyllUgL">Your chlorophyll (µg/L)</label>
            <input id="chlorophyllUgL" type="number" step="0.1" className={fieldClass} value={chlorophyllUgL} onChange={(e) => setChlorophyllUgL(e.target.value)} />
          </div>
          <div>
            <label className={labelClass} htmlFor="quotedLabel">Source for that number</label>
            <input id="quotedLabel" className={fieldClass} value={quotedLabel} onChange={(e) => setQuotedLabel(e.target.value)} placeholder="e.g. hand-held meter, lab kit" />
          </div>
          <div>
            <label className={labelClass} htmlFor="quotedUrl">Source link (optional)</label>
            <input id="quotedUrl" type="url" className={fieldClass} value={quotedUrl} onChange={(e) => setQuotedUrl(e.target.value)} placeholder="https://…" />
          </div>
        </div>

        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-[10px] leading-relaxed text-mist">
            Photos are re-encoded without EXIF or GPS before storage. No account, no captcha — the form does a short proof of work instead.
          </p>
          <button
            type="submit"
            disabled={busy != null}
            className="w-full shrink-0 rounded-md border border-aqua/50 bg-aqua/10 px-3 py-2 text-[12px] font-semibold text-aqua disabled:opacity-60 sm:w-auto"
          >
            {busy ?? "Submit observation"}
          </button>
        </div>
        {message ? (
          <p className={`text-[11px] ${message.kind === "ok" ? "text-aqua" : "text-rose"}`} role="status">
            {message.text}
          </p>
        ) : null}
      </form>
    </div>
  );
}
