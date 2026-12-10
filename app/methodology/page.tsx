import Link from "next/link";
import PlainWords from "@/components/PlainWords";
import { GENERA } from "@/lib/genera";
import { LOCATION_WEIGHTS, STRAIN_WEIGHTS, LANE_WEIGHTS, METHODOLOGY_VERSION } from "@/lib/scoring";
import { EVIDENCE_META, EVIDENCE_QUALITY } from "@/lib/evidence";
import {
  APP_NULL_MAX_OCCURRENCE,
  APP_NULL_MEDIAN_OCCURRENCE,
  APP_NULL_NONZERO,
  HOLDOUTS,
  NULL_PLACES,
  SENSITIVITY_MAX_MOVE,
  SENSITIVITY_ROWS,
  SENSITIVITY_SCENARIOS,
  VALIDATION_GRID_DEG,
  VALIDATION_REFERENCE_YEAR,
} from "@/lib/validation-summary";
import { LIVE_CAMERAS } from "@/lib/live-cameras";

export const metadata = { title: "PhycoLens — methodology and limits" };

function Table({ head, rows }: { head: string[]; rows: (string | number)[][] }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-line/80">
      <table className="w-full border-collapse text-left text-[11px]">
        <thead>
          <tr className="bg-deep/70">
            {head.map((h) => (
              <th key={h} className="border-b border-line/80 px-2.5 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-mist/70">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i} className={i % 2 ? "bg-deep/30" : ""}>
              {row.map((cell, j) => (
                <td key={j} className={`border-b border-line/50 px-2.5 py-1.5 ${j === 0 ? "text-foam" : "text-mist/80"}`}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function MethodologyPage() {
  const cameraCount = LIVE_CAMERAS.length;
  const hlsCount = LIVE_CAMERAS.filter((camera) => Boolean(camera.hlsUrl)).length;

  return (
    <main className="min-h-dvh bg-abyss">
      <div className="mx-auto max-w-3xl px-4 py-8 md:px-6">
        <div className="mb-6 flex items-center justify-between">
          <div>
            <div className="text-[10px] uppercase tracking-[0.2em] text-aqua">PhycoLens</div>
            <h1 className="text-2xl font-semibold tracking-tight text-foam">Methodology, weights and limits</h1>
          </div>
          <Link href="/" className="rounded-lg border border-line px-3 py-1.5 text-[11px] text-mist hover:border-aqua/50 hover:text-foam">
            ← Back to the map
          </Link>
        </div>

        <p className="mb-6 text-[12px] leading-relaxed text-mist/80">
          This page is the full audit trail for every number in the app. The 0–10 number is the{" "}
          <strong className="text-foam">Exploratory Habitat Suitability Index</strong>: a weighted heuristic, not a probability. Calculations are deterministic —
          the same inputs always produce the same index, with no model API, no hidden coefficients and no invented observations. Where an input is missing, it is
          labelled missing rather than guessed at silently. Methodology version {METHODOLOGY_VERSION}.
        </p>

        <div className="mb-6">
          <PlainWords kind="methodology" label="Explain the method in plain words" />
        </div>

        <section className="mb-8 space-y-3">
          <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-mist">1. What is real, editorial and inferred</h2>
          <Table
            head={["Layer", "Provenance", "Update path"]}
            rows={[
              ["Data-derived sites", `Aggregated from ${EVIDENCE_META.totalRecords.toLocaleString()} georeferenced GBIF + OBIS records in ${EVIDENCE_META.count} spatial clusters. Record counts, dataset counts and years are direct aggregates.`, "Re-run scripts/fetch-occurrences.mjs then scripts/build-sites.mjs"],
              ["Editorial sites", "Seven hand-written extreme-habitat entries, each with citations to a paper or institutional page and an explicit note on how the coordinates and salinity values were obtained.", "Edited through the same revision system, attributed to “PhycoLens editorial”"],
              ["Community sites", "Anyone can add one. They start unreviewed, with model confidence capped at 30.", "Edit / history / revert, plus moderator hide or approve"],
              ["Environmental conditions", "Open-Meteo forecast, marine and flood APIs. Cached 5 minutes server-side, with the observation and fetch timestamps shown.", "Refresh automatically while a panel is open"],
              ["Live public cameras", `${cameraCount} curated fixed traffic cameras (TfL JamCams and Caltrans CCTV; ${hlsCount} expose HLS). LIVE, SNAPSHOT and UNAVAILABLE are results of real requests; NOT CHECKED means no result was received. The camera list prints the provider and check reason, and the viewer prints the licence and full evidence.`, "Checked on page load and on demand; not continuously monitored"],
              ["Bloom scene", "One Sentinel-2 L2A scene for the chosen date range, read from a 55 km sample box centred on the searched area, found through Element84 Earth Search. B04, B05 and the SCL mask are read from COGs in the browser; NDCI, date, cloud cover, valid-water coverage, the searched area and the sample box used are shown.", "Loaded on request; not cached"],
              ["Water area", "The enclosing OpenStreetMap water polygon from Nominatim, with area computed from that real geometry. Administrative boundaries are refused.", "Looked up per click, cached 10 minutes"],
              ["Occurrence evidence layer", `All ${EVIDENCE_META.count} clusters in the occurrence index. Searching an area draws every cluster whose measured footprint touches it as a green dot, with no top-N cut; with no area selected the same clusters are coloured by primary genus. This is separate from the 266 data-derived sites because it includes clusters too small to be a site.`, "Shipped with the app; rebuilt by scripts/build-sites.mjs"],
              ["Exploratory Habitat Suitability Index and confidence", "A deterministic weighted heuristic from the inputs listed, shown with environmental suitability, occurrence evidence and evidence confidence. Not measured in the field and not a probability.", "Recomputed on every request"],
              ["Photosynthetically active radiation (PAR)", "NASA POWER ALLSKY_SFC_PAR_TOT (CERES SYN1deg, modelled) for the last two days, with 0.45 × Open-Meteo shortwave radiation as a stated fallback. Keyless. UV index is not used for algae.", "Cached six hours per half-degree cell; recomputed on every request when the cache is cold"],
            ]}
          />
        </section>

        <section className="mb-8 space-y-3">
          <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-mist">2. Occurrence evidence</h2>
          <p className="text-[12px] leading-relaxed text-mist/80">
            The harvester queries GBIF's occurrence search and OBIS's occurrence endpoint for ten target genera, restricted to records that have coordinates,
            no geospatial issues and a present occurrence status. Each GBIF taxon is resolved by probing candidate taxon keys and keeping the one that actually
            carries records — name matching alone returns homonyms and empty synonym taxa. OBIS results are filtered again by genus because its
            <code className="mx-1 rounded bg-deep px-1">scientificname</code> parameter matches loosely.
          </p>
          <p className="text-[12px] leading-relaxed text-mist/80">
            Records are clustered greedily: densest 2° cells first, each record joining the nearest existing cluster within 55 km, otherwise seeding a new
            one. The cluster centroid, footprint radius, genus composition and year range are all aggregates. Clusters with four or more records become map
            sites; clusters with two or more are kept in a separate evidence index used by the finder within 300 km. A cluster centre is not a sampling
            station — it is the centre of a group of records.
          </p>
          <p className="text-[12px] leading-relaxed text-mist/80">
            Sea-surface salinity and temperature attached to OBIS records (including values parsed from occurrence remarks) are aggregated to a median per
            cluster, and are displayed with the count of observations behind them.
          </p>
          <p className="text-[12px] leading-relaxed text-mist/80">
            Searching a place or clicking a water body makes this the primary evidence story: the map draws every one of the {EVIDENCE_META.count} clusters
            whose measured footprint touches that area as a green dot, and the panel lists that exact set. There is no rank cut and no “top N”; a large count is the
            whole count. Selecting a cluster opens its record count, dataset count, year range, GBIF/OBIS split and any attached salinity or temperature
            observations. With no area selected, the same layer is colour-coded by primary genus and filterable by genus. It is titled “Where the target genera
            were recorded” on purpose: it is not a habitat score and it is not a rarity layer. No IUCN status, abundance estimate or absence survey is connected,
            and the panel states that a blank area is a sampling gap rather than proof that a genus is absent.
          </p>

          <h3 className="pt-1 text-[12px] font-semibold text-foam">2.1 Cleaning and sampling effort</h3>
          <p className="text-[12px] leading-relaxed text-mist/80">
            Raw GBIF and OBIS rows are not evidence on their own. Before any number is scored, each record list passes through one shared module,{" "}
            <code className="rounded bg-deep px-1">lib/occurrence-quality.ts</code>. The cached index, the live occurrence call and the habitat-evidence
            route all use the same three rules, so the map and the score cannot drift apart.
          </p>
          {EVIDENCE_QUALITY ? (
            <p className="text-[12px] leading-relaxed text-mist/80">
              On the shipped harvest, {EVIDENCE_QUALITY.input.toLocaleString()} raw records become {EVIDENCE_QUALITY.kept.toLocaleString()} usable
              records: {EVIDENCE_QUALITY.dropped.duplicate.toLocaleString()} duplicates in {EVIDENCE_QUALITY.duplicateGroups.toLocaleString()}{" "}
              taxon-cell-day groups, {EVIDENCE_QUALITY.dropped.coarseRank.toLocaleString()} records identified only to genus or a coarser rank, and{" "}
              {EVIDENCE_QUALITY.dropped.coordinate.toLocaleString()} records with coordinate problems are removed. Record counts printed on the map
              remain the raw harvest counts; occurrence evidence, evidence confidence and the nutrient proxy read the cleaned numbers.
            </p>
          ) : null}
          <Table
            head={["Rule", "What it removes", "Why"]}
            rows={[
              [
                "1. Coordinates",
                "Records flagged by the publisher, GBIF issue codes that mean the position cannot be used, and any non-finite or out-of-range latitude or longitude. An assumed WGS84 datum or a rounded coordinate is kept: those flags say nothing about whether the position is usable.",
                "A record with an unusable position cannot be evidence about this cell.",
              ],
              [
                "2. Taxonomic resolution",
                "Records identified only to genus or a coarser rank. A record with no rank field counts as species-level only when its scientific name has a real specific epithet; “Dunaliella”, “Dunaliella sp.” and “cf.” names are coarse. Genus-level records are kept only when a caller explicitly asks for them.",
                "A genus record says the genus was seen somewhere in the dataset, not that this species lives here.",
              ],
              [
                "3. Duplicates",
                "The same taxon, in the same rounded 0.5° cell, on the same day keeps one record. The finest date available is used, so a year-only record collapses to one per taxon-cell-year and an undated record to one per taxon-cell.",
                "A repeated survey row is one observation of a place, not independent evidence. The number removed is counted and shown.",
              ],
            ]}
          />
          <p className="text-[12px] leading-relaxed text-mist/80">
            <strong className="text-foam">Sampling effort.</strong> A point is judged inside its own 0.5° cell and the eight cells around it (a 3 × 3
            window, about 55 km across at the equator). A record 200 km away is outside that window and never counts. Inside the window we count
            records, occupied cells, distinct datasets, the largest single-cell share of records (dominance), and Good–Turing coverage{" "}
            <code className="mx-1 rounded bg-deep px-1">1 − f1 / n</code>, where f1 is the number of genera seen exactly once. Those combine into one
            published effort factor:
          </p>
          <Table
            head={["Part", "Weight", "Computed from"]}
            rows={[
              ["Dataset diversity", 0.40, "min(1, distinct datasets ÷ 4) inside the window"],
              ["Genus coverage", 0.35, "Good–Turing coverage 1 − f1 ÷ n; 0 when the window holds no records"],
              ["Evenness", 0.25, "1 − 0.75 × max(0, dominance − 0.34) ÷ 0.66, so one cell holding most records is discounted"],
              ["Effort factor", "—", "0.25 + 0.75 × (the three parts above), on a 0–1 scale; 0 when the window has no records"],
            ]}
          />
          <p className="text-[12px] leading-relaxed text-mist/80">
            A window with one dataset, one cell and one record scores about 0.37. Four datasets spread evenly over eight cells scores about 0.95. The
            factor multiplies the occurrence-evidence subscore and the record and dataset parts of evidence confidence, so a well-sampled bay cannot reach
            high evidence by repeating itself, and nothing gains evidence from a thin sample. It only ever discounts.
          </p>
          <p className="text-[11px] leading-relaxed text-mist/60">
            Limits of this method: 0.5° is coarse, so two separate bays can share a cell and one bay can span several. Removing same-day repeats also
            removes real repeat sampling within a day; a count of records is not a count of organisms either way. Good–Turing coverage was built for
            presence/absence of taxa, and the ten target genera have very different record volumes. Datasets are not fully independent, because one
            publisher can run many projects. The factor is a published discount, not a fitted correction: no detection probability is estimated and no
            occupancy model is fitted. The prediction panel's per-genus prior reads the cleaned cluster counts; the candidate-genus and other-country lists still read
            the raw cluster counts and say so, as do the record numbers printed on the map.
          </p>
        </section>

        <section className="mb-8 space-y-3">
          <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-mist">3. The Exploratory Habitat Suitability Index</h2>
          <p className="text-[12px] leading-relaxed text-mist/80">
            The 0–10 number is the <strong className="text-foam">Exploratory Habitat Suitability Index</strong>. It is a weighted heuristic, not a calibrated
            probability: 8/10 does not mean an 80% chance of algae or of a successful sample. Nothing in the app converts it to a percentage chance, and the
            panel prints “not a probability” beside it.
          </p>
          <p className="text-[12px] leading-relaxed text-mist/80">
            It has two lanes: environmental and evidence terms ({LANE_WEIGHTS.location} points) and evidence and strain terms ({LANE_WEIGHTS.strain} points).
            Each input has a weight and a 0–1 subscore; contributions are weight × subscore, and the index is{" "}
            <code className="mx-1 rounded bg-deep px-1">5.5 × location + 4.5 × strain</code>. Every subscore, its raw input, its evidence class
            (measured / modelled / inferred / proxy / missing) and its contribution are shown in the panel.
          </p>
          <Table
            head={["Term", "Weight", "Computed from", "Evidence class"]}
            rows={[
              ...LOCATION_WEIGHTS.map((w) => [
                `${w.label} (environment)`,
                w.weight,
                {
                  salinity: "OBIS sea-surface salinity median, editorial site salinity, or nothing at all. A point with no salinity is flagged and floored; no open-ocean default is substituted. Subscore = best niche membership across the ten genera.",
                  thermal: "OBIS in-situ water temperature median, Open-Meteo Marine sea-surface temperature (modelled), an editorial site range, or air temperature as an explicit proxy.",
                  light: "Photosynthetically active radiation (PAR, 400–700 nm), daylight mean, scaled against 200 W/m² (about 900 µmol m⁻² s⁻¹). From NASA POWER ALLSKY_SFC_PAR_TOT (CERES SYN1deg), or 0.45 × Open-Meteo shortwave as a stated fallback. Modelled, never measured. The UV index is not used: it is weighted for human skin and eyes.",
                  nutrients: "Proxy only: modelled river discharge (Open-Meteo Flood), today's precipitation, and nearby algal records. Nitrate and phosphate are not measured by this build.",
                  season: "Astronomical days per year with ≥10 h daylight plus today's day length. Ice cover and water temperature are not included.",
                  access: "Heuristic: terrain elevation, distance to the nearest recorded site, and whether the point is open water.",
                }[w.key] ?? "",
                {
                  salinity: "measured / inferred / missing",
                  thermal: "measured / modelled / inferred / proxy",
                  light: "modelled / missing",
                  nutrients: "proxy / missing",
                  season: "inferred",
                  access: "proxy",
                }[w.key] ?? "",
              ]),
              [
                "pH",
                0,
                "Not scored. No pH dataset is connected, so pH reads “data unavailable”. The documented pH ranges on seven editorial sites are used for handling guidance only, with that basis printed, and never enter the index.",
                "missing",
              ],
              ...STRAIN_WEIGHTS.map((w) => [
                `${w.label} (evidence and strain)`,
                w.weight,
                {
                  evidence: "Reads cleaned records only. 0.58 × log10(1 + cleaned records)/log10(121) + 0.27 × distinct datasets/4 + 0.15 × recency, damped by distance to the nearest cluster and multiplied by the effort factor for the cell and its eight neighbours. Duplicates, genus-only records and bad coordinates are removed first, so the term shrinks when the raw count was inflated.",
                  ecology: "Extremophile prior from salinity above 40 PSU and temperature above 28 °C. pH is not an axis: there is no pH source to put in it.",
                  genusFit: "Mean of salinity and temperature niche membership for the best-fitting target genus. pH priors are listed but not scored.",
                  gap: "(1 − records/60) × (0.4 + 0.85 × genus fit): plausible but undersampled habitats score higher.",
                }[w.key] ?? "",
                "inferred",
              ]),
            ]}
          />
          <p className="text-[11px] leading-relaxed text-mist/60">
            Index bands: 8.0+ high, 6.5+ elevated, 5.0+ middle, 3.5+ low, below 3.5 very low. They describe the index, not a chance of finding algae. Candidate
            genera are ranked by 0.6 × niche membership + 0.4 × log-scaled local record count, and labelled strong (≥0.65), possible (≥0.42) or unlikely.
          </p>

          <h3 className="pt-1 text-[12px] font-semibold text-foam">Provenance of every scored variable</h3>
          <p className="text-[12px] leading-relaxed text-mist/80">
            Every variable carries one row in the panel: value, unit, named source, whether it is measured, modelled or a proxy, its timestamp, and the points it
            carries in the 0–100 weighted index. A weight of zero means the variable is reported but not scored.
          </p>
          <Table
            head={["Variable", "Unit", "Source", "State", "Timestamp", "Weight"]}
            rows={[
              ["Salinity", "PSU", "OBIS attached sea-surface salinity median, or an editorial site record with its basis named. No default is substituted.", "measured / inferred / missing", "OBIS record date where exposed; otherwise the site update time", 12],
              ["Water temperature", "°C", "OBIS in-situ median, Open-Meteo Marine sea-surface temperature, an editorial range, or air temperature as a declared proxy.", "measured / modelled / inferred / proxy", "Open-Meteo observation time, or the site update time", 12],
              ["pH", "pH units", "None connected. Editorial ranges are used for handling guidance only and named as such there.", "missing", "—", 0],
              ["PAR (light)", "W/m² and µmol m⁻² s⁻¹", "NASA POWER ALLSKY_SFC_PAR_TOT, or 0.45 × Open-Meteo shortwave radiation when POWER does not answer.", "modelled", "Last POWER hour used, or the Open-Meteo observation time", 9],
              ["Nitrate", "mg/L NO₃-N", "None connected. No keyless nitrate dataset is used by this build.", "missing", "—", 0],
              ["Phosphate", "mg/L PO₄-P", "None connected. No keyless phosphate dataset is used by this build.", "missing", "—", 0],
              ["Nutrient context (proxy)", "0–1 subscore", "Open-Meteo Flood modelled river discharge, Open-Meteo precipitation, and cached GBIF/OBIS record density.", "proxy", "Open-Meteo fetch time", 8],
              ["Occurrence records", "records", "GBIF and OBIS clustered occurrence index, with dataset count, year range and nearest-cluster distance.", "measured", "Latest record year", 26],
              ["Solar season", "days ≥ 10 h daylight", "Astronomical day length from latitude.", "inferred", "At request time", 8],
              ["Elevation", "m", "AWS Terrain Tiles (DEM pixel under the point).", "measured / missing", "—", 6],
            ]}
          />
        </section>

        <section className="mb-8 space-y-3">
          <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-mist">4. Three numbers, and why they disagree</h2>
          <p className="text-[12px] leading-relaxed text-mist/80">
            The index is shown beside three separate numbers, and they are never multiplied together into one headline:
          </p>
          <Table
            head={["Number", "Scale", "What it answers", "Built from"]}
            rows={[
              ["Environmental suitability", "0–10 index", "Can the environment support the organism?", "Temperature, salinity, PAR light and the nutrient proxy. Nothing about sampling."],
              ["Occurrence evidence", "0–10 index", "Has this genus actually been recorded here, after cleaning?", "Cleaned GBIF and OBIS records in the cell and its eight neighbours, distinct datasets, dates, distance to the nearest cluster, and the published effort factor. Sampling effort, not abundance."],
              ["Evidence confidence", "0–100", "How good are the inputs?", "Measured versus modelled or proxy, record density, source diversity, freshness and spatial precision."],
            ]}
          />
          <p className="text-[12px] leading-relaxed text-mist/80">
            They can disagree, and that is the point. A remote soda lake can be perfect for Arthrospira and have no GBIF or OBIS record within 300 km: high
            environmental suitability, low occurrence evidence, low evidence confidence. A well-sampled estuary can carry hundreds of records from many datasets —
            high occurrence evidence and high confidence — while its temperature, salinity or light make it poor for the target genera right now. Reading only one
            number hides one of those two stories, so the panel always shows all three beside the index.
          </p>
          <p className="text-[12px] leading-relaxed text-mist/80">
            Model confidence answers “how strong is the underlying evidence?” Community confidence answers “how many independent people corroborate it, and how
            much do they agree?” They are never merged into one number without showing both. The combined value is
            <code className="mx-1 rounded bg-deep px-1">overall = 0.65 × model + 0.35 × community</code>. Evidence confidence in the panel is the model half
            on a 0–100 scale.
          </p>
          <Table
            head={["Component", "Points", "Formula"]}
            rows={[
              ["Occurrence records", 35, "log10(1 + n) ÷ log10(151), capped at 1"],
              ["Distinct datasets / citations", 20, "min(1, datasets ÷ 4); editorial entries use min(1, cited references ÷ 3)"],
              ["Recency", 20, "1 − (current year − latest record year) ÷ 15"],
              ["Spatial resolution", 15, "1 − (cluster radius km − 1) ÷ 120"],
              ["In-situ measurements", 10, "min(1, (salinity + temperature observations) ÷ 8)"],
              ["Site type cap", "—", "Editorial entries capped at 45; community-added sites at 30"],
              ["Independent raters", 60, "1 − exp(−distinct raters ÷ 4); raters deduplicated by salted hashed fingerprint"],
              ["Rater agreement", 40, "1 − dispersion, where dispersion = mean absolute deviation of plausibility ratings ÷ 2; a single rater scores 0.2 of this weight because they cannot agree with anyone, and no raters scores 0"],
            ]}
          />
          <p className="text-[11px] leading-relaxed text-mist/60">
            Consequences that are easy to check: a community site with one anonymous edit and no records scores about 14 model / 21 community. A GBIF cluster
            with dozens of records from four datasets, a recent year and several agreeing raters sits in the 80s. Editorial sites land in the mid-20s model
            confidence because they cite references and name a precise place, but carry no occurrence records at all.
          </p>
        </section>

        <section className="mb-8 space-y-3">
          <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-mist">
            5. Has the index been tested on places it did not see?
          </h2>
          <p className="text-[12px] leading-relaxed text-mist/80">
            This is a first, small test, and it is reported with its numbers rather than a verdict. The data was split by{" "}
            <strong className="text-foam">place, not at random</strong>: every fifth place in the index, and separately every
            place on the Pacific coast of North America between 32° and 49° north and 126° and 114° west. A place is a
            recorded cluster; holding it out means the run did not see any of its records.
          </p>
          <p className="text-[12px] leading-relaxed text-mist/80">
            For each held-out place the run removed that place&apos;s own cleaned records and scored the place at its centre
            with the records of all the other places. The score was then compared with {NULL_PLACES.toLocaleString()} points
            on a {VALIDATION_GRID_DEG}° grid that have no cleaned record in their own 3 × 3 window of 0.5° cells (about 1.5°
            across). Those points are coordinates, not survey sites: a place with no record is a gap in
            sampling, not proof that a genus is absent.
          </p>
          <Table
            head={["Held out", "Places", "Records removed", "Still above 0", "Ranked hit rate", "AUC against no-record places"]}
            rows={HOLDOUTS.map((holdout) => [
              holdout.label,
              holdout.places,
              holdout.recordsRemoved,
              holdout.aboveZero,
              `${holdout.hitRatePct}%`,
              holdout.auc.toFixed(2),
            ])}
          />
          <p className="text-[12px] leading-relaxed text-mist/80">
            Read the AUC with care. Every point in this comparison that has no cleaned record in its own 3 × 3 cell window
            scores exactly 0 under that rule. The AUC is therefore fixed by the hit rate, 0.5 + half of it, and is not a second,
            independent measure. What the test shows is simple: when a place&apos;s own records are hidden, the occurrence term
            still finds evidence for one place in three, and only because another recorded place lies in the same or an adjacent
            half-degree cell. On the coast, where every place was held out at once, it finds none.
          </p>
          <p className="text-[12px] leading-relaxed text-mist/80">
            One difference from the app. These hit rates and the AUC use the place&apos;s own 3 × 3 cell window, the rule behind a
            recorded site&apos;s panel. A finder click with no site instead reads the nearest recorded place up to 300 km away. At the
            same {NULL_PLACES.toLocaleString()} points that path returns a nonzero occurrence term at {APP_NULL_NONZERO} of them
            (median {APP_NULL_MEDIAN_OCCURRENCE}/10, up to {APP_NULL_MAX_OCCURRENCE}/10), so the AUC above is not a test of the
            finder&apos;s number.
          </p>
          <p className="text-[12px] leading-relaxed text-mist/80">
            A second look used the held-out records themselves: among the {HOLDOUTS[0].places} held-out places, a higher score
            from the other places went with more held-out records only moderately (AUC{" "}
            {HOLDOUTS[0].withinSplit?.auc.toFixed(2)}; the {HOLDOUTS[0].withinSplit?.aboveMedian} places above the median of{" "}
            {HOLDOUTS[0].withinSplit?.medianRecords} records against the {HOLDOUTS[0].withinSplit?.atOrBelow} at or below it).
          </p>
          <p className="text-[11px] leading-relaxed text-mist/60">
            What this does not prove. This is one harvest ({VALIDATION_REFERENCE_YEAR}), split by place; the held-out records come
            from the same GBIF and OBIS harvest, not from new field work. No detection probability, occupancy model or calibration
            is fitted, so the index is still not a probability. A no-record point is not a surveyed absence. Nine coastal places
            are too few for a confident number. The test supports one plain statement: occurrence evidence records where people
            sampled, and it does not predict an unsampled place.
          </p>
          <p className="text-[12px] leading-relaxed text-mist/80">
            <strong className="text-foam">Weight sensitivity.</strong> The same five known points were scored with the two lane
            weights moved and with the nutrient proxy cut from 8 to 3 points; in that last column the other environmental weights
            are scaled up so the environmental lane still totals 55. The run used a fixed offline snapshot — no live weather, no
            PAR, no terrain, no river discharge. Water temperature is missing at all five points and salinity at Lake Erie, the
            Salton Sea and Espírito Santo, so those subscores are the app's missing-value fallbacks. The published column is the
            app's own formula on that same snapshot, not the live score beside the map; it is the baseline for the other columns.
          </p>
          <Table
            head={["Place", ...SENSITIVITY_SCENARIOS]}
            rows={SENSITIVITY_ROWS.map((row) => [row.place, ...row.scores.map((score) => score.toFixed(1))])}
          />
          <p className="text-[12px] leading-relaxed text-mist/80">
            The headline moves by at most {SENSITIVITY_MAX_MOVE.toFixed(1)} points. The order is not fixed. Lake Tahoe is 0.1 above
            the Pacific at the published weights, and the two tie at 30 / 70, at 70 / 30 and with the nutrient proxy cut. Lake Erie
            and the Salton Sea are tied at the published weights, then the Salton Sea sits up to 0.2 above Lake Erie when habitat is
            weighted 70. The weights are a published choice, not a fitted result, so differences below about 0.3 points are not
            meaningful and the ranking of close places can change with the weights.
          </p>
        </section>

        <section className="mb-8 space-y-3">
          <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-mist">6. Risk, corrosion and handling guidance</h2>
          <p className="text-[12px] leading-relaxed text-mist/80">
            Rules, not opinions, and each item prints the rule that fired. Salinity ≥ 80 PSU triggers severe chloride corrosion guidance (HDPE/PP/PVDF, 904L
            or duplex where metal is unavoidable); 30–79 PSU triggers 316L-minimum guidance. pH ≥ 9 or an alkaline classification triggers carbonate scaling
            and caustic-handling guidance. Thermal or hot-spring classification triggers H₂S and silica-scaling guidance. Marine and brackish sites trigger
            biofouling guidance; freshwater or unknown sites trigger grazing and contamination guidance; habitats at or below 10 °C trigger cold-chain guidance.
            Missing salinity is called out explicitly instead of being assumed.
          </p>
        </section>

        <section className="mb-8 space-y-3">
          <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-mist">7. Genus niche priors</h2>
          <p className="text-[12px] leading-relaxed text-mist/80">
            These ranges are approximate priors compiled from culturing literature and used as plausibility filters. They are not local measurements, and the
            references column lists where they come from.
          </p>
          <Table
            head={["Genus", "Salinity (PSU)", "Temperature (°C)", "pH", "Reference"]}
            rows={GENERA.map((g) => [
              g.label,
              `${g.salinity[0]}–${g.salinity[1]}`,
              `${g.temp[0]}–${g.temp[1]}`,
              `${g.ph[0]}–${g.ph[1]}`,
              g.refs[0]?.label.slice(0, 90) ?? "—",
            ])}
          />
        </section>

        <section className="mb-8 space-y-3">
          <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-mist">8. Limits you should assume</h2>
          <ul className="list-disc space-y-1.5 pl-5 text-[12px] leading-relaxed text-mist/80">
            <li>
              <strong className="text-foam">ERDDAP / chlorophyll timeout.</strong> The chlorophyll read for the Water panel comes from CoastWatch ERDDAP. On a slow
              day it does not answer before the route timeout, and the panel then says the read timed out and shows no chlorophyll value. A timed-out group is
              retried after 30 seconds, but the gap is real: no value is invented to fill it.
            </li>
            <li>
              <strong className="text-foam">Single-scene NDCI.</strong> The bloom panel reads one Sentinel-2 L2A scene for the chosen date range. It is not a time
              series or a climatology, and a clear scene is not evidence that no bloom exists. The 20 m red-edge bands are resampled, so small patches are smoothed.
            </li>
            <li>
              <strong className="text-foam">GBIF and OBIS sampling bias.</strong> Occurrence records measure where people sampled. Well-studied coasts, ports and
              research sites look rich; remote basins and exposed coasts are under-recorded. A blank area is a gap in the record, not proof that a genus is absent.
              The app now cleans the records (duplicates, genus-only rows, bad coordinates) and discounts the score by effort in the cell and its eight
              neighbours, but the underlying bias is reduced, not removed: the factor is coarse and no detection probability is estimated.
            </li>
            <li>Occurrence records measure sampling effort. Well-studied coasts look richer than remote basins regardless of biology.</li>
            <li>One page of up to 300 records per taxon per source is harvested. GBIF holds far more for some genera; clusters are therefore illustrative of where records exist, not a complete census.</li>
            <li>Nutrients and accessibility are proxies. There is no keyless global nitrate or phosphate raster in this build, and this is stated on every index that uses them.</li>
            <li>pH is not scored. No pH dataset is connected, so the panel says “pH: data unavailable”. A documented site range is used for handling guidance only, with that basis printed.</li>
            <li>PAR is modelled. NASA POWER computes it from satellite fluxes; the shortwave fallback is a stated 0.45 conversion. Neither is a ground measurement, so light is never labelled measured.</li>
            <li>Salinity is only real where a site or an OBIS record supplies it. Inland points without measurements get a flagged assumption, and coastal oceanic points fall back to 35 PSU.</li>
            <li>Live conditions are modelled Open-Meteo fields, not a buoy at the site. Marine variables are unavailable inland.</li>
            <li>Photographic ground-level imagery is optional and partial: the live-camera viewer can show a keyless KartaView photo near the camera, but Street View and Mapillary are not wired. Coverage is sparse and archive photos are often years old. The separate “Stand here” view remains terrain-based.</li>
            <li>High-resolution commercial satellite imagery (Maxar et al.) needs a key; the base layer is Esri World Imagery's public tile service under its attribution terms.</li>
            <li>Season length is astronomical day length only; ice cover, stratification and turbidity are not modelled.</li>
            <li>The “Stand here” camera is a terrain-following pitch/zoom approximation in a tilted aerial view, not a true 3D eyepoint with collision.</li>
            <li>Live-camera state is a point-in-time check, not continuous monitoring. A feed can change state after the sweep; the timestamp and reason are the evidence. Nothing is recorded, and the 21 curated traffic feeds say nothing about water quality at those sites.</li>
            <li>The bloom layer is one 256 × 256 NDCI scene for the chosen date range, read from a 55 km sample box centred on the searched area. A search wider than roughly 0.5° (55 km) is sampled around its centre and the panel shows both boxes, because one Sentinel-2 tile cannot cover a continent. It is not a global or historical bloom record, not a toxin measurement, and not proof that a clear scene has no bloom.</li>
            <li>Water-body area comes from a crowd-sourced OSM polygon. It is mapped geometry, not a surveyed boundary, watershed, volume or habitat assessment; rivers and seasonal waters are especially approximate.</li>
            <li>Place search is Nominatim, submit-only and rate-limited; it returns OSM places, not validated sample sites, and ambiguous names require the region shown in each result.</li>
          </ul>
        </section>

        <section className="mb-8 space-y-3">
          <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-mist">9. Live cameras, bloom scene, water area and place search</h2>

          <h3 className="pt-1 text-[12px] font-semibold text-foam">Live public cameras</h3>
          <p className="text-[12px] leading-relaxed text-mist/80">
            The live layer carries {cameraCount} curated fixed cameras, not a global camera index. Every badge except NOT CHECKED/CHECKING is backed by a real HTTP request, and the panel prints
            the reason and evidence. LIVE requires one of: an HLS media playlist whose media sequence advanced between two fetches 11 s apart; two still fetches
            2.2 s apart with different bytes; or a provider Last-Modified inside the last 5 minutes. A master playlist alone proves nothing, because it stays
            valid for a healthy stream and a dead one.
          </p>
          <Table
            head={["State", "Evidence required", "What it does not mean"]}
            rows={[
              ["LIVE", "HLS media sequence advanced, still bytes changed, or a still Last-Modified ≤5 min old.", "Not a guarantee that the scene is interesting, that the water is visible, or that the camera is pointed where you think."],
              ["SNAPSHOT", "A valid still answered but bytes were identical and no fresh update time was supplied, or HLS did not advance while a still still worked.", "The frame is real; the camera may be offline, frozen on an old frame, or its HLS stream may be blocked while the still endpoint works."],
              ["UNAVAILABLE", "A completed check returned non-2xx, timeout, non-image content, an image over 8 MB, or HLS failed and no still was available.", "Not proof that the camera is off. A provider or CDN can refuse this server's cloud IP while serving other clients."],
              ["NOT CHECKED", "The sweep did not reach this feed, or its batch request failed; no result was received.", "Not evidence about the camera at all. It is excluded from the “checked” count and never counted as live."],
              ["CHECKING", "The browser has not received this feed's result yet.", "Not a live state, and never counted as one."],
            ]}
          />
          <p className="text-[11px] leading-relaxed text-mist/60">
            The route checks two feeds per request because the Workers runtime allows only a handful of subrequests per invocation, and the browser merges the
            chunks. A failed batch is marked NOT CHECKED and the sweep continues; the panel's “checked” count only includes feeds that returned a result. A full
            sweep can take about a minute because HLS checks wait 11 s. A manual re-check is available in the camera panel and in the viewer.
            {" "}
            {hlsCount} of the {cameraCount} feeds expose HLS; the rest are stills. These are traffic cameras in London and California, not water-quality
            sensors, and their distribution is a curation choice, not evidence about global coverage. First person in the viewer means the fixed camera's own
            viewpoint; it cannot walk, turn or zoom. HLS playback comes directly from the provider and may be blocked by CORS; when it fails, the viewer falls
            back to the provider's still through this app's proxy and says so. The optional KartaView photo is a separate, keyless archive image near the camera
            (CC BY-SA, often years old, within the requested radius after recomputing its distance from the returned coordinates); it is not a live feed.
          </p>

          <h3 className="pt-1 text-[12px] font-semibold text-foam">Bloom scene</h3>
          <p className="text-[12px] leading-relaxed text-mist/80">
            The bloom panel loads one Sentinel-2 L2A scene for the area the reader searched and the date range they chose. A large search is reduced to a sample
            box of at most about 0.5° (55 km) around its centre — one Sentinel-2 tile cannot cover a continent — and the panel names that sample box. Earth Search is asked
            for scenes that cover the sample box with under 25% cloud, newest first, inside the chosen dates. The default dates are the last 90 days; before that
            they are the reader's choice, not a hidden Lake Erie season. B04 red, B05 red-edge and the SCL scene-classification band are read from Cloud-Optimised
            GeoTIFFs with HTTP range requests, resampled to a 256 × 256 grid, and NDCI = (B05 − B04) / (B05 + B04) is computed in the browser. SCL class 6 is
            water; cloud, land and invalid retrievals are left transparent.
          </p>
          <p className="text-[11px] leading-relaxed text-mist/60">
            The panel prints the scene id, acquisition time, cloud cover, sample box, approximate water area analysed, valid-pixel coverage and NDCI statistics.
            NDCI is a chlorophyll-a proxy, not a chlorophyll concentration, toxin measurement, species identification or confirmed bloom event. This is one dated
            scene, not a time series or a climatology; a clear-water result is not evidence that no bloom exists. If no scene covers the area in the chosen dates,
            the panel reports that; it does not fall back to a Lake Erie scene. The 20 m red-edge band is resampled, so small patches are smoothed.
          </p>

          <h3 className="pt-1 text-[12px] font-semibold text-foam">Water-body area</h3>
          <p className="text-[12px] leading-relaxed text-mist/80">
            Clicking the map in explore mode asks Nominatim for the enclosing OSM water polygon with <code className="rounded bg-deep px-1">layer=natural</code>.
            Administrative boundaries are refused rather than drawn as a lake. Area is computed from the returned rings with a spherical-excess formula,
            subtracting holes; it is not a degree-space shoelace. The panel shows the OSM object, tags, centroid and the mapped geometry, and caches the lookup for
            10 minutes.
          </p>
          <p className="text-[11px] leading-relaxed text-mist/60">
            OSM water coverage is crowd-sourced and incomplete: small ponds, seasonal water and some coastal polygons are missing or simplified. A river or canal
            polygon may be a mapped channel rather than a whole basin. The area is geometry, not habitat quality, volume, shoreline length or watershed area, and
            the basemap imagery is an archive mosaic rather than a current picture.
          </p>

          <h3 className="pt-1 text-[12px] font-semibold text-foam">Place search</h3>
          <p className="text-[12px] leading-relaxed text-mist/80">
            Search is submit-only, not autocomplete, and follows Nominatim's one-request-per-second policy. Results are OSM places under ODbL, not PhycoLens
            sites. Picking a result flies the map to its point or bounding box; duplicate and ambiguous place names are common, so the displayed country or region
            is part of the result.
          </p>
        </section>

        <section className="mb-10 space-y-3">
          <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-mist">10. Optional model narrative</h2>
          <p className="text-[12px] leading-relaxed text-mist/80">
            If an <code className="rounded bg-deep px-1">OPENAI_API_KEY</code> is configured on the server <em>and</em> a request asks for it
            (<code className="rounded bg-deep px-1">narrative=1</code>), the app adds a short prose summary. It is off by default, it never changes a score, and
            any failure falls back to the deterministic summary. The rating itself never needs a key.
          </p>
        </section>

        <section className="mb-8 space-y-3">
          <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-mist">11. Species niche view</h2>
          <p className="text-[12px] leading-relaxed text-mist/80">
            The species panel answers a different question from the index: where can one species live across the world? Pick{" "}
            <strong className="text-foam">Tisochrysis lutea</strong>, <strong className="text-foam">Nannochloropsis oculata</strong>, or any of the ten genera the
            app already lists. The panel has its own switch for the layer and it starts off; the record dots follow the open panel, not the switch. The layer and the records are never merged into one number.
          </p>
          <p className="text-[12px] leading-relaxed text-mist/80">
            <strong className="text-foam">The layer</strong> is a 5° world grid built from NOAA World Ocean Atlas 2018 annual means: sea-surface salinity and
            sea-surface temperature, 1° decadally averaged over 1955–2017. Each 5° cell is the mean of the valid 1° surface values in its block, and a cell is kept
            only when both fields have at least three valid values, so a coast cannot turn one pixel into a number. Each cell is drawn as a 5° square, but the share
            counts it for its water part only: the grid stores the 25-cell water mask from the same two files, and each cell is weighted by cos(latitude) × its water
            fraction. A mostly-land square therefore counts less than an open-ocean one. The map fades a square by the same water fraction; that fade is a faded grid,
            not a coastline. The third axis uses the
            same season proxy as the index, with annual mean daylight. The fit is the <strong className="text-foam">lowest</strong> of the three axis scores, so one failed axis cannot be hidden by two good
            ones; a cell counts as suitable at 0.5 of 1 or more. The layer has no PAR and no nutrient proxy, because this build has no global field for either.
          </p>
          <p className="text-[12px] leading-relaxed text-mist/80">
            <strong className="text-foam">The range</strong> is never invented. A species entry uses a published species-level range when one is committed: for
            T. lutea, the profile cites 35.9 ± 4.8 g/L salinity and 21.2 ± 5.8 °C across the ocean regions where it was detected, and the panel uses mean ± 1 SE.
            When no species range is committed, the entry uses that genus' prior from section 7 and says so. A published mean ± 1 SE describes where the alga was
            found, not a laboratory tolerance limit.
          </p>
          <p className="text-[12px] leading-relaxed text-mist/80">
            <strong className="text-foam">The records</strong> are the same cleaned GBIF and OBIS rows the rest of the app uses, drawn in a separate colour. Cleaning
            removes duplicate taxon-cell-day rows, genus-only rows and records with coordinate problems, so the dot count is smaller than the raw harvest; the panel
            prints both. A record is a place someone sampled. It is not an abundance estimate, and it is not proof that the species is absent anywhere else.
          </p>
          <p className="text-[12px] leading-relaxed text-mist/80">
            The plain summary states three things and nothing more: the water-weighted share of assessed ocean that fits, counting each cell for its water part only;
            the places with the most cleaned records; and how many of those records fall in fitting cells. If records and layer disagree, the summary says so rather
            than picking a winner.
          </p>
          <p className="text-[11px] leading-relaxed text-mist/60">
            Limits. The layer is an annual climate average, not today's water; a 5° cell is about 550 km across at the equator and can span a shelf, a front and
            open ocean; the water fade follows the 1° WOA18 mask, so its edge is coarse and is not a coastline; a global mean cannot see upwelling, ice cover, turbidity or a local bloom. The layer does not use pH, nitrate or phosphate, because none of
            those is connected, and it does not change the headline index or any weight. The spread of cleaned records is sampling effort, so a coast with four
            records and a remote basin with none are not a comparison of abundance. Species records are cleaned at taxon-cell-day level on a 0.5° cell, so a repeat on the
            same day contributes one dot and a survey on another day adds another.
          </p>
        </section>

        <div className="border-t border-line/70 pt-4 text-[10px] text-mist/50">
          Data: GBIF (gbif.org), OBIS (obis.org), Open-Meteo (open-meteo.com, CC BY 4.0), NOAA World Ocean Atlas 2018 (NCEI), Esri World Imagery, AWS Terrain Tiles,
          OpenFreeMap/OpenStreetMap (ODbL), Nominatim (ODbL), TfL JamCams, Caltrans CCTV, KartaView (CC BY-SA), Sentinel-2 L2A via Element84 Earth Search (ESA
          Copernicus). Build{" "}
          {EVIDENCE_META.generatedAt.slice(0, 10)}.
        </div>
      </div>
    </main>
  );
}
