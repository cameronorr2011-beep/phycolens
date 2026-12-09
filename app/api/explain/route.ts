import { NextResponse } from "next/server";
import { explainEvidence, explainMethodology, explainSpecies, templateEvidence, templateMethodology, templateSpecies } from "@/lib/explain";
import { speciesProfile } from "@/lib/species/catalog";
import { fingerprint, rateLimit } from "@/lib/api";

export const dynamic = "force-dynamic";

/**
 * GET /api/explain?kind=methodology|evidence|species[&key=<gbif-key>]
 *
 * Words about numbers that are already final. Groq writes them when a key is
 * set; the deterministic template answers otherwise. This route never returns
 * a score, and nothing that displays a score reads this route.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const kind = url.searchParams.get("kind") ?? "methodology";

  if (kind !== "methodology" && kind !== "evidence" && kind !== "species") {
    return NextResponse.json({ error: "kind must be methodology, evidence or species." }, { status: 400 });
  }

  const budget = rateLimit(`explain:${await fingerprint(request, "explain")}`, 30, 60 * 60 * 1000);

  if (kind === "methodology") {
    const result = budget.ok ? await explainMethodology() : templateMethodology();
    return NextResponse.json(result, { headers: { "cache-control": "public, max-age=600, s-maxage=3600" } });
  }

  if (kind === "evidence") {
    const result = budget.ok ? await explainEvidence() : templateEvidence();
    return NextResponse.json(result, { headers: { "cache-control": "public, max-age=600, s-maxage=3600" } });
  }

  const key = url.searchParams.get("key") ?? "";
  if (!/^\d{1,12}$/.test(key)) {
    return NextResponse.json({ error: "kind=species needs a numeric GBIF key, e.g. &key=3201505." }, { status: 400 });
  }
  const profile = speciesProfile(key);
  if (!profile) {
    return NextResponse.json({ error: `No committed profile for GBIF key ${key}.` }, { status: 404 });
  }
  const result = budget.ok ? await explainSpecies(profile) : templateSpecies(profile);
  return NextResponse.json(result, { headers: { "cache-control": "public, max-age=600, s-maxage=3600" } });
}
