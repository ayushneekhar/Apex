// Single Metro pass for CI native releases, shared by the APK and the matching Nitro OTA.
//
// The React Native Gradle plugin runs Metro (`export:embed`) and then compiles the
// result to Hermes bytecode in place. The Nitro OTA published by the same workflow
// needs the plain-JS bundle, which used to cost a second Metro pass. On top of that,
// Gradle tends to schedule the Metro task behind the C++ builds, putting ~50s of
// Metro on the critical path.
//
// This script has two modes, selected by APEX_EMBED_CAPTURE_DIR (<dir>):
//
//   1. Producer (`--produce --platform android`, started in the background by the
//      workflow before ./gradlew): runs `expo export:embed` with the same flags
//      `scripts/ota/build-nitro-ota.mjs` uses (minified, non-dev), so Metro overlaps
//      Gradle's configuration phase. Output layout:
//        <dir>/bundle/<bundle> + exported assets   (the OTA snapshot payload)
//        <dir>/<bundle>.packager.map               (for Gradle's source-map compose step)
//        <dir>/capture.meta.json                   (status, otaVersion, entryFile)
//
//   2. Gradle `cliFile` wrapper (android/app/build.gradle selects it when the env var
//      is set; Gradle invokes it as `<script> export:embed ...args`): waits for the
//      producer and copies its output to the paths Gradle asked for, so hermesc runs
//      on exactly the JS the OTA ships. If no producer ran, it failed, or its inputs
//      don't match, it runs Metro itself (minified) and writes the same layout.
//
// `build-nitro-ota.mjs --prebuilt-dir <dir>` then reuses <dir>/bundle.
// Hermes compiles minified JS fine, and OTA devices already run this exact bundle.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const expoCliPath = require.resolve("@expo/cli", {
  paths: [require.resolve("expo/package.json")],
});

const WAIT_TIMEOUT_MS = 15 * 60 * 1000;
const log = (message) => console.log(`[export-embed-capture] ${message}`);

const captureDirEnv = process.env.APEX_EMBED_CAPTURE_DIR?.trim();
const otaVersion = process.env.EXPO_PUBLIC_BUNDLED_OTA_VERSION?.trim() ?? null;
const argv = process.argv.slice(2);

function argValue(args, name) {
  const index = args.indexOf(name);
  return index >= 0 && index + 1 < args.length ? args[index + 1] : undefined;
}

function bundleNameFor(platform) {
  return platform === "ios" ? "main.jsbundle" : "index.android.bundle";
}

function writeJsonAtomic(filePath, value) {
  const tmp = `${filePath}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  renameSync(tmp, filePath);
}

function readMeta(captureDir) {
  const metaPath = resolve(captureDir, "capture.meta.json");
  return existsSync(metaPath) ? JSON.parse(readFileSync(metaPath, "utf8")) : null;
}

function resolveEntryFile(platform) {
  const result = spawnSync(
    process.execPath,
    ["-e", "require('expo/scripts/resolveAppEntry')", projectRoot, platform, "absolute"],
    { cwd: projectRoot, encoding: "utf8" }
  );
  if (result.status !== 0) {
    throw new Error(`resolveAppEntry failed: ${result.stderr}`);
  }
  return result.stdout.trim();
}

// Runs Metro with the OTA build's flags and writes the capture layout into captureDir.
function runMetroIntoCapture(captureDir, platform, entryFile, extraArgs = []) {
  const bundleName = bundleNameFor(platform);
  const bundleDir = resolve(captureDir, "bundle");
  const bundlePath = resolve(bundleDir, bundleName);
  const mapPath = resolve(captureDir, `${bundleName}.packager.map`);
  rmSync(captureDir, { recursive: true, force: true });
  mkdirSync(bundleDir, { recursive: true });
  writeJsonAtomic(resolve(captureDir, "capture.meta.json"), {
    status: "running",
    platform,
    bundleName,
    otaVersion,
    entryFile,
  });

  const startedAt = Date.now();
  const result = spawnSync(
    process.execPath,
    [
      expoCliPath,
      "export:embed",
      "--platform",
      platform,
      "--dev",
      "false",
      "--reset-cache",
      "--entry-file",
      entryFile,
      "--bundle-output",
      bundlePath,
      "--assets-dest",
      bundleDir,
      "--sourcemap-output",
      mapPath,
      "--minify",
      "true",
      ...extraArgs,
    ],
    { cwd: projectRoot, stdio: "inherit" }
  );

  const ok = result.status === 0 && existsSync(bundlePath) && existsSync(mapPath);
  if (ok) {
    // Drop the trailing `//# sourceMappingURL` / `//# debugId` comments that
    // --sourcemap-output adds, so the bundle is byte-identical to the one
    // build-nitro-ota.mjs builds with Metro.
    const bundle = readFileSync(bundlePath, "utf8").replace(
      /(?:\n\/\/# (?:sourceMappingURL|debugId)=[^\n]*)+\s*$/,
      ""
    );
    writeFileSync(bundlePath, bundle, "utf8");
  }
  writeJsonAtomic(resolve(captureDir, "capture.meta.json"), {
    status: ok ? "ok" : "failed",
    platform,
    bundleName,
    otaVersion,
    entryFile,
    durationMs: Date.now() - startedAt,
  });
  log(`Metro ${ok ? "finished" : "FAILED"} in ${Math.round((Date.now() - startedAt) / 1000)}s → ${captureDir}`);
  return ok;
}

async function waitForProducer(captureDir) {
  const deadline = Date.now() + WAIT_TIMEOUT_MS;
  let meta = readMeta(captureDir);
  if (meta?.status === "running") {
    log("Waiting for background Metro bundle...");
  }
  while (meta?.status === "running" && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 1000));
    meta = readMeta(captureDir);
  }
  return meta;
}

async function gradleWrapper(captureDir, args) {
  const platform = argValue(args, "--platform");
  const entryFile = argValue(args, "--entry-file");
  const bundleOutput = argValue(args, "--bundle-output");
  const assetsDest = argValue(args, "--assets-dest");
  const sourcemapOutput = argValue(args, "--sourcemap-output");
  if (args[0] !== "export:embed" || !platform || !entryFile || !bundleOutput || !assetsDest || !sourcemapOutput) {
    console.error(`[export-embed-capture] Unexpected Gradle arguments: ${args.join(" ")}`);
    process.exit(1);
  }

  const meta = await waitForProducer(captureDir);
  const reusable =
    meta?.status === "ok" &&
    meta.platform === platform &&
    meta.otaVersion === otaVersion &&
    resolve(meta.entryFile) === resolve(projectRoot, entryFile);

  if (reusable) {
    log(`Reusing background Metro bundle (${Math.round((meta.durationMs ?? 0) / 1000)}s)`);
  } else {
    log(`No reusable background bundle (status=${meta?.status ?? "none"}); running Metro here.`);
    const extra = args.includes("--verbose") ? ["--verbose"] : [];
    if (!runMetroIntoCapture(captureDir, platform, resolve(projectRoot, entryFile), extra)) {
      process.exit(1);
    }
  }

  const bundleName = bundleNameFor(platform);
  const bundleDir = resolve(captureDir, "bundle");
  mkdirSync(dirname(resolve(bundleOutput)), { recursive: true });
  mkdirSync(resolve(assetsDest), { recursive: true });
  mkdirSync(dirname(resolve(sourcemapOutput)), { recursive: true });
  cpSync(resolve(bundleDir, bundleName), resolve(bundleOutput));
  cpSync(resolve(captureDir, `${bundleName}.packager.map`), resolve(sourcemapOutput));
  cpSync(bundleDir, resolve(assetsDest), {
    recursive: true,
    filter: (src) => resolve(src) !== resolve(bundleDir, bundleName),
  });
  log(`Copied bundle, source map and assets into Gradle outputs`);
}

if (!captureDirEnv) {
  console.error("[export-embed-capture] APEX_EMBED_CAPTURE_DIR is required.");
  process.exit(1);
}
const captureDir = resolve(captureDirEnv);

if (argv[0] === "--produce") {
  const platform = argValue(argv, "--platform") ?? "android";
  process.exit(runMetroIntoCapture(captureDir, platform, resolveEntryFile(platform)) ? 0 : 1);
} else {
  await gradleWrapper(captureDir, argv);
}
