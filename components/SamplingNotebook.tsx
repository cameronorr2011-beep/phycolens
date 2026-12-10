"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  SAMPLING_CSV_NOTE,
  SAMPLING_EMPTY_MESSAGE,
  browserStorage,
  buildSamplesCsv,
  clearNotebook,
  distanceKm,
  draftFromRecord,
  emptyDraft,
  formatDistance,
  formatObservedAt,
  formatPoint,
  localDateTimeValue,
  makeSampleRecord,
  readNotebook,
  sortSamples,
  updateSampleRecord,
  validateSampleDraft,
  writeNotebook,
  type SampleDraft,
  type SampleErrors,
  type SampleRecord,
} from "@/lib/sampling-notebook";
import { Badge, Section } from "./ui";

export interface SatelliteComparison {
  value: string;
  date: string;
  source: string;
}

function newId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `sample-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function fieldError(errors: SampleErrors, field: keyof SampleDraft): string | null {
  return errors[field] ?? null;
}

export default function SamplingNotebook({
  lat,
  lon,
  satellite,
}: {
  lat: number;
  lon: number;
  /** The satellite side is display-only. A sample never writes to it. */
  satellite: SatelliteComparison | null;
}) {
  const [records, setRecords] = useState<SampleRecord[] | null>(null);
  const [draft, setDraft] = useState<SampleDraft>(() => emptyDraft());
  const [editingId, setEditingId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [errors, setErrors] = useState<SampleErrors>({});
  const [storageNote, setStorageNote] = useState<string | null>(null);

  useEffect(() => {
    setRecords(readNotebook(browserStorage()));
  }, []);

  const sorted = useMemo(() => sortSamples(records ?? []), [records]);
  const latest = sorted[0] ?? null;
  const editingRecord = editingId ? sorted.find((record) => record.id === editingId) ?? null : null;
  const formPoint = editingRecord ? { lat: editingRecord.lat, lon: editingRecord.lon } : { lat, lon };
  const count = records?.length ?? 0;
  const csvHref =
    records && records.length
      ? `data:text/csv;charset=utf-8,${encodeURIComponent(buildSamplesCsv(records))}`
      : null;

  function setField<Field extends keyof SampleDraft>(field: Field, value: SampleDraft[Field]) {
    setDraft((current) => ({ ...current, [field]: value }));
    setErrors((current) => ({ ...current, [field]: undefined }));
  }

  function openAdd() {
    setDraft(emptyDraft());
    setEditingId(null);
    setErrors({});
    setShowForm(true);
  }

  function openEdit(record: SampleRecord) {
    setDraft(draftFromRecord(record));
    setEditingId(record.id);
    setErrors({});
    setShowForm(true);
  }

  function closeForm() {
    setShowForm(false);
    setEditingId(null);
    setErrors({});
  }

  function commit(next: SampleRecord[]) {
    const ordered = sortSamples(next);
    setRecords(ordered);
    const saved = writeNotebook(browserStorage(), ordered);
    setStorageNote(
      saved
        ? null
        : "This browser did not let the notebook save. The record is still in this tab, but it will be lost when the page reloads.",
    );
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const checked = validateSampleDraft(draft, new Date());
    if (!checked.ok) {
      setErrors(checked.errors);
      return;
    }
    const current = records ?? [];
    const existing = editingId ? current.find((record) => record.id === editingId) : null;
    if (editingId && !existing) {
      setErrors({ siteName: "This sample is no longer in the notebook. Close the form and add it again." });
      return;
    }
    if (existing) {
      const updated = updateSampleRecord(existing, draft, new Date());
      if (!updated.ok) {
        setErrors(updated.errors);
        return;
      }
      commit(current.map((record) => (record.id === existing.id ? updated.record : record)));
    } else {
      const record = makeSampleRecord(checked.value, { lat, lon }, newId(), new Date().toISOString());
      commit([...current, record]);
    }
    setDraft(emptyDraft());
    setEditingId(null);
    setShowForm(false);
    setErrors({});
  }

  function remove(record: SampleRecord) {
    if (typeof window !== "undefined" && !window.confirm(`Delete the sample at ${record.siteName}? This cannot be undone.`)) return;
    const next = (records ?? []).filter((entry) => entry.id !== record.id);
    commit(next);
    if (editingId === record.id) closeForm();
  }

  function removeAll() {
    if (!count) return;
    if (
      typeof window !== "undefined" &&
      !window.confirm(`Delete all ${count} saved sample${count === 1 ? "" : "s"} from this device? This cannot be undone.`)
    ) {
      return;
    }
    const cleared = clearNotebook(browserStorage());
    setRecords([]);
    setStorageNote(cleared ? null : "The samples were removed from this tab, but this browser did not let the notebook clear its storage.");
    closeForm();
  }

  return (
    <Section title="Your samples" hint="kept on this device">
      <div className="grid min-w-0 grid-cols-2 gap-1">
        <div className="min-w-0 rounded border border-line/60 bg-deep/40 px-1.5 py-1">
          <div className="text-[8px] uppercase tracking-[0.1em] text-mist/45">Satellite</div>
          <div className="tabular break-words text-[11px] font-medium text-foam">
            {satellite ? satellite.value : "no reading"}
          </div>
          <div className="break-words text-[8px] leading-snug text-mist/45">
            {satellite ? `${satellite.date} · ${satellite.source}` : "the model's side"}
          </div>
        </div>
        <div className="min-w-0 rounded border border-aqua/35 bg-aqua/5 px-1.5 py-1">
          <div className="flex items-center gap-1 text-[8px] uppercase tracking-[0.1em] text-aqua/80">
            <Badge tone="aqua" className="px-1 py-0 text-[7px]">Yours</Badge>
            <span>Samples</span>
          </div>
          <div className="tabular text-[11px] font-medium text-foam">
            {records == null ? "reading…" : `${count}`}
          </div>
          <div className="break-words text-[8px] leading-snug text-mist/45">
            {latest ? `${formatObservedAt(latest.observedAt).slice(0, 10)} · this device` : "none yet · this device"}
          </div>
        </div>
      </div>

      <p className="mt-1.5 break-words text-[10px] leading-snug text-mist/70">
        These records stay in this browser on this device. They are not sent anywhere, and they never change the
        satellite reading, the habitat score or the bloom probability.
      </p>

      {showForm ? (
        <form onSubmit={save} className="mt-2 min-w-0 rounded-md border border-aqua/30 bg-deep/50 p-2">
          <div className="flex items-center justify-between gap-2">
            <div className="text-[9px] font-medium uppercase tracking-[0.1em] text-aqua/80">
              {editingId ? "Edit sample" : "New sample"}
            </div>
            <button type="button" onClick={closeForm} className="text-[9px] text-mist/50 hover:text-foam">
              Cancel
            </button>
          </div>

          <div className="mt-1.5 grid min-w-0 grid-cols-2 gap-1.5">
            <label className="col-span-2 min-w-0 text-[8px] uppercase tracking-[0.08em] text-mist/55">
              Date and time
              <input
                type="datetime-local"
                value={draft.observedAt}
                max={localDateTimeValue()}
                onChange={(event) => setField("observedAt", event.target.value)}
                aria-invalid={Boolean(errors.observedAt)}
                className="mt-0.5 block w-full min-w-0 rounded border border-line/70 bg-deep/60 px-1.5 py-1 text-[11px] text-foam outline-none focus:border-aqua/60"
              />
            </label>
            {fieldError(errors, "observedAt") ? (
              <p role="alert" className="col-span-2 break-words text-[9px] leading-snug text-rose-200">
                {fieldError(errors, "observedAt")}
              </p>
            ) : null}

            <label className="col-span-2 min-w-0 text-[8px] uppercase tracking-[0.08em] text-mist/55">
              Site name
              <input
                type="text"
                value={draft.siteName}
                maxLength={121}
                onChange={(event) => setField("siteName", event.target.value)}
                placeholder="Pond, beach or site"
                aria-invalid={Boolean(errors.siteName)}
                className="mt-0.5 block w-full min-w-0 rounded border border-line/70 bg-deep/60 px-1.5 py-1 text-[11px] text-foam outline-none placeholder:text-mist/30 focus:border-aqua/60"
              />
            </label>
            {fieldError(errors, "siteName") ? (
              <p role="alert" className="col-span-2 break-words text-[9px] leading-snug text-rose-200">
                {fieldError(errors, "siteName")}
              </p>
            ) : null}

            <label className="col-span-2 min-w-0 text-[8px] uppercase tracking-[0.08em] text-mist/55">
              Species, if known
              <input
                type="text"
                value={draft.species}
                maxLength={121}
                onChange={(event) => setField("species", event.target.value)}
                placeholder="Optional"
                aria-invalid={Boolean(errors.species)}
                className="mt-0.5 block w-full min-w-0 rounded border border-line/70 bg-deep/60 px-1.5 py-1 text-[11px] text-foam outline-none placeholder:text-mist/30 focus:border-aqua/60"
              />
            </label>
            {fieldError(errors, "species") ? (
              <p role="alert" className="col-span-2 break-words text-[9px] leading-snug text-rose-200">
                {fieldError(errors, "species")}
              </p>
            ) : null}

            <label className="min-w-0 text-[8px] uppercase tracking-[0.08em] text-mist/55">
              Water temp (°C)
              <input
                type="number"
                step="any"
                inputMode="decimal"
                value={draft.waterTempC}
                onChange={(event) => setField("waterTempC", event.target.value)}
                placeholder="optional"
                aria-invalid={Boolean(errors.waterTempC)}
                className="mt-0.5 block w-full min-w-0 rounded border border-line/70 bg-deep/60 px-1.5 py-1 text-[11px] text-foam outline-none placeholder:text-mist/30 focus:border-aqua/60"
              />
            </label>
            <label className="min-w-0 text-[8px] uppercase tracking-[0.08em] text-mist/55">
              Salinity (ppt)
              <input
                type="number"
                step="any"
                inputMode="decimal"
                value={draft.salinityPpt}
                onChange={(event) => setField("salinityPpt", event.target.value)}
                placeholder="optional"
                aria-invalid={Boolean(errors.salinityPpt)}
                className="mt-0.5 block w-full min-w-0 rounded border border-line/70 bg-deep/60 px-1.5 py-1 text-[11px] text-foam outline-none placeholder:text-mist/30 focus:border-aqua/60"
              />
            </label>
            <label className="min-w-0 text-[8px] uppercase tracking-[0.08em] text-mist/55">
              NDCI (unitless)
              <input
                type="number"
                step="any"
                inputMode="decimal"
                value={draft.ndci}
                onChange={(event) => setField("ndci", event.target.value)}
                placeholder="optional"
                aria-invalid={Boolean(errors.ndci)}
                className="mt-0.5 block w-full min-w-0 rounded border border-line/70 bg-deep/60 px-1.5 py-1 text-[11px] text-foam outline-none placeholder:text-mist/30 focus:border-aqua/60"
              />
            </label>
            <label className="min-w-0 text-[8px] uppercase tracking-[0.08em] text-mist/55">
              Chlorophyll (mg/m³)
              <input
                type="number"
                step="any"
                inputMode="decimal"
                value={draft.chlorophyllMgM3}
                onChange={(event) => setField("chlorophyllMgM3", event.target.value)}
                placeholder="optional"
                aria-invalid={Boolean(errors.chlorophyllMgM3)}
                className="mt-0.5 block w-full min-w-0 rounded border border-line/70 bg-deep/60 px-1.5 py-1 text-[11px] text-foam outline-none placeholder:text-mist/30 focus:border-aqua/60"
              />
            </label>
            {[
              ["waterTempC", errors.waterTempC],
              ["salinityPpt", errors.salinityPpt],
              ["ndci", errors.ndci],
              ["chlorophyllMgM3", errors.chlorophyllMgM3],
            ].map(([field, message]) =>
              message ? (
                <p key={field} role="alert" className="col-span-2 break-words text-[9px] leading-snug text-rose-200">
                  {message}
                </p>
              ) : null,
            )}

            <label className="col-span-2 min-w-0 text-[8px] uppercase tracking-[0.08em] text-mist/55">
              Note
              <textarea
                value={draft.note}
                maxLength={501}
                rows={2}
                onChange={(event) => setField("note", event.target.value)}
                placeholder="Water colour, smell, weather, anything you saw"
                aria-invalid={Boolean(errors.note)}
                className="mt-0.5 block w-full min-w-0 resize-y rounded border border-line/70 bg-deep/60 px-1.5 py-1 text-[11px] leading-snug text-foam outline-none placeholder:text-mist/30 focus:border-aqua/60"
              />
            </label>
            {fieldError(errors, "note") ? (
              <p role="alert" className="col-span-2 break-words text-[9px] leading-snug text-rose-200">
                {fieldError(errors, "note")}
              </p>
            ) : null}
          </div>

          <p className="mt-1 break-words text-[8px] leading-snug text-mist/40">
            The point saved with this sample is {formatPoint(formPoint)}. Editing it keeps that point; it does not
            move the sample to the current click.
          </p>
          <div className="mt-1.5 flex flex-wrap gap-1">
            <button
              type="submit"
              className="rounded border border-aqua/60 bg-aqua/15 px-2 py-1 text-[9px] font-medium text-aqua transition hover:bg-aqua/25"
            >
              {editingId ? "Save changes" : "Save sample"}
            </button>
            <button
              type="button"
              onClick={closeForm}
              className="rounded border border-line/60 px-2 py-1 text-[9px] text-mist/60 transition hover:text-foam"
            >
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={openAdd}
            className="rounded border border-aqua/50 bg-aqua/10 px-2 py-1 text-[9px] font-medium text-aqua transition hover:bg-aqua/20"
          >
            Add a sample
          </button>
          {records != null && records.length ? (
            csvHref ? (
              <a
                href={csvHref}
                download={`phycolens-samples-${new Date().toISOString().slice(0, 10)}.csv`}
                title="Download your samples as CSV. They are not a satellite reading or a score."
                className="rounded border border-line/60 px-2 py-1 text-[9px] text-mist/65 transition hover:border-aqua/50 hover:text-aqua"
              >
                Download CSV
              </a>
            ) : null
          ) : null}
        </div>
      )}

      {storageNote ? (
        <p className="mt-1 break-words text-[9px] leading-snug text-amber-200/80">{storageNote}</p>
      ) : null}

      {records == null ? (
        <p className="mt-1.5 text-[10px] text-mist/50">Reading the saved samples on this device…</p>
      ) : records.length === 0 ? (
        <p className="mt-1.5 break-words text-[10px] leading-snug text-mist/65">{SAMPLING_EMPTY_MESSAGE}</p>
      ) : (
        <>
          <div className="mt-2 flex flex-wrap items-baseline justify-between gap-1">
            <div className="text-[8px] uppercase tracking-[0.12em] text-mist/45">
              {count} saved {count === 1 ? "sample" : "samples"} · newest first
            </div>
            <button
              type="button"
              onClick={removeAll}
              className="text-[9px] text-rose-200/75 underline decoration-rose-200/25 hover:text-rose-200"
            >
              Delete all
            </button>
          </div>
          <ul className="mt-1 space-y-1.5">
            {sorted.map((record) => {
              const distance = formatDistance(distanceKm({ lat, lon }, record));
              const values = [
                record.waterTempC != null ? `${record.waterTempC} °C` : null,
                record.salinityPpt != null ? `${record.salinityPpt} ppt` : null,
                record.ndci != null ? `${record.ndci} NDCI (unitless)` : null,
                record.chlorophyllMgM3 != null ? `${record.chlorophyllMgM3} mg/m³` : null,
              ].filter(Boolean) as string[];
              return (
                <li key={record.id} className="min-w-0 rounded border border-line/60 bg-deep/40 px-2 py-1.5">
                  <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
                    <span className="tabular text-[10px] font-medium text-foam">{formatObservedAt(record.observedAt)}</span>
                    <span className="text-[8px] uppercase tracking-[0.08em] text-aqua/70">your sample</span>
                    <span className="tabular ml-auto text-[8px] text-mist/55">{distance}</span>
                  </div>
                  <div className="mt-0.5 break-words text-[10px] text-foam/90">
                    {record.siteName}
                    {record.species ? <span className="text-mist/55"> · {record.species}</span> : null}
                  </div>
                  <div className="tabular mt-0.5 break-words text-[8px] text-mist/45">
                    {formatPoint(record)}
                    {distance === "at this point" ? null : ` · ${distance} from this point`}
                  </div>
                  {values.length ? (
                    <div className="mt-1 flex flex-wrap gap-1">
                      {values.map((value) => (
                        <span key={value} className="rounded border border-aqua/25 bg-aqua/5 px-1 py-0.5 text-[9px] text-aqua/85">
                          {value}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <div className="mt-1 text-[9px] text-mist/45">No numbers in this sample.</div>
                  )}
                  {record.note ? (
                    <p className="mt-1 break-words text-[10px] leading-snug text-mist/70">{record.note}</p>
                  ) : null}
                  <div className="mt-1 flex gap-2">
                    <button
                      type="button"
                      onClick={() => openEdit(record)}
                      aria-label={`Edit sample at ${record.siteName}`}
                      className="text-[9px] text-aqua/80 underline decoration-aqua/25 hover:text-aqua"
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => remove(record)}
                      aria-label={`Delete sample at ${record.siteName}`}
                      className="text-[9px] text-rose-200/70 underline decoration-rose-200/20 hover:text-rose-200"
                    >
                      Delete
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}

      <p className="mt-2 break-words text-[8px] leading-snug text-mist/40">
        {SAMPLING_CSV_NOTE} A downloaded file is a record of what you entered; it is not a satellite reading, a habitat
        score, a probability or a toxin test.
      </p>
    </Section>
  );
}
