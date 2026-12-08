import type { NextConfig } from "next";
import { initOpenNextCloudflareForDev } from "@opennextjs/cloudflare";

// Gives `next dev` the same D1/R2 bindings the Worker gets in production, using
// the local emulation described by the generated Wrangler config.
initOpenNextCloudflareForDev({ configPath: "./freebuff.wrangler.jsonc" });

const nextConfig: NextConfig = {
  reactStrictMode: true,
};

export default nextConfig;
