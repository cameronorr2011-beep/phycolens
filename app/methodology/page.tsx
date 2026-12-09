import Link from "next/link";
import PlainWords from "@/components/PlainWords";
import { GENERA } from "@/lib/genera";
import { LOCATION_WEIGHTS, STRAIN_WEIGHTS, LANE_WEIGHTS, METHODOLOGY_VERSION } from "@/lib/scoring";
import { EVIDENCE_META } from "@/lib/evidence";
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
          This page is the full audit trail for every number in the app. Scores are deterministic: the same inputs always produce the same rating, with no
          model API, no hidden coefficients and no invented observations. Where an input is missing, it is labelled missing rather than guessed at silently.
          Methodology version {METHODOLOGY_VERSION}.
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
              ["Score and confidence", "Model-inferred by the formulas below, from the inputs listed. Not measured in the field.", "Recomputed on every request"],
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
        </section>

        <section className="mb-8 space-y-3">
          <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-mist">3. The /10 strain rating</h2>
          <p className="text-[12px] leading-relaxed text-mist/80">
            Two lanes: location suitability ({LANE_WEIGHTS.location} points) and strain potential ({LANE_WEIGHTS.strain} points). Each input has a weight and a
            0–1 subscore; contributions are weight × subscore, and the final score is
            <code className="mx-1 rounded bg-deep px-1">5.5 × location + 4.5 × strain</code>. Every subscore, its raw input, its evidence class
            (measured / inferred / proxy / missing) and its contribution are shown in the panel.
          </p>
          <Table
            head={["Input", "Weight", "Computed from", "Evidence class"]}
            rows={[
              ...LOCATION_WEIGHTS.map((w) => [
                `${w.label} (location)`,
                w.weight,
                {
                  salinity: "OBIS sea-surface salinity median, editorial site salinity, or a stated open-ocean 35 PSU assumption. Subscore = best niche membership across the ten genera.",
                  thermal: "OBIS in-situ water temperature median, Open-Meteo Marine sea-surface temperature, or air temperature as an explicit proxy.",
                  light: "Peak UV index (scaled against 10) from Open-Meteo, or current shortwave radiation scaled against 900 W/m².",
                  nutrients: "Proxy only: modelled river discharge (Open-Meteo Flood), today's precipitation, and nearby algal records. No measured N/P is used.",
                  season: "Astronomical days per year with ≥10 h daylight plus today's day length. Ice cover and water temperature are not included.",
                  access: "Heuristic: terrain elevation, distance to the nearest recorded site, and whether the point is open water.",
                }[w.key] ?? "",
                {
                  salinity: "measured / inferred / missing",
                  thermal: "measured / proxy",
                  light: "measured",
                  nutrients: "proxy",
                  season: "inferred",
                  access: "proxy",
                }[w.key] ?? "",
              ]),
              ...STRAIN_WEIGHTS.map((w) => [
                `${w.label} (strain)`,
                w.weight,
                {
                  evidence: "log10(1 + records)/log10(121), distinct datasets/4, recency since the latest record, all damped by distance to the nearest cluster.",
                  ecology: "Extremophile prior: salinity above 40 PSU, pH away from 8, and temperature above 28 °C each raise the weight.",
                  genusFit: "Mean of salinity, temperature and pH niche membership for the best-fitting target genus.",
                  gap: "(1 − records/60) × (0.4 + 0.85 × genus fit): plausible but undersampled habitats score higher.",
                }[w.key] ?? "",
                "inferred",
              ]),
            ]}
          />
          <p className="text-[11px] leading-relaxed text-mist/60">
            Bands: 8.0+ exceptional, 6.5+ strong, 5.0+ reasonable, 3.5+ weak, below 3.5 poor. Candidate genera are ranked by 0.6 × niche membership +
            0.4 × log-scaled local record count, and labelled strong (≥0.65), possible (≥0.42) or unlikely.
          </p>
        </section>

        <section className="mb-8 space-y-3">
          <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-mist">4. Confidence, two separate halves</h2>
          <p className="text-[12px] leading-relaxed text-mist/80">
            Model confidence answers “how strong is the underlying evidence?” Community confidence answers “how many independent people corroborate it, and how
            much do they agree?” They are never merged into one number without showing both. The combined value is
            <code className="mx-1 rounded bg-deep px-1">overall = 0.65 × model + 0.35 × community</code>.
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
          <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-mist">5. Risk, corrosion and handling guidance</h2>
          <p className="text-[12px] leading-relaxed text-mist/80">
            Rules, not opinions, and each item prints the rule that fired. Salinity ≥ 80 PSU triggers severe chloride corrosion guidance (HDPE/PP/PVDF, 904L
            or duplex where metal is unavoidable); 30–79 PSU triggers 316L-minimum guidance. pH ≥ 9 or an alkaline classification triggers carbonate scaling
            and caustic-handling guidance. Thermal or hot-spring classification triggers H₂S and silica-scaling guidance. Marine and brackish sites trigger
            biofouling guidance; freshwater or unknown sites trigger grazing and contamination guidance; habitats at or below 10 °C trigger cold-chain guidance.
            Missing salinity is called out explicitly instead of being assumed.
          </p>
        </section>

        <section className="mb-8 space-y-3">
          <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-mist">6. Genus niche priors</h2>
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
          <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-mist">7. Limits you should assume</h2>
          <ul className="list-disc space-y-1.5 pl-5 text-[12px] leading-relaxed text-mist/80">
            <li>Occurrence records measure sampling effort. Well-studied coasts look richer than remote basins regardless of biology.</li>
            <li>One page of up to 300 records per taxon per source is harvested. GBIF holds far more for some genera; clusters are therefore illustrative of where records exist, not a complete census.</li>
            <li>Nutrients and accessibility are proxies. There is no keyless global nutrient raster in this build, and this is stated on every score that uses them.</li>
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
          <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-mist">8. Live cameras, bloom scene, water area and place search</h2>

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
          <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-mist">9. Optional model narrative</h2>
          <p className="text-[12px] leading-relaxed text-mist/80">
            If an <code className="rounded bg-deep px-1">OPENAI_API_KEY</code> is configured on the server <em>and</em> a request asks for it
            (<code className="rounded bg-deep px-1">narrative=1</code>), the app adds a short prose summary. It is off by default, it never changes a score, and
            any failure falls back to the deterministic summary. The rating itself never needs a key.
          </p>
        </section>

        <div className="border-t border-line/70 pt-4 text-[10px] text-mist/50">
          Data: GBIF (gbif.org), OBIS (obis.org), Open-Meteo (open-meteo.com, CC BY 4.0), Esri World Imagery, AWS Terrain Tiles, OpenFreeMap/OpenStreetMap (ODbL),
          Nominatim (ODbL), TfL JamCams, Caltrans CCTV, KartaView (CC BY-SA), Sentinel-2 L2A via Element84 Earth Search (ESA Copernicus). Build{" "}
          {EVIDENCE_META.generatedAt.slice(0, 10)}.
        </div>
      </div>
    </main>
  );
}
