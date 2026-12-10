/**
 * One outbound-request budget for one prediction.
 *
 * A Worker invocation has a hard cap on subrequests, and a dry click used to
 * spend it on the 10 km JRC scan before terrain was reached. This budget makes
 * the cap explicit: the engine installs it around the whole prediction, every
 * counted fetch is one request, and a request past the limit is refused with a
 * plain message. Each reader already turns a failed fetch into a soft failure
 * with its own wording, so a refused request becomes a stated "not read", never
 * a 500 and never a made-up value.
 *
 * Only the hosts this engine talks to are counted. A concurrent request served
 * by the same isolate to some other host is passed through untouched.
 */
export const PREDICT_SUBREQUEST_LIMIT = 17;

const COUNTED_HOSTS = [
  "nominatim.openstreetmap.org",
  "storage.googleapis.com",
  "global-surface-water.storage.googleapis.com",
  "s3.amazonaws.com",
  "api.open-meteo.com",
  "marine-api.open-meteo.com",
  "flood-api.open-meteo.com",
  "power.larc.nasa.gov",
];

export interface SubrequestBudget {
  used: number;
  limit: number;
  refused: boolean;
}

export function createBudget(limit: number = PREDICT_SUBREQUEST_LIMIT): SubrequestBudget {
  return { used: 0, limit, refused: false };
}

export function remaining(budget: SubrequestBudget): number {
  return Math.max(0, budget.limit - budget.used);
}

function counted(baseFetch: typeof fetch, budget: SubrequestBudget): typeof fetch {
  return ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (!COUNTED_HOSTS.some((host) => url.includes(host))) return baseFetch(input, init);
    if (budget.used >= budget.limit) {
      budget.refused = true;
      return Promise.reject(new Error(`the subrequest budget of ${budget.limit} for this click was used`));
    }
    budget.used += 1;
    return baseFetch(input, init);
  }) as typeof fetch;
}

/**
 * Run a prediction under the budget. The readers call the global fetch, so the
 * counted version is installed for this call only and removed afterwards.
 */
export async function withBudget<T>(budget: SubrequestBudget, task: () => Promise<T>): Promise<T> {
  const previous = globalThis.fetch;
  const wrapped = counted(previous, budget);
  // Another route in the same isolate can read this marker and use the
  // unwrapped fetch, so one route's budget cannot swallow another's request.
  (wrapped as unknown as { __phycoBaseFetch?: typeof fetch }).__phycoBaseFetch = previous;
  globalThis.fetch = wrapped;
  try {
    return await task();
  } finally {
    if (globalThis.fetch === wrapped) globalThis.fetch = previous;
  }
}
