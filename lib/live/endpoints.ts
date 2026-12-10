/**
 * Every live-data endpoint this app calls, in one place.
 *
 * ALL ENDPOINTS IN THIS FILE ARE KEYLESS. They need no account, no token and no
 * paid plan. The panel prints the source name and the timestamp beside each
 * value so a reader can check it.
 *
 * Covers:
 *  - Wind, gusts, air temperature and rain at a point, worldwide, hourly.
 *  - Ocean current speed and direction, wave height and sea-surface temperature,
 *    on the global ocean grid, hourly.
 *  - Active tropical systems from NOAA NHC (Atlantic, eastern and central
 *    Pacific). The NHC feed is keyless and public.
 *  - Sentinel-2 L2A scenes through Element 84 Earth Search, for NDCI.
 */

export interface KeylessEndpoint {
  /** The base URL, shown to the reader as the source link. */
  url: string;
  /** What this endpoint gives the panel. */
  gives: string;
  /** True for every entry here. Kept explicit so a future paid source stands out. */
  keyless: true;
}

export const KEYLESS_ENDPOINTS = {
  forecast: {
    url: "https://api.open-meteo.com/v1/forecast",
    gives: "Air temperature, wind speed, wind direction, gusts and rain at a point, worldwide, hourly",
    keyless: true,
  },
  marine: {
    url: "https://marine-api.open-meteo.com/v1/marine",
    gives: "Ocean current speed and direction, wave height and sea-surface temperature on the global ocean grid, hourly",
    keyless: true,
  },
  nhcStorms: {
    url: "https://www.nhc.noaa.gov/CurrentStorms.json",
    gives: "Active tropical systems in the Atlantic, eastern Pacific and central Pacific",
    keyless: true,
  },
  erddap: {
    url: "https://coastwatch.pfeg.noaa.gov/erddap/griddap",
    gives: "VIIRS chlorophyll-a and MUR sea-surface temperature (ocean grid)",
    keyless: true,
  },
  sentinelSearch: {
    url: "https://earth-search.aws.element84.com/v1/search",
    gives: "Sentinel-2 L2A scene search for NDCI",
    keyless: true,
  },
} satisfies Record<string, KeylessEndpoint>;

/** The NHC feed covers these basins. It is not a global storm feed. */
export const NHC_BASINS = "Atlantic, eastern Pacific and central Pacific";

/** True when every endpoint above still needs no key. */
export const ALL_SOURCES_KEYLESS = Object.values(KEYLESS_ENDPOINTS).every((endpoint) => endpoint.keyless);
