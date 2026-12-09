import { NextResponse } from "next/server";
import { BUILD } from "@/lib/build-stamp";

// Reports the commit this build was made from. `npm run deploy-check` reads it
// and compares it with the head of main, so a live site that lags behind the
// repository can be proven, not guessed.
export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(
    { app: "phycolens", ...BUILD },
    { headers: { "cache-control": "no-store" } },
  );
}
