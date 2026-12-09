"use client";

import { useState } from "react";
import { GENERA } from "@/lib/genera";
import type { Site, SitePayload } from "@/lib/types";

const WATER_TYPES = ["marine", "brackish", "hypersaline", "alkaline", "freshwater", "hot spring", "meltwater", "unknown"];

function parseSources(text: string): { label: string; url: string }[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [label, url] = line.split("|").map((s) => s.trim());
      return url ? { label: label || url, url } : { label: line, url: line.startsWith("http") ? line : "" };
    })
    .filter((s) => s.url.startsWith("http"));
}

const numOrNull = (v: string): number | null => (v.trim() === "" ? null : Number(v));

export default function SiteDialog({
  mode,
  site,
  lat,
  lon,
  onClose,
  onSaved,
}: {
  mode: "create" | "edit";
  site?: Site | null;
  lat: number;
  lon: number;
  onClose: () => void;
  onSaved: (site: Site, isNew: boolean) => void;
}) {
  const [editor, setEditor] = useState(() => (typeof window === "undefined" ? "" : window.localStorage.getItem("phycolens.rater") || ""));
  const [name, setName] = useState(site?.name ?? "");
  const [latv, setLatv] = useState(String(site?.lat ?? lat.toFixed(4)));
  const [lonv, setLonv] = useState(String(site?.lon ?? lon.toFixed(4)));
  const [habitat, setHabitat] = useState(site?.habitat ?? "");
  const [description, setDescription] = useState(site?.description ?? "");
  const [speciesObserved, setSpeciesObserved] = useState(site?.speciesObserved ?? "");
  const [waterType, setWaterType] = useState(String(site?.waterType ?? "unknown"));
  const [summary, setSummary] = useState("");
  const [salMin, setSalMin] = useState(site?.salinityMinPsu != null ? String(site.salinityMinPsu) : "");
  const [salMax, setSalMax] = useState(site?.salinityMaxPsu != null ? String(site.salinityMaxPsu) : "");
  const [salTypical, setSalTypical] = useState(site?.salinityTypicalPsu != null ? String(site.salinityTypicalPsu) : "");
  const [obsSal, setObsSal] = useState(site?.observedSalinityPsu != null ? String(site.observedSalinityPsu) : "");
  const [tempMin, setTempMin] = useState(site?.tempMinC != null ? String(site.tempMinC) : "");
  const [tempMax, setTempMax] = useState(site?.tempMaxC != null ? String(site.tempMaxC) : "");
  const [obsTemp, setObsTemp] = useState(site?.observedTempC != null ? String(site.observedTempC) : "");
  const [phMin, setPhMin] = useState(site?.phMin != null ? String(site.phMin) : "");
  const [phMax, setPhMax] = useState(site?.phMax != null ? String(site.phMax) : "");
  const [genera, setGenera] = useState<Record<string, number>>(site?.genera ?? {});
  const [sourcesText, setSourcesText] = useState((site?.sources ?? []).map((s) => `${s.label} | ${s.url}`).join("\n"));
  const [linksText, setLinksText] = useState((site?.links ?? []).map((s) => `${s.label} | ${s.url}`).join("\n"));
  const [photosText, setPhotosText] = useState((site?.photos ?? []).join("\n"));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const filledGenera = Object.entries(genera).filter(([, n]) => Number(n) > 0);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      if (editor.trim()) window.localStorage.setItem("phycolens.rater", editor.trim());
      const changes: Partial<SitePayload> & Record<string, unknown> = {
        name,
        lat: Number(latv),
        lon: Number(lonv),
        habitat,
        description,
        speciesObserved,
        waterType,
        genera,
        salinityMinPsu: numOrNull(salMin),
        salinityMaxPsu: numOrNull(salMax),
        salinityTypicalPsu: numOrNull(salTypical),
        observedSalinityPsu: numOrNull(obsSal),
        tempMinC: numOrNull(tempMin),
        tempMaxC: numOrNull(tempMax),
        observedTempC: numOrNull(obsTemp),
        phMin: numOrNull(phMin),
        phMax: numOrNull(phMax),
        sources: parseSources(sourcesText),
        links: parseSources(linksText),
        photos: photosText
          .split("\n")
          .map((s) => s.trim())
          .filter((s) => s.startsWith("http")),
      };

      const res =
        mode === "edit" && site
          ? await fetch(`/api/sites/${site.slug}`, {
              method: "PATCH",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ revision: site.currentRevision, editor, summary: summary || "Updated site details", changes }),
            })
          : await fetch("/api/sites", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ ...changes, editor, summary: summary || "New community site" }),
            });

      const data = await res.json();
      if (!res.ok) {
        const failed = Array.isArray(data.review?.rules)
          ? data.review.rules
              .filter((rule: any) => rule.pass === false)
              .map((rule: any) => `${rule.title}: ${rule.reason}`)
              .join(" ")
          : "";
        throw new Error(failed ? `${data.error} ${failed}` : data.error || "Save failed");
      }
      onSaved(data.site as Site, mode === "create");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setBusy(false);
    }
  };

  const input = "w-full rounded border border-line bg-panel px-2 py-1.5 text-[11px] text-foam placeholder:text-mist/35 focus:border-aqua/60 focus:outline-none";
  const label = "mb-1 block text-[10px] uppercase tracking-wider text-mist/60";

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-abyss/75 p-0 backdrop-blur-sm md:items-center md:p-6">
      <div className="glass flex max-h-[92dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl md:rounded-xl">
        <div className="flex items-center justify-between border-b border-line/80 px-4 py-3">
          <div>
            <h2 className="text-sm font-semibold text-foam">{mode === "edit" ? "Edit site" : "Add a site"}</h2>
            <p className="text-[10px] text-mist/60">
              {mode === "edit" ? "Saves a new revision with a diff — nothing is overwritten." : "Undiscovered or remote places are the point. Cite a source and give real coordinates."}
            </p>
          </div>
          <button type="button" onClick={onClose} className="rounded p-1 text-mist hover:bg-line/40 hover:text-foam" aria-label="Close">
            ✕
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
          <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
            <div className="col-span-2 md:col-span-2">
              <label className={label} htmlFor="site-name">Site name</label>
              <input id="site-name" className={input} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Salt pan 12 km NE of Walvis Bay" maxLength={120} />
            </div>
            <div>
              <label className={label} htmlFor="site-lat">Latitude</label>
              <input id="site-lat" className={`${input} tabular`} value={latv} onChange={(e) => setLatv(e.target.value)} inputMode="decimal" />
            </div>
            <div>
              <label className={label} htmlFor="site-lon">Longitude</label>
              <input id="site-lon" className={`${input} tabular`} value={lonv} onChange={(e) => setLonv(e.target.value)} inputMode="decimal" />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
            <div>
              <label className={label} htmlFor="site-editor">Your name or handle</label>
              <input id="site-editor" className={input} value={editor} onChange={(e) => setEditor(e.target.value)} placeholder="Shown in the revision history" maxLength={60} />
            </div>
            <div>
              <label className={label} htmlFor="site-water">Water type</label>
              <select id="site-water" className={input} value={waterType} onChange={(e) => setWaterType(e.target.value)}>
                {WATER_TYPES.map((w) => (
                  <option key={w} value={w} className="bg-panel">
                    {w}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className={label} htmlFor="site-habitat">Habitat (one line)</label>
            <input id="site-habitat" className={input} value={habitat} onChange={(e) => setHabitat(e.target.value)} placeholder="Hypersaline salt pan, 60 cm deep, evaporites" maxLength={300} />
          </div>

          <div>
            <label className={label} htmlFor="site-desc">Habitat description</label>
            <textarea id="site-desc" className={`${input} resize-y`} rows={4} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What you saw, when, water colour, access, how you sampled…" maxLength={4000} />
          </div>

          <div>
            <label className={label} htmlFor="site-species">Species observed</label>
            <input id="site-species" className={input} value={speciesObserved} onChange={(e) => setSpeciesObserved(e.target.value)} placeholder="e.g. Dunaliella salina (red bloom), Artemia present" maxLength={600} />
          </div>

          <div>
            <span className={label}>Target genera observed (count of records / observations)</span>
            <div className="flex flex-wrap gap-1.5">
              {GENERA.map((g) => {
                const count = genera[g.id] ?? 0;
                const active = count > 0;
                return (
                  <div key={g.id} className={`flex items-center gap-1 rounded border px-1.5 py-1 text-[10px] ${active ? "border-aqua/50 bg-aqua/10 text-aqua" : "border-line text-mist/60"}`}>
                    <button
                      type="button"
                      onClick={() =>
                        setGenera((prev) => {
                          const next = { ...prev };
                          if (active) delete next[g.id];
                          else next[g.id] = 1;
                          return next;
                        })
                      }
                    >
                      {g.short}
                    </button>
                    {active ? (
                      <input
                        aria-label={`${g.short} count`}
                        className="tabular w-10 rounded bg-panel px-1 py-0.5 text-[10px] text-foam"
                        value={count}
                        onChange={(e) => setGenera((prev) => ({ ...prev, [g.id]: Number(e.target.value) || 0 }))}
                        inputMode="numeric"
                      />
                    ) : null}
                  </div>
                );
              })}
            </div>
            <p className="mt-1 text-[9px] text-mist/45">{filledGenera.length} genus field{filledGenera.length === 1 ? "" : "s"} set.</p>
          </div>

          <details className="rounded border border-line/60 bg-deep/40 px-2.5 py-2">
            <summary className="text-[10px] uppercase tracking-wider text-mist/70">Measurements (optional, all real units)</summary>
            <div className="mt-2 grid grid-cols-2 gap-2 md:grid-cols-4">
              <div>
                <label className={label} htmlFor="sal-min">Salinity min (PSU)</label>
                <input id="sal-min" className={`${input} tabular`} value={salMin} onChange={(e) => setSalMin(e.target.value)} inputMode="decimal" />
              </div>
              <div>
                <label className={label} htmlFor="sal-max">Salinity max (PSU)</label>
                <input id="sal-max" className={`${input} tabular`} value={salMax} onChange={(e) => setSalMax(e.target.value)} inputMode="decimal" />
              </div>
              <div>
                <label className={label} htmlFor="sal-typ">Salinity typical</label>
                <input id="sal-typ" className={`${input} tabular`} value={salTypical} onChange={(e) => setSalTypical(e.target.value)} inputMode="decimal" />
              </div>
              <div>
                <label className={label} htmlFor="sal-obs">Observed salinity</label>
                <input id="sal-obs" className={`${input} tabular`} value={obsSal} onChange={(e) => setObsSal(e.target.value)} inputMode="decimal" />
              </div>
              <div>
                <label className={label} htmlFor="temp-min">Temp min (°C)</label>
                <input id="temp-min" className={`${input} tabular`} value={tempMin} onChange={(e) => setTempMin(e.target.value)} inputMode="decimal" />
              </div>
              <div>
                <label className={label} htmlFor="temp-max">Temp max (°C)</label>
                <input id="temp-max" className={`${input} tabular`} value={tempMax} onChange={(e) => setTempMax(e.target.value)} inputMode="decimal" />
              </div>
              <div>
                <label className={label} htmlFor="temp-obs">Observed temp (°C)</label>
                <input id="temp-obs" className={`${input} tabular`} value={obsTemp} onChange={(e) => setObsTemp(e.target.value)} inputMode="decimal" />
              </div>
              <div className="grid grid-cols-2 gap-1">
                <div>
                  <label className={label} htmlFor="ph-min">pH min</label>
                  <input id="ph-min" className={`${input} tabular`} value={phMin} onChange={(e) => setPhMin(e.target.value)} inputMode="decimal" />
                </div>
                <div>
                  <label className={label} htmlFor="ph-max">pH max</label>
                  <input id="ph-max" className={`${input} tabular`} value={phMax} onChange={(e) => setPhMax(e.target.value)} inputMode="decimal" />
                </div>
              </div>
            </div>
          </details>

          <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
            <div>
              <label className={label} htmlFor="site-sources">Sources — one per line, &quot;Label | https://…&quot;</label>
              <textarea id="site-sources" className={`${input} resize-y`} rows={3} value={sourcesText} onChange={(e) => setSourcesText(e.target.value)} placeholder="Paper or dataset | https://doi.org/…" />
            </div>
            <div>
              <label className={label} htmlFor="site-links">Other links / photos</label>
              <textarea id="site-links" className={`${input} resize-y`} rows={2} value={linksText} onChange={(e) => setLinksText(e.target.value)} placeholder="Field notes | https://…" />
              <input className={`${input} mt-1`} value={photosText} onChange={(e) => setPhotosText(e.target.value)} placeholder="Photo URL (one per line)" />
            </div>
          </div>

          <div>
            <label className={label} htmlFor="site-summary">Edit summary</label>
            <input id="site-summary" className={input} value={summary} onChange={(e) => setSummary(e.target.value)} placeholder="What changed and why" maxLength={300} />
          </div>

          {error ? <div className="rounded border border-rose/40 bg-rose/10 px-2.5 py-2 text-[11px] text-rose">{error}</div> : null}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-line/80 px-4 py-2.5">
          <p className="text-[9px] leading-snug text-mist/45">
            Coordinates are saved as given. Salinity in PSU, temperature in °C. Links must be http(s).
          </p>
          <div className="flex gap-1.5">
            <button type="button" onClick={onClose} className="rounded border border-line px-3 py-1.5 text-[11px] text-mist hover:text-foam">
              Cancel
            </button>
            <button type="button" onClick={submit} disabled={busy || name.trim().length < 3} className="rounded bg-aqua px-3 py-1.5 text-[11px] font-semibold text-abyss hover:brightness-110 disabled:opacity-40">
              {busy ? "Saving…" : mode === "edit" ? "Save revision" : "Create site"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
