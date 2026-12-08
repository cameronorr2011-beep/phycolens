# Editorial rules for species profiles

These profiles exist so the site can say something about a genus without making
it up. The rule that decides every field is one sentence:

> A claim is either a number we fetched from GBIF with the URL and the date, or a
> sentence someone quoted from a document we can link to. There is no third kind.

An AI did not write the biology prose here, and the format is built so it cannot:
`summary` is absent or a quotation, biology fields are arrays of quoted claims or
`null`, and a validator fails the branch when a claim lacks its citation.

## The rules

1. **Every claim carries a source and a date.** Data fields hold
   `{ value, source: { name, url, retrievedAt } }`. Biology claims hold
   `{ statement, citation: { title, publisher, url, quote, retrievedAt } }`. A
   field with neither is a validation failure, not an empty field.
2. **No source found is a result.** If no document supports a field, the field is
   `null` and the profile's `notes` say `"<field>: no source found"` and why. Null
   means "we did not find a citable source", not "this is not true".
3. **Quotes are verbatim.** Each citation stores the sentence it is supporting,
   copied from the page, so a reader can check the claim against the document
   without trusting the summary of it. The statement next to it is a paraphrase
   and may be species-specific even when the profile is a genus — the statement
   says so.
4. **Human review is required before a profile is marked `reviewed`.** The
   build script writes `status: "draft"` and `reviewed: false`, always. Changing
   the status requires a person, who must also set `reviewed: true`, a
   `reviewer` and a `reviewedAt`; the validator fails a profile whose status and
   review fields disagree.
5. **Status is one of `draft`, `reviewed`, `disputed`.** `draft` is generated and
   unchecked. `reviewed` means a person read the citations and stands behind the
   profile. `disputed` means someone with a reason says a claim is wrong or
   contested — it stays visible, with the doubt attached, rather than being
   quietly deleted.
6. **No AI-written prose in `summary`, at all.** The summary is either absent
   (`null`) or a verbatim quotation with its own citation. This build never
   fills it. A profile with no summary is the normal case.
7. **Provenance is not edited to look tidy.** If a source is species-level and
   the profile is genus-level, the statement says which species. If a number is
   an in-situ mean rather than a controlled experiment, the note says that. If a
   host blocks scripted requests but a browser reaches it, the note says that too.
8. **The taxonomy is not hand-maintained.** Names, keys, ranks, lineage,
   vernacular names, record counts, countries and datasets are rebuilt from
   GBIF; the validator re-checks every name against GBIF `species/match` and
   fails if it no longer resolves to the same key, or if a profile's retrieval
   date is older than the resolution time of its own taxon. Each target carries
   `resolvedAt` for that reason; targets resolved before the field existed fall
   back to the file-level `generatedAt`.
9. **A name that does not resolve cleanly is dropped, not guessed.** A genus
   only gets a profile when GBIF returns one accepted genus key for it, and that
   key is the one carrying the records. Where a name matches several accepted
   entries with no occurrences (as `Euglena` and `Synechococcus` do), there is no
   single taxon to write about, so no profile exists.

## Who does what

| Step | Who | Command / artefact |
| --- | --- | --- |
| Fetch GBIF data, keep the citations, rewrite profiles | script | `node scripts/build-species-profiles.mjs` |
| Add or fix a citation | a person, by hand | the `biology` block of the profile |
| Check every rule above | script | `node scripts/validate-species.mjs` |
| Mark a profile reviewed | a person, by hand | set `status`, `reviewed`, `reviewer`, `reviewedAt` |
| Read a profile | anyone | `GET /api/species/<gbif-key>`, index at `GET /api/species` |
| Add a taxon | a person, by hand | resolve it against GBIF, append it to `data/target-taxa.json` with `resolvedAt`, then write its `biology` block |

## What is in a profile

- `data.*` — accepted scientific name, authorship, rank, canonical name,
  taxonomic status, GBIF vernacular names, lineage kingdom→genus, the global
  count of georeferenced present records with no geospatial issue, the top
  countries and the top datasets carrying those records. Every one carries its
  GBIF URL and retrieval timestamp. Facet counts are labelled as lower bounds,
  because a facet limit is a limit.
- `biology.*` — `habitat`, `salinityTolerance`, `bloomPotential`, `knownToxins`,
  `aquacultureUse`. Arrays of cited claims, or `null`. The claims are the only
  input a rebuild accepts for this half of the file, which is why the build
  script cannot invent biology: it has no other source of sentences.
- `status`, `reviewed`, `reviewer`, `reviewedAt` — the review state, carried over
  by a rebuild rather than reset.
- `notes` — the honest record of what was not found, and of any caveat that
  travels with a claim.

## Coverage

45 profiles as of 2026-12-08, chosen for ecological weight first and industrial
use second:

- **Bloom-forming cyanobacteria** — *Microcystis*, *Dolichospermum* (the genus
  most *Anabaena* records now sit under), *Aphanizomenon*, *Planktothrix*,
  *Raphidiopsis* (which absorbs *Cylindrospermopsis*), *Oscillatoria*,
  *Nodularia*, *Synechocystis*, *Prochlorococcus*.
- **Toxin-producing and fish-killing flagellates** — *Alexandrium*, *Karenia*,
  *Pseudo-nitzschia*, *Dinophysis*, *Phaeocystis*, *Prymnesium*, *Heterosigma*,
  *Gymnodinium*, *Tripos* (the genus *Ceratium* was split into).
- **Biotech and aquaculture strains** — *Chlorella*, *Chlamydomonas*,
  *Chlorococcum*, *Selenastrum*, *Ankistrodesmus*, *Nannochloris*,
  *Nannochloropsis*, *Phaeodactylum*, *Thalassiosira*, *Chaetoceros*,
  *Skeletonema*, *Pavlova*, *Dictyosphaerium*, *Cryptomonas*, *Rhodomonas*,
  *Picochlorum*, *Arthrospira*, *Spirulina*, *Dunaliella*, *Haematococcus*,
  *Porphyridium*, *Tetraselmis*, *Tisochrysis*, *Isochrysis*, *Botryococcus*,
  *Scenedesmus*, *Galdieria*.

Names considered and dropped on 2026-12-08, because GBIF returns a dozen
accepted genus entries with no georeferenced records under each and no basis to
choose between them: *Euglena* and *Synechococcus*.

*Chattonella* was dropped for a different reason and it is worth recording: one
ACCEPTED genus key (3194434) does carry 4,646 georeferenced records, and the
genus is a well-documented fish-killer, but GBIF `species/match` cannot resolve
the name — it stops at kingdom Chromista. A profile whose name cannot round-trip
through the matcher is exactly what the validator refuses, so the genus stays out
until GBIF resolves it, however good the literature is. Dropping a name is the
rule at work, not an omission — one taxon per profile, or none.

Sourcing is uneven by nature. Harmful-algal-bloom genera have decades of
open-access literature and carry four or five sourced fields; minor green algae
have little beyond habitat descriptions, so *Chlorococcum*, *Galdieria* and
*Prochlorococcus* carry one claim each and say so. The nulls are the honest part
of this file set, and `notes` says which field and why.

## What this deliberately does not do

- It does not decide whether an observation is a bloom. Observations are dated
  statements by people (`docs/observations.md`); a profile is background about a
  taxon, not a condition of any water body.
- It does not publish. The API is read-only and reports `status`, so a caller can
  treat drafts as drafts.
- It does not fill a null with something plausible. If there is no citable
  document, the field stays null until a person finds one.
