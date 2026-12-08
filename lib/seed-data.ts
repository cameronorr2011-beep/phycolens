import sitesFile from "@/data/sites.json";
import type { SitePayload } from "./types";

export interface SeedSite extends SitePayload {
  slug: string;
  name: string;
  kind: "data" | "editorial";
  lat: number;
  lon: number;
  records: number;
  seedKey: string;
  editor?: string;
}

const file = sitesFile as unknown as { generatedAt: string; count: number; sites: SeedSite[] };

export const SEED_SITES: SeedSite[] = file.sites;
export const SEED_GENERATED_AT = file.generatedAt;

/** Bump when data/sites.json changes so existing deployments reseed. */
export const SEED_VERSION = `sites-${file.generatedAt}`;
