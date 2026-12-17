// Gradle `cliFile` wrapper around `expo export:embed`, used by CI native releases.
//
// The React Native Gradle plugin runs Metro once to produce the JS bundle, then
// compiles it to Hermes bytecode in place. The matching Nitro OTA published by
// the same workflow needs the plain-JS bundle, which used to cost a second full
// Metro pass. When APEX_EMBED_CAPTURE_DIR is set, this wrapper:
//   1. runs the real Expo CLI with the exact arguments Gradle passed, except
//      `--minify true` so the output matches what `scripts/ota/build-nitro-ota.mjs`
//      produces (Hermes compiles minified JS fine; OTA devices already run it),
//   2. copies the JS bundle and exported assets into the capture dir before
//      Gradle's hermesc step overwrites the bundle with bytecode.
// `build-nitro-ota.mjs --prebuilt-dir <capture dir>` then reuses that output.
//
// Without APEX_EMBED_CAPTURE_DIR it is a plain pass-through (android/app/build.gradle
// only selects this wrapper when the variable is set).
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const require = createRequire(import.meta.url);
const expoCliPath = require.resolve("@expo/cli", {
  paths: [require.resolve("expo/package.json")],
});

const args = process.argv.slice(2);
const captureDirEnv = process.env.APEX_EMBED_CAPTURE_DIR?.trim();

function argValue(name) {
  const index = args.indexOf(name);
  return index >= 0 && index + 1 < args.length ? args[index + 1] : undefined;
}

if (captureDirEnv) {
  const minifyIndex = args.indexOf("--minify");
  if (minifyIndex >= 0 && minifyIndex + 1 < args.length) {
    args[minifyIndex + 1] = "true";
  } else {
    args.push("--minify", "true");
  }
}

const result = spawnSync(process.execPath, [expoCliPath, ...args], {
  stdio: "inherit",
});
if (result.status !== 0) {
  process.exit(result.status ?? 1);
}

if (captureDirEnv) {
  const platform = argValue("--platform");
  const bundleOutput = argValue("--bundle-output");
  const assetsDest = argValue("--assets-dest");
  if (!platform || !bundleOutput || !assetsDest) {
    console.error(
      "[export-embed-capture] Missing --platform/--bundle-output/--assets-dest; cannot capture bundle."
    );
    process.exit(1);
  }

  const captureDir = resolve(captureDirEnv);
  const bundleName = platform === "ios" ? "main.jsbundle" : "index.android.bundle";
  rmSync(captureDir, { recursive: true, force: true });
  mkdirSync(captureDir, { recursive: true });
  cpSync(resolve(assetsDest), captureDir, { recursive: true });

  // Drop the trailing `//# sourceMappingURL` / `//# debugId` comments that the
  // --sourcemap-output flag adds; the result is byte-identical to the bundle
  // `build-nitro-ota.mjs` builds with Metro.
  const bundle = readFileSync(resolve(bundleOutput), "utf8").replace(
    /(?:\n\/\/# (?:sourceMappingURL|debugId)=[^\n]*)+\s*$/,
    ""
  );
  writeFileSync(resolve(captureDir, bundleName), bundle, "utf8");
  writeFileSync(
    resolve(captureDir, "capture.meta.json"),
    `${JSON.stringify(
      {
        platform,
        bundleName,
        otaVersion: process.env.EXPO_PUBLIC_BUNDLED_OTA_VERSION?.trim() ?? null,
      },
      null,
      2
    )}\n`,
    "utf8"
  );
  console.log(`[export-embed-capture] Captured ${platform} JS bundle + assets at ${captureDir}`);
}
