import { NextResponse } from "next/server";
import { issueChallenge } from "@/lib/observations/guard";
import { ensureObservationStore } from "@/lib/observations/store";
import { clientIp } from "@/lib/api";

export const dynamic = "force-dynamic";

const buckets = new Map<string, { count: number; reset: number }>();

/**
 * POST /api/observations/pow
 *
 * Hands out a single-use challenge for the submission form. No account, no
 * captcha: the client has to burn a fraction of a second of hashing, and the
 * server remembers which challenges it issued, to which client, and whether they
 * have been spent.
 */
export async function POST(request: Request) {
  await ensureObservationStore();

  // Cheap first line of defence so one client cannot mint thousands of tokens.
  const ip = clientIp(request);
  const now = Date.now();
  const bucket = buckets.get(ip);
  if (!bucket || bucket.reset < now) buckets.set(ip, { count: 1, reset: now + 60_000 });
  else if (bucket.count >= 20) {
    return NextResponse.json({ error: "Too many challenge requests. Wait a minute." }, { status: 429, headers: { "retry-after": "60" } });
  } else bucket.count += 1;

  const challenge = await issueChallenge(request);
  return NextResponse.json(challenge, { headers: { "cache-control": "no-store" } });
}
