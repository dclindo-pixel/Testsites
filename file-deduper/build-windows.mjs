#!/usr/bin/env node
// Builds DuplicateFileFinder.exe: one file for Windows 10/11 (64-bit).
// No Node.js install is needed on the PC that runs the .exe.
//
// How it works:
//   1. esbuild joins server.mjs + lib/*.mjs into one CommonJS file and
//      builds the public/ files (HTML, CSS, JS) into it as text.
//   2. Node's Single Executable Application tool makes a blob from that file.
//   3. postject puts the blob into a copy of node.exe for Windows.
//   4. If a signing certificate is configured, signtool.exe signs the .exe.
//      Signing must come last: the injection in step 3 breaks any old signature.
//
// Run:  node build-windows.mjs
// Needs: internet (first run downloads node.exe, esbuild and postject).
//
// Optional signing settings (see README.md, "Sign the app"):
//   DEDUPER_SIGN_DLIB + DEDUPER_SIGN_METADATA  Azure Trusted Signing (dlib and metadata.json)
//   DEDUPER_SIGN_PFX + DEDUPER_SIGN_PASSWORD  sign with a .pfx file
//   DEDUPER_SIGN_THUMBPRINT                   sign with a cert in the Windows store (USB token)
//   DEDUPER_SIGN_SUBJECT                      sign with a cert in the Windows store, by name
//   DEDUPER_SIGN_TS                           timestamp server (default: http://timestamp.digicert.com)
//   SIGNTOOL                                  full path of signtool.exe, if it is not on PATH

import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";

const APP_DIR = path.dirname(fileURLToPath(import.meta.url));
const BUILD_DIR = path.join(APP_DIR, ".build");
const CACHE_DIR = path.join(APP_DIR, ".cache");
const PUBLIC_DIR = path.join(APP_DIR, "public");
const DIST_DIR = path.join(APP_DIR, "dist");

const NODE_VERSION = "24.22.1";
const NODE_URL = `https://nodejs.org/dist/v${NODE_VERSION}/win-x64/node.exe`;
const NODE_EXE_CACHE = path.join(CACHE_DIR, `node-v${NODE_VERSION}-win-x64.exe`);
const OUT_EXE = path.join(DIST_DIR, "DuplicateFileFinder.exe");
const SEA_FUSE = "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2";

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: "inherit", ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} failed (exit ${r.status})`);
}

async function ensureBuildTools() {
  fs.mkdirSync(BUILD_DIR, { recursive: true });
  const require_ = createRequire(path.join(BUILD_DIR, "package.json"));
  try {
    require_.resolve("esbuild");
    require_.resolve("postject");
    return;
  } catch { /* install below */ }
  console.log("Installing build tools (esbuild, postject)...");
  if (!fs.existsSync(path.join(BUILD_DIR, "package.json"))) {
    fs.writeFileSync(path.join(BUILD_DIR, "package.json"), JSON.stringify({ name: "deduper-build", private: true, version: "1.0.0" }, null, 2));
  }
  const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
  run(npmCmd, ["install", "--ignore-scripts", "--no-audit", "--no-fund", "esbuild", "postject"], { cwd: BUILD_DIR, shell: process.platform === "win32" });
}

// ------------------------------------------------------------------ signing

function findSigntool() {
  if (process.env.SIGNTOOL) return process.env.SIGNTOOL;
  if (process.platform !== "win32") return null;
  // signtool.exe comes with the Windows SDK (Desktop Apps).
  try {
    const r = spawnSync("where", ["signtool"], { encoding: "utf8" });
    if (r.status === 0) return (r.stdout || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0] || null;
  } catch { /* not found */ }
  // Common install paths when PATH does not include it.
  const kits = ["C:\\Program Files (x86)\\Windows Kits\\10\\bin"];
  for (const root of kits) {
    if (!fs.existsSync(root)) continue;
    const versions = fs.readdirSync(root).filter((v) => /^\d/.test(v)).sort().reverse();
    for (const v of versions) {
      for (const arch of ["x64", "x86"]) {
        const p = path.join(root, v, arch, "signtool.exe");
        if (fs.existsSync(p)) return p;
      }
    }
  }
  return null;
}

/** Sign the built .exe if a certificate is configured. Prints why it skipped otherwise. */
function signExe(exePath, quiet = false) {
  const dlib = (process.env.DEDUPER_SIGN_DLIB || "").trim();
  const metadata = (process.env.DEDUPER_SIGN_METADATA || "").trim();
  const azure = !!(dlib || metadata);
  const pfx = (process.env.DEDUPER_SIGN_PFX || "").trim();
  const password = process.env.DEDUPER_SIGN_PASSWORD || "";
  const thumbprint = (process.env.DEDUPER_SIGN_THUMBPRINT || "").replace(/\s+/g, "");
  const subject = (process.env.DEDUPER_SIGN_SUBJECT || "").trim();
  // Azure Trusted Signing has its own timestamp server. Use the default one
  // for the other certificate paths, unless DEDUPER_SIGN_TS is set.
  const tsSet = !!(process.env.DEDUPER_SIGN_TS || "").trim();
  const timestampUrl = (tsSet ? process.env.DEDUPER_SIGN_TS : (azure ? "http://timestamp.acs.microsoft.com" : "http://timestamp.digicert.com")).trim();

  if (!azure && !pfx && !thumbprint && !subject) {
    if (!quiet) {
      console.log("Signing: skipped. No certificate settings found, so the .exe is unsigned.");
      console.log("  To sign: set DEDUPER_SIGN_DLIB + DEDUPER_SIGN_METADATA (Azure Trusted Signing),");
      console.log("  or DEDUPER_SIGN_PFX + DEDUPER_SIGN_PASSWORD, or DEDUPER_SIGN_THUMBPRINT (see README.md).");
    }
    return;
  }
  if (azure && (!dlib || !metadata)) {
    throw new Error("Azure Trusted Signing needs both DEDUPER_SIGN_DLIB and DEDUPER_SIGN_METADATA. " +
      "Set both paths to the files from your Azure Trusted Signing setup, or clear both to use another signing way.");
  }

  const signtool = findSigntool();
  if (!signtool) {
    throw new Error(
      "Signing is configured, but signtool.exe was not found. Install the Windows SDK (Signing Tools) and run the build on Windows, " +
      "or set SIGNTOOL to the full path of signtool.exe."
    );
  }

  // The password is passed as an argument, so it is never printed here.
  const args = ["sign", "/fd", "sha256", "/tr", timestampUrl, "/td", "sha256"];
  let how;
  if (azure) {
    if (!fs.existsSync(dlib)) throw new Error("Azure Trusted Signing dlib not found: " + dlib + " (DEDUPER_SIGN_DLIB)");
    if (!fs.existsSync(metadata)) throw new Error("Azure Trusted Signing metadata file not found: " + metadata + " (DEDUPER_SIGN_METADATA)");
    args.push("/dlib", dlib, "/dmdf", metadata);
    how = "Azure Trusted Signing, metadata file " + metadata;
  } else if (pfx) {
    if (!fs.existsSync(pfx)) throw new Error("Certificate file not found: " + pfx + " (DEDUPER_SIGN_PFX)");
    if (!password) throw new Error("DEDUPER_SIGN_PFX is set, but DEDUPER_SIGN_PASSWORD is empty. Set the .pfx password in a secret.");
    args.push("/f", pfx, "/p", password);
    how = "certificate file " + pfx;
  } else if (thumbprint) {
    args.push("/sha1", thumbprint);
    how = "certificate in the Windows store, thumbprint " + thumbprint;
  } else {
    args.push("/n", subject);
    how = "certificate in the Windows store, name \"" + subject + "\"";
  }
  args.push(exePath);

  console.log("Signing with " + how + "...");
  const r = spawnSync(signtool, args, { stdio: "inherit" });
  if (r.error) throw new Error("Could not start signtool.exe: " + r.error.message);
  if (r.status !== 0) throw new Error("signtool sign failed (exit " + r.status + "). Check the certificate, the password and the timestamp server.");
  console.log("Signed: " + exePath);

  const v = spawnSync(signtool, ["verify", "/pa", exePath], { stdio: "inherit" });
  if (v.status !== 0) {
    console.warn("Warning: signtool verify /pa did not pass. On this PC the certificate may not be trusted yet");
    console.warn("  (a self-signed test certificate always shows this). Check it on another PC before you share the file.");
  }
}

// ------------------------------------------------------------------ installer

/** Find makensis (NSIS). Returns the command and the extra env, or null. */
function findMakensis() {
  if (process.env.MAKENSIS) return { cmd: process.env.MAKENSIS, env: {} };
  const probe = process.platform === "win32" ? ["where", ["makensis"]] : ["which", ["makensis"]];
  const r = spawnSync(probe[0], probe[1], { encoding: "utf8" });
  if (r.status === 0) {
    const found = (r.stdout || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0];
    if (found) return { cmd: found, env: {} };
  }
  return null;
}

/** Build dist\\DuplicateFileFinderSetup.exe with NSIS, if makensis is installed. */
function buildSetupExe() {
  const setupExe = path.join(DIST_DIR, "DuplicateFileFinderSetup.exe");
  const nsis = findMakensis();
  if (!nsis) {
    console.log("Setup .exe: skipped. makensis (NSIS) was not found on PATH or in MAKENSIS.");
    console.log("  dist\\setup.bat is still made. Install NSIS (https://nsis.sourceforge.io) and run the build again.");
    return null;
  }
  console.log("Building installer with", nsis.cmd);
  const r = spawnSync(nsis.cmd, ["installer.nsi"], {
    cwd: APP_DIR,
    stdio: "inherit",
    env: { ...process.env, ...nsis.env },
  });
  if (r.status !== 0) throw new Error("makensis failed (exit " + r.status + ")");
  return setupExe;
}

async function ensureNodeExe() {
  if (fs.existsSync(NODE_EXE_CACHE) && fs.statSync(NODE_EXE_CACHE).size > 50_000_000) return;
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  console.log(`Downloading node.exe v${NODE_VERSION} for Windows (about 90 MB)...`);
  const res = await fetch(NODE_URL);
  if (!res.ok) throw new Error("Download failed: HTTP " + res.status);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(NODE_EXE_CACHE, buf);
}

async function main() {
  await ensureBuildTools();
  const require_ = createRequire(path.join(BUILD_DIR, "package.json"));
  const esbuild = require_("esbuild");
  const postject = require_("postject");

  // 1. Page files, built into the program as text.
  const assets = {};
  const BINARY_ASSETS = new Set([".png", ".ico", ".jpg", ".jpeg", ".gif", ".webp", ".woff", ".woff2"]);
  for (const name of fs.readdirSync(PUBLIC_DIR)) {
    const full = path.join(PUBLIC_DIR, name);
    if (!fs.statSync(full).isFile()) continue;
    // Text files go in as plain text; images go in as base64, so the bytes stay exact.
    assets["/" + name] = BINARY_ASSETS.has(path.extname(name).toLowerCase())
      ? "BASE64:" + fs.readFileSync(full).toString("base64")
      : fs.readFileSync(full, "utf8");
  }
  console.log("Page files:", Object.keys(assets).join(", "));

  // 2. One CommonJS file with the server, the libraries and the page files.
  // The detail worker is built the same way, then kept as text and started
  // from text inside the .exe, because the .exe has no loose files.
  fs.mkdirSync(BUILD_DIR, { recursive: true });
  const workerBuild = await esbuild.build({
    entryPoints: [path.join(APP_DIR, "lib", "detail-worker.mjs")],
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node24",
    write: false,
    logLevel: "warning",
  });
  const detailWorkerSource = workerBuild.outputFiles[0].text;
  const bundleFile = path.join(BUILD_DIR, "app.cjs");
  await esbuild.build({
    entryPoints: [path.join(APP_DIR, "server.mjs")],
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node24",
    outfile: bundleFile,
    define: { EMBEDDED_ASSETS: JSON.stringify(assets), EMBEDDED_DETAIL_WORKER: JSON.stringify(detailWorkerSource) },
    logLevel: "warning",
  });
  console.log("Bundle:", bundleFile, (fs.statSync(bundleFile).size / 1024).toFixed(0) + " KB");

  // 3. SEA blob.
  const seaConfig = path.join(BUILD_DIR, "sea-config.json");
  const blobFile = path.join(BUILD_DIR, "sea-prep.blob");
  fs.writeFileSync(seaConfig, JSON.stringify({
    main: bundleFile,
    output: blobFile,
    disableExperimentalSEAWarning: true,
    useSnapshot: false,
    useCodeCache: false,
  }, null, 2));
  run(process.execPath, ["--experimental-sea-config", seaConfig], { cwd: APP_DIR });
  console.log("Blob:", blobFile, (fs.statSync(blobFile).size / 1024).toFixed(0) + " KB");

  // 4. Put the blob into node.exe for Windows.
  await ensureNodeExe();
  fs.mkdirSync(DIST_DIR, { recursive: true });
  fs.copyFileSync(NODE_EXE_CACHE, OUT_EXE);
  await postject.inject(OUT_EXE, "NODE_SEA_BLOB", fs.readFileSync(blobFile), {
    sentinelFuse: SEA_FUSE,
    overwrite: true,
  });
  // 5. Sign last: the blob injection above breaks any earlier signature.
  signExe(OUT_EXE);
  // Put setup.bat and desktop-shortcut.bat next to the .exe, so the dist folder is ready to share.
  fs.copyFileSync(path.join(APP_DIR, "setup.bat"), path.join(DIST_DIR, "setup.bat"));
  fs.copyFileSync(path.join(APP_DIR, "desktop-shortcut.bat"), path.join(DIST_DIR, "desktop-shortcut.bat"));
  console.log("Built:", OUT_EXE, (fs.statSync(OUT_EXE).size / 1048576).toFixed(1) + " MB");
  console.log("Setup:", path.join(DIST_DIR, "setup.bat"));
  // 6. Setup .exe (NSIS). Sign it too when signing is configured.
  const setupExe = buildSetupExe();
  if (setupExe) {
    signExe(setupExe, true);
    console.log("Setup .exe:", setupExe, (fs.statSync(setupExe).size / 1048576).toFixed(1) + " MB");
    // Keep the SHA-256 in version.json in step with the new setup .exe, so the
    // app's Download and install update accepts the file.
    const versionFile = path.join(APP_DIR, "version.json");
    if (fs.existsSync(versionFile)) {
      try {
        const doc = JSON.parse(fs.readFileSync(versionFile, "utf8"));
        doc.sha256 = crypto.createHash("sha256").update(fs.readFileSync(setupExe)).digest("hex");
        fs.writeFileSync(versionFile, JSON.stringify(doc, null, 2) + "\n");
        console.log("version.json: sha256 updated to", doc.sha256);
      } catch (err) {
        console.warn("version.json was not updated:", err.message);
      }
    }
  }
}

main().catch((err) => {
  console.error("Build failed:", err.message);
  process.exit(1);
});
