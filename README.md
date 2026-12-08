# PhycoLens

A 3D globe of microalgae habitats that answers one question: **where are
interesting strains likely, and why does the evidence say so?**

Live: https://phycolens-oqzu1s-preview.freebuff.site

Built for Cameron Orr / Orr Biologicals. Every score prints its weights, every
input prints its source, and anything model-inferred is labelled on the score
itself.

## What is real

| Layer | Count | Source |
| --- | --- | --- |
| Data-derived sites | 266 | 7,078 real GBIF + OBIS records for ten target genera, clustered at 55 km |
| Editorial sites | 7 | Hand-written extreme habitats, each with a cited paper or institution |
| Community sites | 0 at seed | Added in-app, versioned and moderated |
| Live conditions | per point | Open-Meteo forecast, marine and flood APIs (keyless) |
| Base map | global | Esri World Imagery + AWS Terrain Tiles (keyless, DEM proxied) |

## Quick start

```bash
npm install
npm run dev                                  # http://localhost:3000
npx tsc --noEmit                             # typecheck
node scripts/smoke-test.mjs http://localhost:3000   # 43 API checks
npm run fetch:data                           # re-harvest GBIF + OBIS
node scripts/build-sites.mjs                 # rebuild clusters and sites
```

Stack: Next.js 16.4.5 App Router, TypeScript, Tailwind 4, MapLibre GL JS 5,
Cloudflare Workers + D1 via @opennextjs/cloudflare. Schema and seed are created
lazily and idempotently, so a fresh database is usable on first request.

routes: `/api/sites`, `/api/sites/[slug]`, `.../history`, `.../revert`,
`.../rate`, `/api/assess`, `/api/environment`, `/api/moderation`,
`/api/dem/[z]/[x]/[y]` (CORS-safe elevation tile proxy).

The full provenance, weight tables, confidence formulas, limits and the list of
what needs a paid key are documented in the project README and on the live
`/methodology` page.