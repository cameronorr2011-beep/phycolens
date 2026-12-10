import { readFileSync } from "node:fs";

let passed = 0;
let failed = 0;

function check(name, condition) {
  if (condition) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}`);
  }
}

const source = readFileSync("components/StreetView.tsx", "utf8");

console.log("PhycoLens street-view source test\n");

check("panorama sky is mapped to the top of the texture", source.includes("0.5 + asin("));
check("the inverted panorama mapping is gone", !source.includes("0.5 - asin("));
check("the phone panel leaves room above it", source.includes("bottom-[46dvh] lg:bottom-0"));
check("the provider name comes from the API", source.includes("shot.providerLabel"));
check("KartaView is a known provider", source.includes('"kartaview"'));

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
