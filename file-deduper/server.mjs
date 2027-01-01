#!/usr/bin/env node
// Local web server for the Duplicate File Finder app.
// No dependencies. Binds to 127.0.0.1 only.

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { Worker } from "node:worker_threads";
import { analyzeFile, categoryOf, typeLabel, qualityText, formatDuration, formatSize, resolutionInfo, TYPE_LABELS } from "./lib/metadata.mjs";
import { walkFiles, walkFilesAsync, hashFile, QUICK_WHOLE_MAX_BYTES, quarantineFiles, deleteFiles, recycleFiles, recycleBinAvailable, checkRecycleBin, repairShortcuts, restoreRecycledFiles, mergeFolders, findEmptyDirs, removeEmptyDirs, planUndo, applyUndo, planUndoAt, applyUndoAt, listActionHistory, writeUndoList, readUndoListFile, applyUndoList, listQuarantine, restoreQuarantine, deleteQuarantine, autoCleanQuarantine, findOnlineOnlyFiles, fsPath, fsErrText } from "./lib/actions.mjs";
import { writeReport } from "./lib/report.mjs";
import { notifyScheduledRun } from "./lib/notify.mjs";
import { checkFileHealth, corruptEntry } from "./lib/integrity.mjs";
import { loadHashCache, saveHashCache, hashCacheMatches } from "./lib/store.mjs";
import { loadPhotoCache, savePhotoCache, photoCacheMatches, validPhotoHash, groupSimilarPhotoHashes, SIMILAR_MAX_DISTANCE } from "./lib/similar.mjs";

// In the Windows .exe build, the page files are built into the program
// (EMBEDDED_ASSETS is set by build-windows.mjs). In normal Node runs this is
// "undefined", and the files are read from the public folder.
const EMBEDDED = typeof EMBEDDED_ASSETS !== "undefined" ? EMBEDDED_ASSETS : null;
const APP_DIR = EMBEDDED ? path.dirname(process.execPath) : path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(APP_DIR, "public");
const LOG_FILE = path.join(APP_DIR, "logs", "action-log.csv");
// Data kept between runs: the hash cache and the result of the last scan.
const CACHE_DIR = path.join(APP_DIR, ".cache");
const HASH_CACHE_FILE = path.join(CACHE_DIR, "hash-cache.json");
// Fingerprints of images for the Similar photos check, by file path.
const PHOTO_CACHE_FILE = path.join(CACHE_DIR, "photo-cache.json");
const SIMILAR_MAX_FILES = 20000;
const LAST_SCAN_FILE = path.join(CACHE_DIR, "last-scan.json");
const LAST_SCAN_VERSION = 1;
// Summaries of scheduled scans: the last runs in a JSON file, and each run as
// an .html file in logs/summaries.
const SCHEDULED_RUNS_FILE = path.join(CACHE_DIR, "scheduled-runs.json");
const SCHEDULED_RUNS_MAX = 30;
const SCHEDULES_FILE = path.join(CACHE_DIR, "schedules.json");
// Files the app sent to the Windows Recycle Bin, so the page can list and restore them.
const RECYCLE_RECORDS_FILE = path.join(CACHE_DIR, "recycle-bin.json");
const RECYCLE_RECORDS_MAX = 500;
// Saved app settings. backgroundSchedules keeps the server and its schedule
// timer alive after the app window closes.
const SETTINGS_FILE = path.join(CACHE_DIR, "settings.json");
const BACKGROUND = process.argv.includes("--background");
const SUMMARY_DIR = path.join(path.dirname(LOG_FILE), "summaries");
const APP_VERSION = "1.6.14";
// Where the app reads the newest version number. Change it with DEDUPER_UPDATE_URL.
const UPDATE_URL = process.env.DEDUPER_UPDATE_URL || "https://raw.githubusercontent.com/dclindo-pixel/Testsites/main/file-deduper/version.json";
const BASE_PORT = Number(process.env.DEDUPER_PORT || 8765);
const HOST = process.env.DEDUPER_HOST || "127.0.0.1";
// The .exe opens the browser by default (pass --no-open to stop that).
const OPEN_BROWSER = !BACKGROUND && (process.argv.includes("--open") || (!!EMBEDDED && !process.argv.includes("--no-open")));

// Folders from the command line (the Windows "Send to" shortcut passes folders)
// and folders handed over by a second copy of the app. The page takes them once.
const QUEUED_FOLDERS = [];
for (const arg of process.argv.slice(2)) {
  if (arg.startsWith("--")) continue;
  try {
    const abs = path.resolve(arg);
    if (fs.statSync(abs).isDirectory() && !QUEUED_FOLDERS.includes(abs)) QUEUED_FOLDERS.push(abs);
  } catch { /* not a folder: ignore */ }
}

// Find a Chromium-based browser (Edge, Chrome, Brave). These can show the app
// in its own window: no address bar, no tabs, like its own program.
function findAppBrowser() {
  const candidates = [];
  if (process.platform === "win32") {
    const pf = process.env.ProgramFiles || "C:\\Program Files";
    const pf86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
    const local = process.env.LOCALAPPDATA || "";
    candidates.push(
      path.join(pf86, "Microsoft", "Edge", "Application", "msedge.exe"),
      path.join(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
      local && path.join(local, "Microsoft", "Edge", "Application", "msedge.exe"),
      path.join(pf, "Google", "Chrome", "Application", "chrome.exe"),
      path.join(pf86, "Google", "Chrome", "Application", "chrome.exe"),
      local && path.join(local, "Google", "Chrome", "Application", "chrome.exe"),
      local && path.join(local, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
    );
  } else if (process.platform === "darwin") {
    candidates.push(
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
    );
  } else {
    const dirs = String(process.env.PATH || "").split(path.delimiter);
    for (const name of ["google-chrome", "chromium", "chromium-browser", "microsoft-edge", "brave-browser"]) {
      for (const d of dirs) candidates.push(path.join(d, name));
    }
  }
  for (const c of candidates.filter(Boolean)) {
    try { if (fs.existsSync(c)) return c; } catch { /* try the next one */ }
  }
  return null;
}

// Open the app page. With asWindow=true it opens in its own window (an app
// window without tabs or address bar) when Edge, Chrome or Brave is found.
// Otherwise it opens in the default browser.
function openWebPage(url, asWindow = false) {
  try {
    if (asWindow) {
      const exe = findAppBrowser();
      if (exe) {
        // --no-first-run and --no-default-browser-check keep the window from
        // showing browser welcome pages, so it starts the same with no internet.
        spawn(exe, [`--app=${url}`, "--window-size=1400,950", "--no-first-run", "--no-default-browser-check"], { stdio: "ignore", detached: true }).unref();
        return;
      }
    }
    if (process.platform === "win32") spawn("cmd", ["/c", "start", "", url], { stdio: "ignore", detached: true }).unref();
    else if (process.platform === "darwin") spawn("open", [url], { stdio: "ignore", detached: true }).unref();
    else spawn("xdg-open", [url], { stdio: "ignore", detached: true }).unref();
  } catch { /* ignore */ }
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json; charset=utf-8",
};

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > 20 * 1024 * 1024) { reject(new Error("Request too large")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}); }
      catch { reject(new Error("Bad JSON")); }
    });
    req.on("error", reject);
  });
}

function serveStatic(req, res, pathname) {
  let rel = pathname === "/" ? "/index.html" : pathname;
  let relPath;
  try { relPath = decodeURIComponent(rel); } catch { res.writeHead(400); res.end("Bad path"); return; }
  if (EMBEDDED) {
    const type = MIME[path.extname(relPath).toLowerCase()] || "application/octet-stream";
    if (!Object.prototype.hasOwnProperty.call(EMBEDDED, relPath)) { res.writeHead(404, { "Content-Type": "text/plain" }); res.end("Not found"); return; }
    // Images are built into the program as base64 text; text files are plain strings.
    const raw = EMBEDDED[relPath];
    const data = typeof raw === "string" && raw.startsWith("BASE64:") ? Buffer.from(raw.slice(7), "base64") : raw;
    res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store" });
    res.end(data);
    return;
  }
  let file;
  try { file = path.normalize(path.join(PUBLIC_DIR, relPath)); } catch { res.writeHead(400); res.end("Bad path"); return; }
  if (!file.startsWith(PUBLIC_DIR)) { res.writeHead(403); res.end("Forbidden"); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { "Content-Type": "text/plain" }); res.end("Not found"); return; }
    res.writeHead(200, { "Content-Type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream", "Cache-Control": "no-store" });
    res.end(data);
  });
}

// ------------------------------------------------------------------ folder browser

function listPlaces() {
  const places = [];
  const home = os.homedir();
  if (process.platform === "win32") {
    for (let i = 0; i < 26; i++) {
      const d = String.fromCharCode(65 + i) + ":\\";
      try { if (fs.existsSync(d)) places.push({ name: "Drive " + d.slice(0, 2), path: d }); } catch { /* ignore */ }
    }
  }
  for (const [name, sub] of [["Home", ""], ["Desktop", "Desktop"], ["Documents", "Documents"], ["Downloads", "Downloads"], ["Pictures", "Pictures"], ["Videos", "Videos"], ["Music", "Music"]]) {
    const full = sub ? path.join(home, sub) : home;
    try { if (fs.statSync(full).isDirectory() && !places.some((p) => p.path === full)) places.push({ name, path: full }); } catch { /* ignore */ }
  }
  return places;
}

function browse(rawPath, opts = {}) {
  const places = listPlaces();
  let dir = rawPath && String(rawPath).trim() ? path.resolve(String(rawPath).trim().replace(/^"|"$/g, "")) : (process.platform === "win32" ? places[0]?.path || os.homedir() : os.homedir());
  if (rawPath && !fs.existsSync(dir)) {
    return { error: "Folder not found: " + dir, path: path.dirname(dir), parent: path.dirname(dir) !== path.dirname(path.dirname(dir)) ? path.dirname(path.dirname(dir)) : null, dirs: [], files: [], places };
  }
  let dirs = [];
  let files = [];
  const wantFiles = opts.files === true;
  const ext = String(opts.ext || ".json").toLowerCase();
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    dirs = entries
      .filter((d) => d.isDirectory())
      .map((d) => ({ name: d.name, path: path.join(dir, d.name) }))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
    if (wantFiles) {
      const list = [];
      for (const d of entries) {
        if (!d.isFile() || !d.name.toLowerCase().endsWith(ext)) continue;
        try { list.push({ name: d.name, path: path.join(dir, d.name), size: fs.statSync(path.join(dir, d.name)).size, mtimeMs: Math.round(fs.statSync(path.join(dir, d.name)).mtimeMs) }); } catch { /* skip */ }
      }
      files = list.sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
    }
  } catch (err) {
    return { error: "Cannot read folder: " + err.message, path: dir, parent: path.dirname(dir), dirs: [], files: [], places };
  }
  const parent = path.dirname(dir) !== dir ? path.dirname(dir) : null;
  return { path: dir, parent, dirs, files, places };
}

// ------------------------------------------------------------------ last scan result

// Result of the last finished scan. Kept in memory and in last-scan.json, so it
// is still there after a page reload or an app restart.
let lastScanState = null;
let lastScanLoaded = false;
// Paths the user removed while a scan is running. The running scan must not put
// them back into its groups or its saved result.
const removedDuringScan = new Set();

function ensureLastScanLoaded() {
  if (lastScanLoaded) return lastScanState;
  lastScanLoaded = true;
  try {
    const data = JSON.parse(fs.readFileSync(LAST_SCAN_FILE, "utf8"));
    if (data && data.version === LAST_SCAN_VERSION && Array.isArray(data.files)) lastScanState = data;
  } catch { /* no saved scan yet */ }
  return lastScanState;
}

// Saves run one after another and in the background, so a large saved scan does
// not hold up the app while it is written, and two saves never share the temp file.
let lastScanWrite = Promise.resolve();

function writeLastScan() {
  const data = JSON.stringify(lastScanState);
  lastScanWrite = lastScanWrite.then(async () => {
    try {
      await fs.promises.mkdir(CACHE_DIR, { recursive: true });
      const tmp = LAST_SCAN_FILE + ".tmp";
      await fs.promises.writeFile(tmp, data, "utf8");
      await fs.promises.rename(tmp, LAST_SCAN_FILE);
    } catch { /* saving the result is best effort */ }
  });
  return lastScanWrite;
}

// Count files, groups and bytes again after files leave or come back.
function refreshLastScanSummary(st) {
  let extraCopies = 0, wastedBytes = 0;
  for (const g of st.groups || []) {
    const size = g.size || 0;
    extraCopies += g.paths.length - 1;
    wastedBytes += size * (g.paths.length - 1);
  }
  if (st.summary) {
    st.summary.files = (st.files || []).length;
    st.summary.groups = (st.groups || []).length;
    st.summary.nearGroups = (st.nearGroups || []).length;
    st.summary.extraCopies = extraCopies;
    st.summary.wastedBytes = wastedBytes;
    if (Array.isArray(st.corruptFiles)) st.summary.corruptFiles = st.corruptFiles.length;
  }
}

// Files leave the saved scan (remove, merge, sort), but Undo can bring them back.
// Keep the file details and its groups in st.removed for a later restore.
const LAST_SCAN_REMOVED_MAX = 500;

function stashRemovedScanPaths(st, gone) {
  if (!Array.isArray(st.removed)) st.removed = [];
  const byPath = new Map(st.removed.map((e) => [e.path, e]));
  const fileByPath = new Map((st.files || []).map((f) => [f.path, f]));
  for (const p of gone) {
    const file = fileByPath.get(p);
    if (!file) continue;
    const groups = (st.groups || []).filter((g) => (g.paths || []).includes(p));
    const nearGroups = (st.nearGroups || []).filter((g) => (g.paths || []).includes(p));
    const entry = { path: p, file, groups, nearGroups };
    const old = byPath.get(p);
    if (old) Object.assign(old, entry);
    else { byPath.set(p, entry); st.removed.push(entry); }
  }
  while (st.removed.length > LAST_SCAN_REMOVED_MAX) st.removed.shift();
}

// Keep the saved last scan in step with the files: take out paths that are gone.
function pruneLastScan(paths) {
  const gone = new Set(Array.isArray(paths) ? paths : []);
  if (!gone.size) return Promise.resolve();
  for (const p of gone) removedDuringScan.add(p);
  const st = ensureLastScanLoaded();
  if (!st) return Promise.resolve();
  stashRemovedScanPaths(st, gone);
  st.files = (st.files || []).filter((f) => !gone.has(f.id));
  st.groups = (st.groups || []).map((g) => ({ ...g, paths: (g.paths || []).filter((p) => !gone.has(p)) })).filter((g) => g.paths.length > 1);
  st.nearGroups = (st.nearGroups || []).map((g) => ({ ...g, paths: (g.paths || []).filter((p) => !gone.has(p)) })).filter((g) => g.paths.length > 1);
  if (Array.isArray(st.corruptFiles)) st.corruptFiles = st.corruptFiles.filter((f) => !gone.has(f && (f.id || f.path)));
  refreshLastScanSummary(st);
  return writeLastScan();
}

// Files leave the scheduled scan summaries too: take them out of the saved corrupt lists.
function pruneScheduledRuns(paths) {
  const gone = new Set(Array.isArray(paths) ? paths : []);
  if (!gone.size) return;
  const list = loadScheduledRuns();
  if (!list.length) return;
  let changed = false;
  for (const run of list) {
    if (!Array.isArray(run.corruptFiles) || !run.corruptFiles.length) continue;
    const left = run.corruptFiles.filter((f) => !gone.has(f && (f.path || f.id)));
    if (left.length !== run.corruptFiles.length) { run.corruptFiles = left; changed = true; }
  }
  if (changed) saveScheduledRuns();
}

// ------------------------------------------------------------------ recycle bin records

// Files the app sent to the Recycle Bin. Saved so the page can list and restore them later.
let recycleRecordsLoaded = false;
let recycleRecordsCache = [];

function loadRecycleRecords() {
  if (recycleRecordsLoaded) return recycleRecordsCache;
  recycleRecordsLoaded = true;
  try {
    const data = JSON.parse(fs.readFileSync(RECYCLE_RECORDS_FILE, "utf8"));
    if (Array.isArray(data)) recycleRecordsCache = data.filter((r) => r && typeof r === "object" && r.path);
  } catch { /* no recorded recycle action yet */ }
  return recycleRecordsCache;
}

function saveRecycleRecords() {
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    const tmp = RECYCLE_RECORDS_FILE + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(recycleRecordsCache), "utf8");
    fs.renameSync(tmp, RECYCLE_RECORDS_FILE);
  } catch { /* saving the list is best effort */ }
}

function addRecycleRecords(entries) {
  const list = loadRecycleRecords();
  for (const e of entries) {
    const p = String(e.path || "");
    if (!p) continue;
    const idx = list.findIndex((r) => r.path === p);
    if (idx >= 0) list.splice(idx, 1);
    list.unshift({ path: p, name: path.basename(p), size: Math.max(0, Number(e.size) || 0), at: Date.now() });
  }
  recycleRecordsCache = list.slice(0, RECYCLE_RECORDS_MAX);
  saveRecycleRecords();
}

// Put files that came back (Undo) into the saved last scan again.
function restoreLastScan(paths) {
  const back = new Set(Array.isArray(paths) ? paths : []);
  if (!back.size) return Promise.resolve();
  const st = ensureLastScanLoaded();
  if (!st) return Promise.resolve();
  const stash = Array.isArray(st.removed) ? st.removed : [];
  const stashedByPath = new Map(stash.map((e) => [e.path, e]));
  const present = new Set((st.files || []).map((f) => f.path));
  const restored = new Set();
  st.groups = st.groups || [];
  st.nearGroups = st.nearGroups || [];
  const mergeGroups = (list, stashed) => {
    for (const g of stashed || []) {
      const groupPaths = (g.paths || []).filter((q) => present.has(q));
      if (groupPaths.length < 2) continue;
      const old = list.find((x) => x.id === g.id);
      if (old) old.paths = groupPaths;
      else list.push({ ...g, paths: groupPaths });
    }
  };
  for (const p of back) {
    const entry = stashedByPath.get(p);
    if (!entry || !entry.file) continue;
    let isFile = false;
    try { isFile = fs.statSync(p).isFile(); } catch { isFile = false; }
    if (!isFile) continue;
    if (!present.has(p)) { st.files.push(entry.file); present.add(p); }
    mergeGroups(st.groups, entry.groups);
    mergeGroups(st.nearGroups, entry.nearGroups);
    restored.add(p);
  }
  if (!restored.size) return Promise.resolve();
  st.removed = stash.filter((e) => !restored.has(e.path));
  refreshLastScanSummary(st);
  return writeLastScan();
}

// ------------------------------------------------------------------ scan

function buildMeta(f, info = analyzeFile(f.path, f.ext, f.size)) {
  const res = resolutionInfo(info.width, info.height);
  const meta = {
    id: f.path,
    path: f.path,
    name: f.name,
    folder: path.dirname(f.path),
    ext: f.ext.toLowerCase(),
    category: f.category,
    type: typeLabel(f.ext),
    size: f.size,
    sizeText: formatSize(f.size),
    created: Math.round(f.birthtimeMs || f.mtimeMs),
    modified: Math.round(f.mtimeMs),
    durationSec: info.durationSec || 0,
    duration: formatDuration(info.durationSec || 0),
    quality: qualityText(f.ext, info),
    resolution: res.label,
    resolutionBucket: res.bucket,
    format: info.format || "",
    info,
    // Hard link: another path points to the same file data on disk.
    ...(f.hardLinks > 1 ? { hardLink: true } : {}),
  };
  return meta;
}

// Find video and audio files that look like the same content in another quality:
// same type (video or audio), almost the same length, and a different size,
// resolution or quality. Exact copies (same bytes) are not listed here.
function buildNearGroups(metas, exactHashByPath) {
  const out = [];
  for (const cat of ["video", "audio"]) {
    const list = metas.filter((m) => m.category === cat && m.durationSec >= 2);
    list.sort((a, b) => a.durationSec - b.durationSec || a.path.localeCompare(b.path));
    let i = 0;
    while (i < list.length) {
      const anchor = list[i].durationSec;
      // Allow a small length difference: 1 s, or 0.2% of the length, up to 5 s.
      const tol = Math.min(5, Math.max(1, anchor * 0.002));
      const members = [list[i]];
      let j = i + 1;
      while (j < list.length && list[j].durationSec - anchor <= tol) { members.push(list[j]); j++; }
      i = j;
      if (members.length < 2) continue;
      // Skip groups where every member is the same content (those are exact duplicates).
      const contentKeys = new Set(members.map((m) => exactHashByPath.get(m.path) || ("unique:" + m.path)));
      if (contentKeys.size < 2) continue;
      // Need a real quality/size difference between at least two members.
      let hasVariation = false;
      for (let a = 0; a < members.length && !hasVariation; a++) {
        for (let b = 0; b < a; b++) {
          const m = members[a];
          const n = members[b];
          if (m.size !== n.size || m.resolution !== n.resolution || m.quality !== n.quality) { hasVariation = true; break; }
        }
      }
      if (!hasVariation) continue;
      const paths = members.map((m) => m.path).sort();
      const id = "near-" + crypto.createHash("sha1").update(cat + "|" + paths.join("|")).digest("hex").slice(0, 16);
      out.push({
        id,
        category: cat,
        durationSec: Math.round(anchor * 10) / 10,
        duration: members[0].duration,
        size: Math.max(...members.map((m) => m.size)),
        paths,
      });
    }
  }
  // Similar images: same base name (small/large/copy suffixes ignored) and
  // almost the same shape (width / height). Suggestions only; never removed.
  const stemOf = (name) => {
    let x = String(name || "").replace(/\.[a-z0-9]+$/i, "").toLowerCase();
    for (let i = 0; i < 4; i++) x = x.replace(/(?:[\s._-]*(?:copy|small|large|thumb|thumbnail|scaled|resized|edit|edited|\(\d+\)|\d+x\d+|\d+))$/, "");
    return x.replace(/[^a-z0-9]+/g, "");
  };
  const imgBuckets = new Map();
  for (const raw of metas) {
    const m = raw && raw.info && !raw.width ? { ...raw, ...raw.info } : raw;
    if (!m || m.category !== "image" || !(m.width > 0) || !(m.height > 0)) continue;
    const k = stemOf(m.name);
    if (!k) continue;
    if (!imgBuckets.has(k)) imgBuckets.set(k, []);
    imgBuckets.get(k).push(m);
  }
  let imgIdx = 0;
  for (const [k, list] of imgBuckets) {
    if (list.length < 2) continue;
    const used = new Set();
    for (let i = 0; i < list.length; i++) {
      if (used.has(list[i].path)) continue;
      const a = list[i];
      const ratio = a.width / a.height;
      const members = [a];
      for (let j = i + 1; j < list.length; j++) {
        const b = list[j];
        if (b.width === a.width && b.height === a.height) continue;
        if (Math.abs(b.width / b.height - ratio) / ratio <= 0.04) members.push(b);
      }
      if (members.length < 2) continue;
      for (const m of members) used.add(m.path);
      // Skip groups where every copy is an exact duplicate.
      const hashes = new Set(members.map((m) => exactHashByPath.get(m.path) || m.path));
      if (hashes.size < 2) continue;
      const hi = members.reduce((x, m) => ((m.width * m.height) > (x.width * x.height) ? m : x), members[0]);
      imgIdx++;
      out.push({
        id: "img-" + imgIdx + "-" + k.slice(0, 12),
        kind: "image",
        category: "image",
        durationSec: 1,
        duration: `${hi.width}\u00d7${hi.height}`,
        size: Math.max(...members.map((m) => m.size)),
        paths: members.map((m) => m.path).sort(),
        hint: "Similar name and shape. Check them by eye.",
      });
    }
  }
  // Groups with the most versions and the longest length first.
  out.sort((a, b) => (b.paths.length - 1) * b.durationSec - (a.paths.length - 1) * a.durationSec);
  return out;
}

// One path per file on disk. Hard links share a fileId, so extra paths with the
// same fileId are skipped: removing one of them frees no space.
function dedupeByFileId(list) {
  const sorted = [...list].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const seen = new Set();
  const kept = [];
  let skipped = 0;
  for (const f of sorted) {
    const id = f.fileId || ("path:" + f.path);
    if (seen.has(id)) { skipped++; continue; }
    seen.add(id);
    kept.push(f);
  }
  return { kept, skipped };
}

async function handleCorruptScan(req, res, body) {
  const t0 = Date.now();
  const folders = (Array.isArray(body.folders) ? body.folders : []).map((s) => String(s).trim()).filter(Boolean);
  const includeSubfolders = body.includeSubfolders !== false;
  const types = body.types || {};
  const allowed = {};
  for (const cat of Object.keys(TYPE_LABELS)) allowed[cat] = types[cat] !== false;
  const valid = [];
  for (const folder of folders) {
    const abs = path.resolve(folder);
    try { if (fs.statSync(fsPath(abs)).isDirectory()) valid.push(abs); } catch { /* skip missing folder */ }
  }
  if (!valid.length) return sendJson(res, 400, { ok: false, error: "Add at least one folder that exists." });
  const exclude = { dirs: Array.isArray(body.excludeDirs) ? body.excludeDirs : [], files: Array.isArray(body.excludeFiles) ? body.excludeFiles : [] };
  let online = [];
  try { online = await findOnlineOnlyFiles(valid, includeSubfolders); } catch { online = []; }
  const walked = await walkFilesAsync(valid, { includeSubfolders, allowed, exclude, onlineOnly: new Set(online) });
  const checkFiles = filterScanFiles(walked.files, body);
  const corrupt = [];
  for (let i = 0; i < checkFiles.length; i++) {
    const f = checkFiles[i];
    const meta = buildMeta(f);
    const problem = checkFileHealth(f.path, f.ext, f.size, meta.info || {});
    if (problem) corrupt.push(corruptEntry(meta, problem));
    // Let other requests in between files, so the window stays quick.
    await new Promise((r) => setImmediate(r));
  }
  const finished = Date.now();
  return sendJson(res, 200, {
    ok: true, files: checkFiles.length, scanned: checkFiles.length,
    corruptCount: corrupt.length, corrupt, folders: valid,
    startedAt: new Date(t0).toISOString(), finishedAt: new Date(finished).toISOString(), elapsedMs: finished - t0,
  });
}

// Scan size limit (Settings: File size in step 1). Files outside the chosen
// size are skipped and do not appear in the results.
const SCAN_SIZE_FILTERS = {
  gt1g: (n) => n > 1024 * 1024 * 1024,
  lt1g: (n) => n < 1024 * 1024 * 1024,
  gt500m: (n) => n > 500 * 1024 * 1024,
  lt500m: (n) => n < 500 * 1024 * 1024,
  gt100m: (n) => n > 100 * 1024 * 1024,
  lt100m: (n) => n < 100 * 1024 * 1024,
  gt50m: (n) => n > 50 * 1024 * 1024,
  lt50m: (n) => n < 50 * 1024 * 1024,
  gt10m: (n) => n > 10 * 1024 * 1024,
  lt10m: (n) => n < 10 * 1024 * 1024,
  gt1m: (n) => n > 1024 * 1024,
  lt1m: (n) => n < 1024 * 1024,
};
function scanSizeOk(body) {
  return SCAN_SIZE_FILTERS[String((body && body.sizeFilter) || "")] || null;
}

// Scan extension limit: "jpg, .mp4" or an array. Empty = all extensions.
function scanExtSet(body) {
  const raw = Array.isArray(body && body.extensions) ? body.extensions.join(",") : String((body && body.extensions) || "");
  const list = raw.split(/[\s,;]+/).map((s) => s.trim().toLowerCase()).filter(Boolean).map((s) => (s.startsWith(".") ? s : "." + s));
  return list.length ? new Set(list) : null;
}

// Keep only files that pass the scan size and extension limits.
function filterScanFiles(files, body) {
  const sizeOk = scanSizeOk(body);
  const extSet = scanExtSet(body);
  if (!sizeOk && !extSet) return files;
  return files.filter((f) => (!sizeOk || sizeOk(Number(f.size) || 0)) && (!extSet || extSet.has(String(f.ext || "").toLowerCase())));
}

// Read the details and health of one file in the main thread.
// Used when a worker thread cannot be started.
function readDetailsInMain(f) {
  let info = {};
  let problem = null;
  try { info = analyzeFile(f.path, f.ext, f.size) || {}; } catch { info = {}; }
  try { problem = checkFileHealth(f.path, f.ext, f.size, info) || null; } catch { problem = null; }
  return { info, problem };
}

// Read details of many files at the same time in a pool of worker threads,
// like the compare step. pending holds { i, f } items (index and file).
// Returns an array where result[i] is { info, problem }.
// If a worker cannot start or stops, remaining files are read in the main
// thread, so the scan still works.
async function readDetailsInPool(pending, workers, hooks) {
  const results = new Array(hooks.total);
  if (!pending.length) return results;
  let next = 0;
  let done = 0;
  const finishOne = (item, r) => {
    results[item.i] = r;
    done++;
    hooks.onDone(item, done);
  };
  const readInMain = (item) => finishOne(item, readDetailsInMain(item.f));
  const makeWorker = () => {
    try {
      if (typeof EMBEDDED_DETAIL_WORKER !== "undefined" && EMBEDDED_DETAIL_WORKER) {
        return new Worker(EMBEDDED_DETAIL_WORKER, { eval: true });
      }
      return new Worker(new URL("./lib/detail-worker.mjs", import.meta.url));
    } catch {
      return null;
    }
  };
  const runWorker = async () => {
    const w = makeWorker();
    if (!w) return;
    await new Promise((resolve) => {
      let ended = false;
      let current = null;
      const end = () => {
        if (ended) return;
        ended = true;
        try { w.removeAllListeners(); w.terminate(); } catch { /* ignore */ }
        // A file that was in this worker is read here instead.
        if (current && !hooks.cancelled()) readInMain(current);
        current = null;
        resolve();
      };
      const give = () => {
        if (ended) return;
        if (hooks.cancelled() || next >= pending.length) { end(); return; }
        current = pending[next++];
        w.postMessage({ type: "task", id: current.i, path: current.f.path, ext: current.f.ext, size: current.f.size });
      };
      w.on("message", (msg) => {
        if (ended) return;
        const item = current;
        current = null;
        if (item && msg && msg.id === item.i && !hooks.cancelled()) finishOne(item, { info: msg.info || {}, problem: msg.problem || null });
        give();
      });
      w.on("error", end);
      w.on("exit", end);
      give();
    });
  };
  await Promise.all(Array.from({ length: Math.min(workers, pending.length) }, runWorker));
  // Files left over when workers could not start or stopped early.
  if (!hooks.cancelled()) {
    while (next < pending.length) readInMain(pending[next++]);
  }
  return results;
}

// Similar photos: the page sends the image list. The server looks up saved
// fingerprints for files that did not change and returns the ones it needs
// (need). The page makes those fingerprints in the browser and sends them back
// with the same file list (hashes; failed lists images that could not be read).
// The server saves the new fingerprints and returns the groups.
async function handleSimilarCheck(req, res, body) {
  const filesIn = Array.isArray(body && body.files) ? body.files : [];
  if (!filesIn.length) return sendJson(res, 400, { error: "No image files to check." });
  if (filesIn.length > SIMILAR_MAX_FILES) return sendJson(res, 400, { error: `Too many images in one check (over ${SIMILAR_MAX_FILES}).` });
  const givenHashes = body && body.hashes && typeof body.hashes === "object" ? body.hashes : {};
  const failed = new Set(Array.isArray(body && body.failed) ? body.failed.map(String) : []);
  const cache = loadPhotoCache(PHOTO_CACHE_FILE);
  const now = Date.now();
  const need = [];
  const entries = [];
  const seenPaths = new Set();
  let cached = 0, computed = 0, skipped = 0, saved = false;
  for (const raw of filesIn) {
    const p = raw && typeof raw.path === "string" ? raw.path : "";
    if (!p || seenPaths.has(p)) { skipped++; continue; }
    seenPaths.add(p);
    let st;
    try { st = fs.statSync(fsPath(p)); } catch { skipped++; continue; }
    if (!st.isFile()) { skipped++; continue; }
    const size = st.size;
    const mtime = Math.round(st.mtimeMs);
    const groupId = String((raw && raw.groupId) || "");
    const entry = cache[p];
    if (photoCacheMatches(entry, size, mtime)) {
      // Unchanged since the last check: use the saved fingerprint, no browser work.
      entry.at = now;
      saved = true;
      cached++;
      entries.push({ path: p, hash: String(entry.hash).toLowerCase(), size, groupId });
    } else if (validPhotoHash(givenHashes[p])) {
      const hash = String(givenHashes[p]).toLowerCase();
      cache[p] = { size, mtime, hash, at: now };
      saved = true;
      computed++;
      entries.push({ path: p, hash, size, groupId });
    } else if (failed.has(p)) {
      skipped++;
    } else {
      need.push(p);
    }
  }
  if (saved) { try { await savePhotoCache(PHOTO_CACHE_FILE, cache); } catch { /* best effort */ } }
  if (need.length) return sendJson(res, 200, { ok: true, cached, computed, skipped, need, groups: null });
  const groups = groupSimilarPhotoHashes(entries, SIMILAR_MAX_DISTANCE);
  return sendJson(res, 200, { ok: true, cached, computed, skipped, need: [], groups });
}

async function handleScan(req, res, body) {
  res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no" });
  const send = (obj) => { try { if (!res.writableEnded) res.write(JSON.stringify(obj) + "\n"); } catch { cancelled = true; } };
  let cancelled = false;
  let hashCache = null;
  removedDuringScan.clear();
  res.on("close", () => { cancelled = true; });
  res.on("error", () => { cancelled = true; });
  const started = Date.now();

  try {
    const folders = (Array.isArray(body.folders) ? body.folders : []).map((s) => String(s).trim()).filter(Boolean);
    const includeSubfolders = body.includeSubfolders !== false;
    const types = body.types || {};
    const allowed = {};
    for (const cat of Object.keys(TYPE_LABELS)) allowed[cat] = types[cat] !== false;

    const valid = [];
    for (const folder of folders) {
      const abs = path.resolve(folder);
      let st;
      try { st = fs.statSync(abs); } catch { send({ type: "warning", message: "Folder not found: " + abs }); continue; }
      if (!st.isDirectory()) { send({ type: "warning", message: "Not a folder: " + abs }); continue; }
      valid.push(abs);
    }
    if (!valid.length) { send({ type: "error", message: "Add at least one folder that exists." }); res.end(); return; }

    send({ type: "progress", phase: "listing", text: "Looking for files..." });
    const exclude = {
      dirs: Array.isArray(body.excludeDirs) ? body.excludeDirs : [],
      files: Array.isArray(body.excludeFiles) ? body.excludeFiles : [],
    };
    let online = [];
    try { online = await findOnlineOnlyFiles(valid, includeSubfolders); } catch { online = []; }
    const walked = await walkFilesAsync(valid, { includeSubfolders, allowed, exclude, onlineOnly: new Set(online) });
    const files = filterScanFiles(walked.files, body);
    const unreadable = walked.unreadable || [];
    const emptyFiles = walked.emptyFiles || [];
    send({ type: "progress", phase: "metadata", done: 0, total: files.length, text: `Reading details of ${files.length} files...` });

    // Hashes and file details are cached by path, size and modified time.
    // A rescan reads only new or changed files; unchanged files reuse their
    // saved hash and details, so no file is opened again.
    hashCache = loadHashCache(HASH_CACHE_FILE);
    const cacheEntryFor = (f) => {
      let e = hashCache[f.path];
      if (!hashCacheMatches(e, f.size, f.mtimeMs)) {
        e = { size: f.size, mtime: f.mtimeMs, quick: "", full: "", at: Date.now() };
        hashCache[f.path] = e;
      }
      e.at = Date.now();
      return e;
    };

    // Read several files at the same time (up to 8, and never more than the CPU count).
    // Settings > Reads at once: 0 = automatic (up to 8), 1 to 8 = that many files.
    // The detail step and the compare step both use this number.
    const autoWorkers = Math.max(1, Math.min(8, os.availableParallelism ? os.availableParallelism() : os.cpus().length || 1));
    const wantWorkers = Number(loadSettings().scanWorkers) || 0;
    const HASH_WORKERS = wantWorkers > 0 ? Math.max(1, Math.min(8, wantWorkers)) : autoWorkers;

    let lastProgress = Date.now();
    const metas = [];
    const corruptFiles = [];
    const pending = [];
    const details = new Array(files.length);
    for (let i = 0; i < files.length; i++) {
      if (cancelled) return;
      if (removedDuringScan.has(files[i].path)) continue;
      const entry = cacheEntryFor(files[i]);
      if (entry.info && typeof entry.corrupt === "string") {
        // Unchanged since the last scan: use the saved details.
        details[i] = { info: entry.info, problem: entry.corrupt || null, cached: true };
      } else {
        pending.push({ i, f: files[i] });
      }
    }
    // Read the details of new or changed files in the worker pool.
    const poolDetails = await readDetailsInPool(pending, HASH_WORKERS, {
      total: files.length,
      cancelled: () => cancelled,
      onDone: (item, done) => {
        const now = Date.now();
        if (done === pending.length || now - lastProgress > 120) {
          lastProgress = now;
          send({ type: "progress", phase: "metadata", done, total: files.length, current: item.f.name, text: `Reading details ${done} of ${files.length}: ${item.f.name}` });
        }
      },
    });
    if (cancelled) return;
    // Keep the saved details of unchanged files and add the new ones.
    for (const item of pending) details[item.i] = poolDetails[item.i];

    for (let i = 0; i < files.length; i++) {
      if (cancelled) return;
      const f = files[i];
      if (removedDuringScan.has(f.path)) continue;
      const d = details[i];
      if (!d) continue;
      const meta = buildMeta(f, d.info);
      const problem = d.problem || null;
      if (!d.cached) {
        const entry = cacheEntryFor(f);
        entry.info = meta.info || {};
        entry.corrupt = problem || "";
      }
      if (problem) {
        meta.corrupt = problem;
        const ce = corruptEntry(meta, problem);
        corruptFiles.push(ce);
        send({ type: "corrupt", file: ce });
      }
      metas.push(meta);
      send({ type: "file", file: meta });
      if (i % 5 === 0 || Date.now() - lastProgress > 120) {
        send({ type: "progress", phase: "metadata", done: i + 1, total: files.length, current: f.name, text: `Reading details ${i + 1} of ${files.length}: ${f.name}` });
        lastProgress = Date.now();
      }
      // Let other requests in between files, so the window stays quick.
      await new Promise((r) => setImmediate(r));
    }

    // Only files with the same size can be exact copies.
    const bySize = new Map();
    for (const f of files) {
      if (!bySize.has(f.size)) bySize.set(f.size, []);
      bySize.get(f.size).push(f);
    }
    const candidates = [];
    for (const list of bySize.values()) if (list.length > 1) candidates.push(...list);

    send({ type: "progress", phase: "hashing", done: 0, total: candidates.length, text: `Comparing ${candidates.length} files that share a size...` });

    let cacheHits = 0, cacheMisses = 0;

    // Each file is hashed in its own buffer, so the results do not depend on order.
    const hashInPool = async (list, quick, onResult) => {
      let next = 0;
      const worker = async () => {
        while (!cancelled) {
          const i = next++;
          if (i >= list.length) return;
          const f = list[i];
          try {
            const entry = cacheEntryFor(f);
            const key = quick ? "quick" : "full";
            let h = entry[key];
            if (h) cacheHits++;
            else {
              h = await hashFile(f.path, quick);
              if (cancelled) return;
              entry[key] = h;
              cacheMisses++;
            }
            if (!cancelled && !removedDuringScan.has(f.path)) onResult(f, h);
          } catch {
            // Unreadable file: skip it.
            delete hashCache[f.path];
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(HASH_WORKERS, list.length) }, worker));
    };

    // Fast hash first, full hash only when the fast hash matches.
    const quickGroups = new Map();
    let quickDone = 0;
    let lastQuickSent = 0;
    await hashInPool(candidates, true, (f, q) => {
      if (!quickGroups.has(f.size + ":" + q)) quickGroups.set(f.size + ":" + q, []);
      quickGroups.get(f.size + ":" + q).push(f);
      quickDone++;
      const now = Date.now();
      if (quickDone === candidates.length || now - lastQuickSent > 90) {
        lastQuickSent = now;
        send({ type: "progress", phase: "hashing", done: quickDone, total: candidates.length, current: f.name, text: `Fast check ${quickDone} of ${candidates.length}: ${f.name}` });
      }
    });
    if (cancelled) return;

    // Two kinds of matches after the fast check:
    //  - small files (up to QUICK_WHOLE_MAX_BYTES): the fast hash read every byte,
    //    so a match is already an exact match and no full check is needed;
    //  - larger files: only the start, middle and end were compared, so they need a full check.
    const needFull = [];
    const quickExact = new Map();
    for (const [key, list] of quickGroups) {
      if (list.length < 2) continue;
      if (list[0].size <= QUICK_WHOLE_MAX_BYTES) quickExact.set("q-" + key.slice(key.indexOf(":") + 1), list);
      else needFull.push(...list);
    }
    if (!needFull.length) {
      send({ type: "progress", phase: "hashing", done: 1, total: 1, text: "Full check complete" });
    }

    const fullGroups = new Map();
    let fullDone = 0;
    let lastFullSent = 0;
    await hashInPool(needFull, false, (f, h) => {
      if (!fullGroups.has(h)) fullGroups.set(h, []);
      fullGroups.get(h).push(f);
      // Send a group as soon as two copies have the same full hash, and again
      // when another copy joins it. The page replaces the group with the same id.
      // Hard links of one file are left out, so they are never offered for removal.
      const gl = dedupeByFileId(fullGroups.get(h)).kept.filter((x) => !removedDuringScan.has(x.path));
      if (gl.length >= 2) {
        send({ type: "group", group: { id: h, size: gl[0].size, category: gl[0].category, paths: gl.map((x) => x.path).sort() } });
      }
      fullDone++;
      const now = Date.now();
      if (fullDone === needFull.length || now - lastFullSent > 90) {
        lastFullSent = now;
        send({ type: "progress", phase: "hashing", done: fullDone, total: needFull.length, current: f.name, text: `Full check ${fullDone} of ${needFull.length}: ${f.name}` });
      }
    });
    if (cancelled) return;

    const goneNow = (f) => removedDuringScan.has(f.path);
    const exactGroups = new Map([...fullGroups, ...quickExact].map(([hash, list]) => [hash, list.filter((f) => !goneNow(f))]));
    const keptMetas = metas.filter((f) => !goneNow(f));
    const keptFiles = files.filter((f) => !goneNow(f));
    const keptCorrupt = corruptFiles.filter((f) => !removedDuringScan.has(f.path || f.id));
    const groups = [];
    let extraCopies = 0;
    let wastedBytes = 0;
    let hardLinksSkipped = 0;
    for (const [hash, list] of exactGroups) {
      if (list.length < 2) continue;
      // One path per file on disk: hard links share the same data, so removing
      // one of them frees no space. Keep the first path by name, skip the rest.
      const { kept, skipped } = dedupeByFileId(list);
      hardLinksSkipped += skipped;
      if (kept.length < 2) continue;
      groups.push({ id: hash, size: kept[0].size, category: kept[0].category, paths: kept.map((f) => f.path).sort() });
      extraCopies += kept.length - 1;
      wastedBytes += kept[0].size * (kept.length - 1);
    }
    groups.sort((a, b) => b.size * (b.paths.length - 1) - a.size * (a.paths.length - 1));

    for (const g of groups) send({ type: "group", group: g });

    const exactHashByPath = new Map();
    for (const [hash, list] of exactGroups) for (const f of list) exactHashByPath.set(f.path, hash);
    const nearGroups = buildNearGroups(keptMetas, exactHashByPath);
    for (const g of nearGroups) send({ type: "near-group", group: g });

    const finished = Date.now();
    const keptEmptyFiles = emptyFiles.filter((f) => !goneNow(f));
    const keptUnreadable = unreadable.filter((f) => !(f && (removedDuringScan.has(f.path) || removedDuringScan.has(f.id))));
    const summary = {
      files: keptFiles.length,
      groups: groups.length,
      extraCopies,
      wastedBytes,
      nearGroups: nearGroups.length,
      corruptFiles: keptCorrupt.length,
      hardLinksSkipped,
      skippedEmpty: walked.skippedEmpty,
      onlineOnly: online.length,
      emptyFiles: keptEmptyFiles.length,
      emptyList: keptEmptyFiles.slice(0, 500).map((f) => ({ path: f.path, name: f.name, folder: f.folder, modified: f.modified || 0 })),
      unreadable: keptUnreadable.length,
      unreadableItems: keptUnreadable.slice(0, 50),
      hashCacheHits: cacheHits,
      hashCacheMisses: cacheMisses,
      elapsedMs: finished - started,
      startedAt: new Date(started).toISOString(),
      finishedAt: new Date(finished).toISOString(),
    };
    // Save this result, so it is still here after a reload or an app restart.
    // A scheduled scan runs in the background (keepLast): it uses the hash
    // cache, but it does not replace the result that the page is showing.
    if (body.keepLast === true) {
      await saveHashCache(HASH_CACHE_FILE, hashCache);
    } else {
      // What changed since the scan saved before this one: new groups, groups
      // gone and the change in the space extra copies take. null for a first scan.
      const prev = ensureLastScanLoaded();
      if (prev && Array.isArray(prev.groups)) {
        const prevIds = new Set(prev.groups.map((g) => g && g.id));
        const curIds = new Set(groups.map((g) => g.id));
        let prevWasted = 0;
        for (const g of prev.groups) prevWasted += (Number(g.size) || 0) * Math.max(0, ((g.paths || []).length) - 1);
        summary.changes = {
          newGroups: groups.filter((g) => !prevIds.has(g.id)).length,
          goneGroups: prev.groups.filter((g) => !curIds.has(g && g.id)).length,
          wastedDelta: wastedBytes - prevWasted,
          prevWastedBytes: prevWasted,
          prevFinishedAt: (prev.summary && prev.summary.finishedAt) || "",
        };
      } else {
        summary.changes = null;
      }
      lastScanState = {
        version: LAST_SCAN_VERSION,
        folders: valid,
        summary,
        files: keptMetas,
        groups,
        nearGroups,
        corruptFiles: keptCorrupt,
        emptyFiles: keptEmptyFiles.slice(0, 1000),
        unreadable: keptUnreadable.slice(0, 200),
      };
      lastScanLoaded = true;
      await Promise.all([saveHashCache(HASH_CACHE_FILE, hashCache), writeLastScan()]);
    }
    send({ type: "done", summary });
  } catch (err) {
    send({ type: "error", message: err.message });
  } finally {
    removedDuringScan.clear();
    // A stopped scan keeps the hashes it already made, so the next scan can reuse them.
    if (hashCache && cancelled) {
      try { await saveHashCache(HASH_CACHE_FILE, hashCache); } catch { /* best effort */ }
    }
    if (!res.writableEnded) res.end();
  }
}

// ------------------------------------------------------------------ actions

async function handleAction(req, res, body) {
  const action = body.action;
  // Every action result carries the time it started and finished.
  const t0 = Date.now();
  const startedAt = new Date(t0).toISOString();
  const ok = (obj) => ({ ok: true, ...obj, startedAt, finishedAt: new Date().toISOString(), elapsedMs: Date.now() - t0 });
  // Files the user picked after the scan may have changed since then. When the
  // page sends what it saw (size and modified time), compare before any change.
  const changedSinceScan = (paths) => {
    if (body.allowChanged === true || !Array.isArray(body.expected)) return [];
    const wanted = new Set(paths);
    const changed = [];
    for (const e of body.expected) {
      if (!e || typeof e.path !== "string" || !wanted.has(e.path)) continue;
      try {
        const st = fs.statSync(e.path);
        if (!st.isFile()) continue;
        const sizeChanged = Number.isFinite(Number(e.size)) && st.size !== Number(e.size);
        const timeChanged = Number.isFinite(Number(e.modified)) && Math.abs(st.mtimeMs - Number(e.modified)) > 2000;
        if (sizeChanged || timeChanged) changed.push(e.path);
      } catch { /* a missing file is reported as not found below */ }
    }
    return changed;
  };
  const refuseChanged = (changed) => {
    if (!changed.length) return false;
    sendJson(res, 409, { error: `${changed.length} file${changed.length === 1 ? "" : "s"} changed after the scan. Scan again before you remove them, or choose Remove anyway.`, changed });
    return true;
  };
  try {
    if (action === "quarantine") {
      const paths = Array.isArray(body.paths) ? body.paths : [];
      const quarantineDir = path.resolve(String(body.quarantineDir || "").trim() || path.join(os.homedir(), "_quarantine"));
      if (!paths.length) return sendJson(res, 400, { error: "No files selected." });
      for (const p of paths) {
        if (!fs.existsSync(p)) return sendJson(res, 400, { error: "File not found: " + p });
      }
      if (refuseChanged(changedSinceScan(paths))) return;
      const result = await quarantineFiles(paths, quarantineDir, LOG_FILE);
      const removed = result.results.filter((r) => r.ok).map((r) => r.path);
      await pruneLastScan(removed);
      pruneScheduledRuns(removed);
      return sendJson(res, 200, ok({ ...result, quarantineDir }));
    }
    if (action === "move-to-folder") {
      const paths = Array.isArray(body.paths) ? body.paths : [];
      const targetDir = path.resolve(String(body.targetDir || "").trim());
      if (!paths.length) return sendJson(res, 400, { error: "No files selected." });
      if (!String(body.targetDir || "").trim()) return sendJson(res, 400, { error: "Choose a folder to move the files to." });
      if (paths.some((p) => path.dirname(path.resolve(p)) === targetDir)) return sendJson(res, 400, { error: "The files are already in that folder. Choose another folder." });
      for (const p of paths) {
        if (!fs.existsSync(p)) return sendJson(res, 400, { error: "File not found: " + p });
      }
      if (refuseChanged(changedSinceScan(paths))) return;
      // Move to the folder the user chose and keep the file's modified time.
      const result = await quarantineFiles(paths, targetDir, LOG_FILE, { logAction: "MOVE", touch: false });
      const removed = result.results.filter((r) => r.ok).map((r) => r.path);
      await pruneLastScan(removed);
      pruneScheduledRuns(removed);
      return sendJson(res, 200, ok({ ...result, targetDir }));
    }
    if (action === "delete") {
      const paths = Array.isArray(body.paths) ? body.paths : [];
      if (!paths.length) return sendJson(res, 400, { error: "No files selected." });
      for (const p of paths) {
        if (!fs.existsSync(p)) return sendJson(res, 400, { error: "File not found: " + p });
      }
      if (refuseChanged(changedSinceScan(paths))) return;
      const result = await deleteFiles(paths, LOG_FILE);
      const removed = result.results.filter((r) => r.ok).map((r) => r.path);
      await pruneLastScan(removed);
      pruneScheduledRuns(removed);
      return sendJson(res, 200, ok(result));
    }
    if (action === "recycle") {
      if (!recycleBinAvailable()) return sendJson(res, 400, { error: "Send to the Recycle Bin works on Windows only." });
      const paths = Array.isArray(body.paths) ? body.paths : [];
      if (!paths.length) return sendJson(res, 400, { error: "No files selected." });
      for (const p of paths) {
        if (!fs.existsSync(p)) return sendJson(res, 400, { error: "File not found: " + p });
      }
      if (refuseChanged(changedSinceScan(paths))) return;
      const result = await recycleFiles(paths, LOG_FILE);
      const removed = result.results.filter((r) => r.ok).map((r) => r.path);
      addRecycleRecords(result.results.filter((r) => r.ok).map((r) => ({ path: r.path, size: r.size })));
      await pruneLastScan(removed);
      pruneScheduledRuns(removed);
      return sendJson(res, 200, ok(result));
    }
    if (action === "recycle-list") {
      const items = loadRecycleRecords().map((r) => ({
        path: r.path, name: r.name || path.basename(r.path), size: Math.max(0, Number(r.size) || 0),
        sizeText: formatSize(Math.max(0, Number(r.size) || 0)), at: r.at || 0, atText: r.at ? new Date(r.at).toISOString() : "",
      }));
      return sendJson(res, 200, ok({ available: recycleBinAvailable(), items }));
    }
    if (action === "recycle-restore") {
      if (!recycleBinAvailable()) return sendJson(res, 400, { error: "Restore from the Recycle Bin works on Windows only." });
      const paths = Array.isArray(body.paths) ? body.paths : [];
      if (!paths.length) return sendJson(res, 400, { error: "No files selected." });
      const list = loadRecycleRecords();
      const byPath = new Map(list.map((r) => [r.path, r]));
      const chosen = paths.map((p) => byPath.get(String(p))).filter(Boolean);
      if (!chosen.length) return sendJson(res, 400, { error: "The selected files are not in the app list." });
      const result = await restoreRecycledFiles(chosen);
      const okPaths = new Set(result.results.filter((r) => r.ok).map((r) => r.path));
      if (okPaths.size) {
        recycleRecordsCache = loadRecycleRecords().filter((r) => !okPaths.has(r.path));
        saveRecycleRecords();
        await restoreLastScan([...okPaths]);
      }
      return sendJson(res, 200, ok({ ...result, remaining: loadRecycleRecords().length }));
    }
    if (action === "recycle-forget") {
      const paths = new Set((Array.isArray(body.paths) ? body.paths : []).map((p) => String(p)));
      if (!paths.size) return sendJson(res, 400, { error: "No files selected." });
      const before = loadRecycleRecords();
      recycleRecordsCache = before.filter((r) => !paths.has(r.path));
      const forgotten = before.length - recycleRecordsCache.length;
      if (forgotten) saveRecycleRecords();
      return sendJson(res, 200, ok({ forgotten, remaining: loadRecycleRecords().length }));
    }
    if (action === "quarantine-list") {
      const folder = String(body.folder || "").trim();
      if (!folder) return sendJson(res, 400, { error: "Choose a quarantine folder." });
      return sendJson(res, 200, { ok: true, ...listQuarantine(folder, LOG_FILE), startedAt, finishedAt: new Date().toISOString(), elapsedMs: Date.now() - t0 });
    }
    if (action === "quarantine-restore") {
      const folder = String(body.folder || "").trim();
      const paths = Array.isArray(body.paths) ? body.paths : [];
      if (!folder) return sendJson(res, 400, { error: "Choose a quarantine folder." });
      if (!paths.length) return sendJson(res, 400, { error: "No files selected." });
      const result = await restoreQuarantine(folder, paths, LOG_FILE);
      // Restored files are back at their old paths, so they can go into the saved scan again.
      await restoreLastScan(result.results.filter((r) => r.ok).map((r) => r.to));
      return sendJson(res, 200, ok(result));
    }
    if (action === "quarantine-clean") {
      const folder = String(body.folder || "").trim();
      if (!folder) return sendJson(res, 400, { error: "Choose a quarantine folder." });
      const maxMb = Math.max(0, Number(body.maxMb) || 0);
      const olderDays = Math.max(0, Number(body.olderDays) || 0);
      if (!maxMb && !olderDays) return sendJson(res, 400, { error: "Set a size limit, an age limit, or both." });
      const result = await autoCleanQuarantine(folder, { maxMb, olderDays }, LOG_FILE);
      return sendJson(res, 200, ok(result));
    }
    if (action === "quarantine-empty") {
      const folder = String(body.folder || "").trim();
      const paths = Array.isArray(body.paths) ? body.paths : [];
      if (!folder) return sendJson(res, 400, { error: "Choose a quarantine folder." });
      if (!paths.length) return sendJson(res, 400, { error: "No files selected." });
      const result = await deleteQuarantine(folder, paths, LOG_FILE);
      return sendJson(res, 200, ok(result));
    }
    if (action === "self-check") {
      const checks = await runSelfCheck();
      return sendJson(res, 200, ok({ checks }));
    }
    if (action === "repair-shortcuts") {
      if (process.platform !== "win32") return sendJson(res, 400, { error: "Repair shortcuts works on Windows only. This computer is not Windows." });
      if (!EMBEDDED) return sendJson(res, 400, { error: "Repair shortcuts needs DuplicateFileFinder.exe. Start the app from the .exe, then try again." });
      if (!fs.existsSync(process.execPath)) return sendJson(res, 400, { error: "The app file was not found: " + process.execPath });
      try {
        const result = await repairShortcuts(process.execPath);
        return sendJson(res, 200, ok(result));
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
    }
    if (action === "merge") {
      const sources = Array.isArray(body.sources) ? body.sources : [];
      const target = String(body.target || "").trim();
      if (!sources.length) return sendJson(res, 400, { error: "Add at least one source folder." });
      if (!target) return sendJson(res, 400, { error: "Choose a target folder." });
      const movedFrom = [];
      const report = await mergeFolders({
        sources,
        target,
        mode: body.mode === "copy" ? "copy" : "move",
        includeSubfolders: body.includeSubfolders !== false,
        types: body.types || null,
        byType: body.byType === true,
        sortBy: typeof body.sortBy === "string" ? body.sortBy : "",
        dryRun: body.dryRun === true,
        exclude: {
          dirs: Array.isArray(body.excludeDirs) ? body.excludeDirs : [],
          files: Array.isArray(body.excludeFiles) ? body.excludeFiles : [],
        },
        logFile: LOG_FILE,
        onMoved: (from) => movedFrom.push(from),
      });
      // Files moved out of a source folder are no longer in the saved last scan.
      if (!report.dryRun && report.mode === "move") {
        await pruneLastScan(movedFrom);
      }
      return sendJson(res, 200, ok({ report }));
    }
    if (action === "preview-text") {
      // A short preview for Compare: text for text files, a hex look for other files.
      const p = String(body.path || "");
      if (!p) return sendJson(res, 400, { error: "No file given." });
      let st;
      try { st = fs.statSync(p); } catch { return sendJson(res, 400, { error: "File not found." }); }
      if (!st.isFile()) return sendJson(res, 400, { error: "Not a file." });
      const MAX = 2048;
      const len = Math.min(MAX, st.size);
      const buf = Buffer.alloc(len);
      let fh = null;
      try { fh = fs.openSync(p, "r"); fs.readSync(fh, buf, 0, len, 0); } catch { /* read what we can */ }
      finally { if (fh !== null) fs.closeSync(fh); }
      let nul = 0, printable = 0;
      for (const b of buf) {
        if (b === 0) nul++;
        else if (b === 9 || b === 10 || b === 13 || (b >= 32 && b !== 127)) printable++;
      }
      const isText = len > 0 && nul === 0 && printable / len >= 0.85;
      if (isText) return sendJson(res, 200, ok({ isText: true, text: buf.toString("utf8"), truncated: st.size > len, size: st.size }));
      const hexLen = Math.min(128, len);
      const lines = [];
      for (let o = 0; o < hexLen; o += 16) {
        const row = buf.subarray(o, Math.min(o + 16, hexLen));
        const hex = [...row].map((b) => b.toString(16).padStart(2, "0")).join(" ");
        const txt = [...row].map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : ".")).join("");
        lines.push(hex.padEnd(47, " ") + "  " + txt);
      }
      return sendJson(res, 200, ok({ isText: false, text: lines.join("\n"), truncated: st.size > hexLen, size: st.size }));
    }
    if (action === "export-report") {
      const result = writeReport({
        format: body.format === "csv" ? "csv" : "html",
        folder: body.folder,
        name: body.name,
        include: body.include || {},
        summary: body.summary || {},
        files: Array.isArray(body.files) ? body.files : [],
        groups: Array.isArray(body.groups) ? body.groups : [],
        nearGroups: Array.isArray(body.nearGroups) ? body.nearGroups : [],
        generatedAt: new Date().toLocaleString(),
      });
      return sendJson(res, 200, ok(result));
    }
    if (action === "merge-stop") {
      const jobId = String(body.jobId || "");
      const stopping = !!(activeMerge && activeMerge.id === jobId);
      if (stopping) activeMerge.stop = true;
      return sendJson(res, 200, { ok: true, stopping });
    }
    if (action === "schedule-record") {
      const run = recordScheduledRun(body.entry);
      return sendJson(res, 200, ok({ run }));
    }
    if (action === "undo-preview") {
      return sendJson(res, 200, { ok: true, plan: planUndo(LOG_FILE) });
    }
    if (action === "history-list") {
      return sendJson(res, 200, ok({ history: listActionHistory(LOG_FILE) }));
    }
    if (action === "undo-preview-at") {
      return sendJson(res, 200, ok({ plan: planUndoAt(LOG_FILE, body.time) }));
    }
    if (action === "undo-at") {
      const result = await applyUndoAt(LOG_FILE, body.time);
      // Files that moved back to their old folders go into the saved scan again.
      await restoreLastScan(result.results.filter((r) => r.ok).map((r) => r.from));
      return sendJson(res, 200, ok(result));
    }
    if (action === "undo") {
      const result = await applyUndo(LOG_FILE);
      // Files that moved back to their old folders go into the saved scan again.
      await restoreLastScan(result.results.filter((r) => r.ok).map((r) => r.from));
      return sendJson(res, 200, ok(result));
    }
    if (action === "undo-list-export") {
      const result = writeUndoList(LOG_FILE, body.folder, body.name);
      return sendJson(res, 200, ok(result));
    }
    if (action === "undo-list-preview") {
      const plan = readUndoListFile(body.file);
      return sendJson(res, 200, ok({ plan }));
    }
    if (action === "undo-list-apply") {
      const result = await applyUndoList(body.file, LOG_FILE);
      // Files that moved back to their old folders go into the saved scan again.
      await restoreLastScan(result.results.filter((r) => r.ok).map((r) => r.from));
      return sendJson(res, 200, ok(result));
    }
    if (action === "list-empty-dirs") {
      const folders = (Array.isArray(body.folders) ? body.folders : []).map((s) => String(s).trim()).filter(Boolean);
      if (!folders.length) return sendJson(res, 400, { error: "Add at least one folder first." });
      const dirs = findEmptyDirs(folders, body.includeSubfolders !== false, { dirs: Array.isArray(body.excludeDirs) ? body.excludeDirs : [] });
      return sendJson(res, 200, { ok: true, dirs });
    }
    if (action === "remove-empty-dirs") {
      const paths = Array.isArray(body.paths) ? body.paths : [];
      const folders = (Array.isArray(body.folders) ? body.folders : []).map((s) => String(s).trim()).filter(Boolean);
      if (!paths.length) return sendJson(res, 200, { ok: true, removed: 0, failed: 0, results: [] });
      if (!folders.length) return sendJson(res, 400, { error: "Add at least one folder first." });
      const result = await removeEmptyDirs(paths, folders, LOG_FILE, { dirs: Array.isArray(body.excludeDirs) ? body.excludeDirs : [] });
      return sendJson(res, 200, ok(result));
    }
    if (action === "browse") {
      return sendJson(res, 200, browse(body.path));
    }
    return sendJson(res, 400, { error: "Unknown action: " + action });
  } catch (err) {
    return sendJson(res, 500, { error: err.message });
  }
}

// ------------------------------------------------------------------ merge / sort with progress

// The merge or sort run in progress (only one at a time): { id, stop }.
let activeMerge = null;

// Same work as the "merge" action, but the answer is a stream of NDJSON lines:
//   {type:"start", jobId}
//   {type:"progress", done, total, current, bytesDone, bytesTotal}
//   {type:"done", report}  or  {type:"error", message}
// A POST /api/action {action:"merge-stop", jobId} asks the run to stop.
async function handleMergeStream(req, res, body) {
  res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no" });
  const send = (obj) => { try { if (!res.writableEnded) res.write(JSON.stringify(obj) + "\n"); } catch { /* page is gone */ } };
  try {
    const sources = Array.isArray(body.sources) ? body.sources : [];
    const target = String(body.target || "").trim();
    if (!sources.length) { send({ type: "error", message: "Add at least one source folder." }); res.end(); return; }
    if (!target) { send({ type: "error", message: "Choose a target folder." }); res.end(); return; }
    if (activeMerge) { send({ type: "error", message: "Another merge or sort is already running. Wait for it to finish or stop it first." }); res.end(); return; }
    const job = { id: crypto.randomBytes(8).toString("hex"), stop: false };
    activeMerge = job;
    send({ type: "start", jobId: job.id, startedAt: new Date().toISOString() });
    let lastSent = 0;
    const movedFrom = [];
    const report = await mergeFolders({
      sources,
      target,
      mode: body.mode === "copy" ? "copy" : "move",
      includeSubfolders: body.includeSubfolders !== false,
      types: body.types || null,
      byType: body.byType === true,
      sortBy: typeof body.sortBy === "string" ? body.sortBy : "",
      dryRun: false,
      exclude: {
        dirs: Array.isArray(body.excludeDirs) ? body.excludeDirs : [],
        files: Array.isArray(body.excludeFiles) ? body.excludeFiles : [],
      },
      logFile: LOG_FILE,
      onMoved: (from) => movedFrom.push(from),
      shouldStop: () => job.stop || res.destroyed,
      onProgress: (p) => {
        const now = Date.now();
        const atEnd = p.done === p.total && p.bytesDone >= p.bytesTotal;
        if (atEnd || now - lastSent >= 90) {
          lastSent = now;
          send({ type: "progress", ...p });
        }
      },
    });
    if (activeMerge === job) activeMerge = null;
    // Files moved out of a source folder are no longer in the saved last scan.
    if (!report.dryRun && report.mode === "move") {
      await pruneLastScan(movedFrom);
    }
    send({ type: "done", report });
  } catch (err) {
    if (activeMerge) activeMerge = null;
    send({ type: "error", message: err.message });
  } finally {
    if (!res.writableEnded) res.end();
  }
}

// ------------------------------------------------------------------ media preview

const MEDIA_TYPES = {
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".gif": "image/gif", ".bmp": "image/bmp",
  ".webp": "image/webp", ".svg": "image/svg+xml", ".avif": "image/avif", ".ico": "image/x-icon",
  ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm", ".mkv": "video/x-matroska",
  ".ogv": "video/ogg", ".3gp": "video/3gpp", ".avi": "video/x-msvideo",
  ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".wav": "audio/wav", ".ogg": "audio/ogg", ".oga": "audio/ogg", ".flac": "audio/flac", ".aac": "audio/aac",
};

// Sends a local image, video or audio file to the page for the Compare preview.
// Only media extensions are served. Videos get byte-range support so the browser
// can seek to a frame.
function serveMedia(req, res, rawPath) {
  let file;
  try { file = path.resolve(String(rawPath || "")); } catch { res.writeHead(400); res.end(); return; }
  const type = MEDIA_TYPES[path.extname(file).toLowerCase()];
  if (!type) { res.writeHead(415, { "Content-Type": "text/plain" }); res.end("Not a previewable file"); return; }
  let st;
  try { st = fs.statSync(file); } catch { res.writeHead(404, { "Content-Type": "text/plain" }); res.end("Not found"); return; }
  if (!st.isFile()) { res.writeHead(404, { "Content-Type": "text/plain" }); res.end("Not found"); return; }
  const size = st.size;
  const headers = {
    "Content-Type": type,
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, max-age=60",
    "X-Content-Type-Options": "nosniff",
  };
  const range = req.headers.range;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
    if (m && (m[1] !== "" || m[2] !== "")) {
      let start;
      let end;
      if (m[1] === "") { const suffix = Number(m[2]); start = Math.max(0, size - suffix); end = size - 1; }
      else { start = Number(m[1]); end = m[2] === "" ? size - 1 : Math.min(size - 1, Number(m[2])); }
      if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) {
        res.writeHead(416, { "Content-Range": `bytes */${size}` });
        res.end();
        return;
      }
      res.writeHead(206, { ...headers, "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": end - start + 1 });
      if (req.method === "HEAD") { res.end(); return; }
      const stream = fs.createReadStream(file, { start, end });
      stream.on("error", () => res.destroy());
      stream.pipe(res);
      return;
    }
  }
  res.writeHead(200, { ...headers, "Content-Length": size });
  if (req.method === "HEAD") { res.end(); return; }
  const stream = fs.createReadStream(file);
  stream.on("error", () => res.destroy());
  stream.pipe(res);
}

// ------------------------------------------------------------------ dropped folders

const RESOLVE_SKIP = new Set(["node_modules", ".git", "AppData", "$RECYCLE.BIN", "System Volume Information", "Windows", "Program Files", "Program Files (x86)", "ProgramData", "Recovery", "PerfLogs", "MSOCache", "Config.Msi", "Users"]);

// Find folders on this PC by name. Browsers do not tell a page the full path of a
// dropped folder, only its name. So look for that name in likely places: the user
// home (3 levels), folders next to known folders, and other drives (2 levels).
function resolveFoldersByName(names, knownFolders) {
  const wanted = new Map();
  for (const n of names) {
    const s = String(n || "").trim();
    if (s) wanted.set(s.toLowerCase(), s);
  }
  const matches = new Map([...wanted.keys()].map((k) => [k, []]));
  let visited = 0;
  const MAX_VISITED = 20000;
  const scan = (root, maxDepth) => {
    if (!root || visited > MAX_VISITED) return;
    const walk = (dir, depth) => {
      if (visited > MAX_VISITED) return;
      visited++;
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const ent of entries) {
        if (!ent.isDirectory() || ent.isSymbolicLink()) continue;
        if (RESOLVE_SKIP.has(ent.name) || ent.name.startsWith(".") || ent.name.startsWith("$")) continue;
        const full = path.join(dir, ent.name);
        const key = ent.name.toLowerCase();
        if (matches.has(key)) {
          const list = matches.get(key);
          if (list.length < 5 && !list.some((p) => p.toLowerCase() === full.toLowerCase())) list.push(full);
        }
        if (depth < maxDepth) walk(full, depth + 1);
      }
    };
    walk(root, 1);
  };
  const home = os.homedir();
  scan(home, 3);
  const seen = new Set([path.resolve(home).toLowerCase()]);
  for (const f of knownFolders || []) {
    const parent = path.dirname(path.resolve(String(f)));
    const key = parent.toLowerCase();
    if (!seen.has(key)) { seen.add(key); scan(parent, 1); }
  }
  if (process.platform === "win32") {
    for (let i = 2; i < 26; i++) {
      const drive = String.fromCharCode(65 + i) + ":\\";
      try { if (!fs.existsSync(drive)) continue; } catch { continue; }
      if (seen.has(drive.toLowerCase())) continue;
      scan(drive, 2);
    }
  }
  return [...wanted.entries()].map(([key, name]) => {
    const list = matches.get(key) || [];
    if (list.length === 1) return { name, status: "ok", path: list[0], matches: list };
    if (!list.length) return { name, status: "none", path: null, matches: [] };
    return { name, status: "many", path: null, matches: list };
  });
}

// ------------------------------------------------------------------ scheduled scans

let scheduledRunsLoaded = false;
let scheduledRunsCache = [];

function loadScheduledRuns() {
  if (scheduledRunsLoaded) return scheduledRunsCache;
  scheduledRunsLoaded = true;
  try {
    const data = JSON.parse(fs.readFileSync(SCHEDULED_RUNS_FILE, "utf8"));
    if (Array.isArray(data)) scheduledRunsCache = data.filter((r) => r && typeof r === "object");
  } catch { /* no scheduled run yet */ }
  return scheduledRunsCache;
}

function saveScheduledRuns() {
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    const tmp = SCHEDULED_RUNS_FILE + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(scheduledRunsCache), "utf8");
    fs.renameSync(tmp, SCHEDULED_RUNS_FILE);
  } catch { /* saving the history is best effort */ }
}

// Saved app settings. Background schedule mode keeps the server (and its
// schedule timer) alive after the app window closes.
const PREFS_MAX_BYTES = 2000000;
function plainObject(v) {
  return !!v && typeof v === "object" && !Array.isArray(v);
}
function loadSettings() {
  try {
    const data = JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf8"));
    const w = Number(data && data.scanWorkers);
    return {
      backgroundSchedules: !!(data && data.backgroundSchedules === true),
      // Files hashed at the same time: 0 = automatic (up to 8), 1 to 8 = that many.
      scanWorkers: Number.isFinite(w) && w >= 0 && w <= 8 ? Math.round(w) : 0,
      // Page settings (folders, rules, profiles, keep choices, column widths...).
      // Kept on the server so they stay when the page port changes or browser data is cleared.
      prefs: data && plainObject(data.prefs) ? data.prefs : {},
    };
  } catch { return { backgroundSchedules: false, scanWorkers: 0, prefs: {} }; }
}
function validScanWorkers(v) {
  const w = Number(v);
  return Number.isFinite(w) && w >= 0 && w <= 8 && Math.round(w) === w;
}
function saveSettings(patch) {
  const cur = loadSettings();
  const next = { ...cur };
  if (patch && typeof patch.backgroundSchedules === "boolean") next.backgroundSchedules = patch.backgroundSchedules;
  if (patch && patch.scanWorkers !== undefined && validScanWorkers(patch.scanWorkers)) next.scanWorkers = Math.round(Number(patch.scanWorkers));
  if (patch && plainObject(patch.prefs)) next.prefs = patch.prefs;
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    const tmp = SETTINGS_FILE + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(next), "utf8");
    fs.renameSync(tmp, SETTINGS_FILE);
  } catch { /* best effort */ }
  return next;
}
function getPrefs() {
  return loadSettings().prefs || {};
}
// True when scheduled scans should keep running with no app window open.
function backgroundModeOn() {
  return BACKGROUND || loadSettings().backgroundSchedules === true;
}
function settingsPayload() {
  const s = loadSettings();
  return { ok: true, backgroundSchedules: s.backgroundSchedules, background: backgroundModeOn(), scanWorkers: s.scanWorkers };
}

// Schedules kept by the server so scans can run with no app window open.
function loadSchedules() {
  try {
    const data = JSON.parse(fs.readFileSync(SCHEDULES_FILE, "utf8"));
    return Array.isArray(data) ? data.filter((x) => x && typeof x === "object" && x.id) : [];
  } catch { return []; }
}
function saveSchedules(list) {
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    const tmp = SCHEDULES_FILE + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(list.slice(0, 40)), "utf8");
    fs.renameSync(tmp, SCHEDULES_FILE);
  } catch { /* best effort */ }
}
let serverScheduleBusy = false;
let serverScheduleTimer = null;
function startServerSchedules() {
  if (serverScheduleTimer) return;
  serverScheduleTimer = setInterval(serverScheduleTick, 20000);
  if (serverScheduleTimer.unref) serverScheduleTimer.unref();
  setTimeout(serverScheduleTick, 4000);
}
function serverScheduleTick() {
  if (serverScheduleBusy) return;
  const list = loadSchedules();
  const now = Date.now();
  const due = list.find((s) => s.enabled && ((Number(s.lastRunAt) || Number(s.createdAt) || now) + (Number(s.everyMin) || 1440) * 60000) <= now);
  if (!due) return;
  serverScheduleBusy = true;
  runServerSchedule(due, list).finally(() => { serverScheduleBusy = false; });
}
async function runServerSchedule(s, all) {
  const t0 = Date.now();
  let summary = null, error = "";
  const groupsById = new Map();
  const nearIds = new Set();
  const corruptByPath = new Map();
  try {
    const res = await fetch(`http://127.0.0.1:${LISTEN_PORT}/api/scan`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ folders: Array.isArray(s.folders) ? s.folders : [], includeSubfolders: s.includeSubfolders !== false, types: s.types || {}, excludeDirs: s.excludeDirs || "", excludeFiles: s.excludeFiles || "", keepLast: true }),
    });
    if (!res.ok || !res.body) throw new Error("Server error " + res.status);
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        let ev;
        try { ev = JSON.parse(line); } catch { continue; }
        if (ev.type === "group" && ev.group && ev.group.id) groupsById.set(ev.group.id, ev.group);
        else if (ev.type === "near-group" && ev.group && ev.group.id) nearIds.add(ev.group.id);
        else if (ev.type === "corrupt" && ev.file && ev.file.path) corruptByPath.set(ev.file.path, ev.file);
        else if (ev.type === "done" && ev.summary) summary = ev.summary;
        else if (ev.type === "error") error = ev.message || "Scan failed";
      }
    }
  } catch (err) { error = (err && err.message) || String(err); }
  const tEnd = Date.now();
  const prev = loadScheduledRuns().find((r) => r.scheduleId === s.id && r.ok) || null;
  const entry = summary ? (() => {
    const ids = [...groupsById.keys()].map((id) => String(id).slice(0, 16));
    const cur = new Set(ids);
    const prevIds = new Set(prev && Array.isArray(prev.groupIds) ? prev.groupIds : []);
    const wastedBytes = Number(summary.wastedBytes) || 0;
    const top = [...groupsById.values()].map((g) => ({ size: g.size || 0, extras: Math.max(0, (g.paths || []).length - 1), wasted: (g.size || 0) * Math.max(0, (g.paths || []).length - 1), paths: (g.paths || []).slice(0, 8) })).sort((a, b) => b.wasted - a.wasted).slice(0, 10);
    return {
      scheduleId: s.id, scheduleName: s.name || "Scheduled scan", at: tEnd, ok: true, error: "",
      files: summary.files, groups: summary.groups, extraCopies: summary.extraCopies, wastedBytes,
      nearGroups: summary.nearGroups, elapsedMs: summary.elapsedMs || (tEnd - t0),
      startedAt: summary.startedAt || new Date(t0).toISOString(), finishedAt: summary.finishedAt || new Date(tEnd).toISOString(),
      folders: (s.folders || []).slice(),
      newGroups: prev ? ids.filter((id) => !prevIds.has(id)).length : 0,
      goneGroups: prev ? (prev.groupIds || []).filter((id) => !cur.has(id)).length : 0,
      wastedDelta: prev ? wastedBytes - (Number(prev.wastedBytes) || 0) : 0,
      groupIds: ids, top, corruptFiles: [...corruptByPath.values()], fromBackground: true,
    };
  })() : { scheduleId: s.id, scheduleName: s.name || "Scheduled scan", at: tEnd, ok: false, error: error || "Scan failed", folders: (s.folders || []).slice(), fromBackground: true };
  let run = null;
  try { run = recordScheduledRun(entry); } catch { run = null; }
  const updated = loadSchedules().map((x) => x.id === s.id ? { ...x, lastRunAt: tEnd, lastRunId: run && run.id ? run.id : x.lastRunId } : x);
  saveSchedules(updated.length ? updated : all);
  // Tell the user about the finished scan when the app runs with no window.
  if (backgroundModeOn()) { try { notifyScheduledRun(entry); } catch { /* best effort */ } }
  return run;
}

const escHtml = (s) => String(s === undefined || s === null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
function fmtBytesShort(n) {
  n = Math.abs(Number(n) || 0);
  if (!n) return "0 B";
  const u = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  const v = n / Math.pow(1024, i);
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(v >= 10 ? 1 : 2)} ${u[i]}`;
}
function fmtDurShort(ms) {
  const s = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  if (s < 1) return "under 1 s";
  if (s < 60) return s + " s";
  const m = Math.floor(s / 60), r = s % 60;
  if (m < 60) return r ? `${m} min ${r} s` : `${m} min`;
  const h = Math.floor(m / 60), mr = m % 60;
  return mr ? `${h} h ${mr} min` : `${h} h`;
}

// One run as a small page, so you can open the summary later in a browser.
function buildSummaryHtml(e) {
  const num = (n) => Number(n || 0).toLocaleString("en-US");
  const signed = (n) => (n < 0 ? "\u2212" : n > 0 ? "+" : "") + fmtBytesShort(n);
  const top = (Array.isArray(e.top) ? e.top : []).map((g) => `<tr><td>${num((g.extras || 0) + 1)}</td><td>${escHtml(fmtBytesShort(g.size))}</td><td>${escHtml(fmtBytesShort(g.wasted))}</td><td>${(g.paths || []).map((p) => escHtml(p)).join("<br>")}</td></tr>`).join("");
  const corrupt = (Array.isArray(e.corruptFiles) ? e.corruptFiles : []).filter((f) => f && f.path);
  const corruptHtml = corrupt.length
    ? `<h2>Corrupted files (${num(corrupt.length)})</h2>
<table><thead><tr><th>File</th><th>Size</th><th>Type</th><th>Problem</th></tr></thead><tbody>${corrupt.map((f) => `<tr><td>${escHtml(f.path)}</td><td>${escHtml(f.sizeText || fmtBytesShort(f.size))}</td><td>${escHtml(f.type || "")}</td><td>${escHtml(f.reason || "This file looks damaged.")}</td></tr>`).join("")}</tbody></table>`
    : "";
  const body = e.ok
    ? `<table class="kv">
<tr><th>Files scanned</th><td>${num(e.files)}</td></tr>
<tr><th>Duplicate groups</th><td>${num(e.groups)}</td></tr>
<tr><th>Extra copies</th><td>${num(e.extraCopies)}</td></tr>
<tr><th>Extra copies size</th><td>${escHtml(fmtBytesShort(e.wastedBytes))}</td></tr>
<tr><th>Near-identical groups</th><td>${num(e.nearGroups)}</td></tr>
</table>
<h2>Change since the last run of this schedule</h2>
<p>New duplicate groups: <b>${num(e.newGroups)}</b><br>Duplicate groups gone: <b>${num(e.goneGroups)}</b><br>Change in extra copies size: <b>${escHtml(signed(e.wastedDelta))}</b></p>
<h2>Largest extra copies</h2>
${top ? `<table><thead><tr><th>Copies</th><th>Size each</th><th>Extra size</th><th>Files</th></tr></thead><tbody>${top}</tbody></table>` : "<p>No duplicate groups found.</p>"}${corruptHtml}`
    : `<p class="bad"><b>The scan did not finish.</b> ${escHtml(e.error || "Unknown error")}</p>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Scheduled scan summary - ${escHtml(e.scheduleName)}</title>
<style>
body { margin: 0; padding: 24px; background: #f2f4f8; color: #1c2434; font: 14px/1.45 "Segoe UI", system-ui, Arial, sans-serif; }
main { max-width: 860px; margin: 0 auto; background: #fff; border: 1px solid #e3e8ef; border-radius: 14px; padding: 22px 26px; }
h1 { margin: 0 0 4px; font-size: 20px; } h2 { font-size: 15px; margin: 20px 0 6px; }
.sub { color: #667085; margin: 0 0 14px; }
table { border-collapse: collapse; width: 100%; font-size: 13px; } th, td { border: 1px solid #e3e8ef; padding: 5px 8px; text-align: left; vertical-align: top; }
thead th { background: #f6f8fb; } .kv th { width: 220px; background: #f6f8fb; }
.note { color: #667085; font-size: 13px; margin-top: 18px; } .bad { color: #b91c1c; }
</style></head><body><main>
<h1>Scheduled scan summary</h1>
<p class="sub">${escHtml(e.scheduleName)} &middot; finished ${escHtml(new Date(e.at).toLocaleString())}${e.elapsedMs ? ` &middot; took ${escHtml(fmtDurShort(e.elapsedMs))}` : ""}</p>
<h2>Folders</h2>
<p>${(Array.isArray(e.folders) ? e.folders : []).map((f) => escHtml(f)).join("<br>") || "(none)"}</p>
${body}
<p class="note">This scan did not move or delete any file. To remove extras or quarantine corrupted files, open the app, review the lists and confirm.${corrupt.length ? " To quarantine the corrupted files found in this scan, use the Quarantine corrupted files button in the in-app summary." : ""}</p>
</main></body></html>`;
}

function recordScheduledRun(raw) {
  const e = raw && typeof raw === "object" ? raw : {};
  const at = Number(e.at) || Date.now();
  const cl = (v, max) => Math.max(0, Math.min(max, Math.round(Number(v) || 0)));
  const entry = {
    id: "run-" + at + "-" + crypto.randomBytes(3).toString("hex"),
    scheduleId: String(e.scheduleId || "").slice(0, 80),
    scheduleName: String(e.scheduleName || "Scheduled scan").slice(0, 80),
    at,
    ok: e.ok !== false,
    error: String(e.error || "").slice(0, 400),
    files: cl(e.files, 1e12),
    groups: cl(e.groups, 1e9),
    extraCopies: cl(e.extraCopies, 1e9),
    wastedBytes: cl(e.wastedBytes, 1e16),
    nearGroups: cl(e.nearGroups, 1e9),
    elapsedMs: cl(e.elapsedMs, 1e12),
    startedAt: String(e.startedAt || "").slice(0, 40),
    finishedAt: String(e.finishedAt || "").slice(0, 40),
    folders: (Array.isArray(e.folders) ? e.folders : []).map((f) => String(f)).slice(0, 20),
    newGroups: cl(e.newGroups, 1e9),
    goneGroups: cl(e.goneGroups, 1e9),
    wastedDelta: Math.round(Number(e.wastedDelta) || 0),
    top: (Array.isArray(e.top) ? e.top : []).slice(0, 10).map((g) => ({
      size: cl(g && g.size, 1e16), extras: cl(g && g.extras, 1e9), wasted: cl(g && g.wasted, 1e16),
      paths: (Array.isArray(g && g.paths) ? g.paths : []).slice(0, 8).map((p) => String(p).slice(0, 600)),
    })),
    groupIds: (Array.isArray(e.groupIds) ? e.groupIds : []).slice(0, 5000).map((id) => String(id).slice(0, 32)),
    corruptFiles: (Array.isArray(e.corruptFiles) ? e.corruptFiles : []).slice(0, 1000).filter((f) => f && f.path).map((f) => ({
      path: String(f.path).slice(0, 1000),
      name: String(f.name || "").slice(0, 300),
      folder: String(f.folder || "").slice(0, 600),
      size: Math.max(0, Math.round(Number(f.size) || 0)),
      sizeText: String(f.sizeText || "").slice(0, 40),
      type: String(f.type || "").slice(0, 80),
      reason: String(f.reason || "").slice(0, 400),
    })),
    file: "",
  };
  try {
    fs.mkdirSync(SUMMARY_DIR, { recursive: true });
    const stamp = new Date(at).toISOString().replace(/[:.]/g, "-");
    entry.file = path.join(SUMMARY_DIR, `scheduled-summary-${stamp}.html`);
    fs.writeFileSync(entry.file, buildSummaryHtml(entry), "utf8");
  } catch { entry.file = ""; }
  scheduledRunsCache = [entry, ...loadScheduledRuns()].slice(0, SCHEDULED_RUNS_MAX);
  saveScheduledRuns();
  return entry;
}

// Drives on this computer, for the "keep copy on a chosen drive" rule.
function listSystemDrives() {
  if (process.platform !== "win32") return ["/"];
  const out = [];
  for (let i = 0; i < 26; i++) {
    const d = String.fromCharCode(65 + i) + ":";
    try { if (fs.existsSync(d + "\\")) out.push(d); } catch { /* skip */ }
  }
  return out;
}

// ------------------------------------------------------------------ check for updates

function parseVersion(v) {
  const m = String(v || "").trim().match(/^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:[-+].*)?$/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2] || 0), Number(m[3] || 0)];
}

// 1 when a is newer, -1 when b is newer, 0 when they are the same.
function compareVersions(a, b) {
  const A = parseVersion(a), B = parseVersion(b);
  if (!A || !B) return 0;
  for (let i = 0; i < 3; i++) if (A[i] !== B[i]) return A[i] > B[i] ? 1 : -1;
  return 0;
}

function safeHttpUrl(v) {
  try {
    const u = new URL(String(v));
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : "";
  } catch { return ""; }
}

// Read the small update file (version, notes, download link) and compare it with this build.
async function checkForUpdate() {
  const out = { ok: false, current: APP_VERSION, updateUrl: UPDATE_URL, checkedAt: new Date().toISOString() };
  try {
    const sep = UPDATE_URL.includes("?") ? "&" : "?";
    const res = await fetch(UPDATE_URL + sep + "_=" + Date.now(), {
      signal: AbortSignal.timeout(10000),
      headers: { "Accept": "application/json", "User-Agent": "DuplicateFileFinder/" + APP_VERSION },
    });
    if (!res.ok) throw new Error("The update file answered with HTTP " + res.status + ".");
    let data;
    try { data = await res.json(); } catch { throw new Error("The update file is not valid JSON."); }
    const latest = String((data && data.version) || "").trim();
    if (!parseVersion(latest)) throw new Error("The update file has no valid version number.");
    out.ok = true;
    out.latest = latest;
    out.newer = compareVersions(latest, APP_VERSION) > 0;
    out.notes = typeof data.notes === "string" ? data.notes.slice(0, 2000) : "";
    out.download = safeHttpUrl(data.download || data.url || "");
    out.sha256 = /^[a-f0-9]{64}$/i.test(String((data && data.sha256) || "")) ? String(data.sha256).toLowerCase() : "";
    out.publishedAt = typeof data.publishedAt === "string" ? data.publishedAt.slice(0, 40) : "";
  } catch (err) {
    out.error = err && (err.name === "TimeoutError" || String(err.message || "").toLowerCase().includes("timeout"))
      ? "The update server took too long to answer."
      : String((err && err.message) || err || "Unknown error.");
  }
  return out;
}

// ------------------------------------------------------------------ install an update

// Download the setup .exe listed in the update file, check its SHA-256, save it,
// and on Windows start it after the app closes. Nothing runs without a matching hash.
function runWindowsInstaller(setupPath) {
  const safe = String(setupPath).replace(/'/g, "''");
  const script = `Start-Sleep -Seconds 3; Start-Process -FilePath '${safe}'`;
  const enc = Buffer.from(script, "utf16le").toString("base64");
  const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", enc], {
    detached: true, stdio: "ignore", windowsHide: true,
  });
  child.on("error", () => {});
  child.unref();
}

const UPDATE_MAX_BYTES = 300 * 1024 * 1024;

async function handleUpdateInstall(req, res, body) {
  const install = body && body.install === true;
  const info = await checkForUpdate();
  if (!(info.ok && info.newer && info.download)) return sendJson(res, 400, { error: "There is no newer version with a download link." });
  if (install && process.platform !== "win32") return sendJson(res, 400, { error: "Automatic install works on Windows only. Use Open download page instead." });
  if (!info.sha256) return sendJson(res, 400, { error: "The update file has no SHA-256 hash. Use Open download page instead." });
  let buf;
  try {
    const r = await fetch(info.download, {
      signal: AbortSignal.timeout(180000),
      redirect: "follow",
      headers: { "User-Agent": "DuplicateFileFinder/" + APP_VERSION },
    });
    if (!r.ok) throw new Error("The download answered with HTTP " + r.status + ".");
    const len = Number(r.headers.get("content-length") || 0);
    if (len > UPDATE_MAX_BYTES) throw new Error("The update file is too large.");
    const ab = await r.arrayBuffer();
    if (ab.byteLength > UPDATE_MAX_BYTES) throw new Error("The update file is too large.");
    buf = Buffer.from(ab);
  } catch (err) {
    return sendJson(res, 400, { error: "Download failed: " + ((err && err.message) || String(err)) });
  }
  if (!buf.length) return sendJson(res, 400, { error: "The downloaded update file is empty." });
  const got = crypto.createHash("sha256").update(buf).digest("hex");
  if (got !== info.sha256) {
    return sendJson(res, 400, { error: "The downloaded update file is not the file listed in the update file (SHA-256 does not match). Nothing was installed." });
  }
  const dir = path.join(CACHE_DIR, "updates");
  const dest = path.join(dir, "DuplicateFileFinderSetup.exe");
  const tmp = dest + ".tmp-" + process.pid;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, dest);
    try {
      fs.writeFileSync(path.join(dir, "last-update.json"), JSON.stringify({ version: info.latest, sha256: got, size: buf.length, at: Date.now() }), "utf8");
    } catch { /* the note file is optional */ }
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    return sendJson(res, 500, { error: "The update file could not be saved: " + ((err && err.message) || String(err)) });
  }
  const out = { ok: true, version: info.latest, path: dest, size: buf.length, sha256: got, verified: true, installing: false };
  if (install) {
    try {
      runWindowsInstaller(dest);
    } catch (err) {
      return sendJson(res, 500, { error: "The installer could not start: " + ((err && err.message) || String(err)) });
    }
    out.installing = true;
    sendJson(res, 200, out);
    // Close the app so the installer can replace the running .exe. The installer waits 3 s.
    setTimeout(() => {
      shuttingDown = true;
      logServerStop("update install");
      try { server.close(); } catch { /* ignore */ }
      setTimeout(() => process.exit(0), 300);
    }, 900);
    return;
  }
  return sendJson(res, 200, out);
}

// ------------------------------------------------------------------ server

const server = http.createServer(async (req, res) => {
  // A page that closes or reloads in the middle of a request must not stop the app.
  req.on("error", () => {});
  res.on("error", () => {});
  try {
    const url = new URL(req.url, "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/api/ping") {
      return sendJson(res, 200, { ok: true, app: "duplicate-file-finder", version: APP_VERSION, platform: process.platform, recycleBin: recycleBinAvailable(), drives: listSystemDrives(), closing: shuttingDown, background: backgroundModeOn() });
    }
    if (req.method === "GET" && url.pathname === "/api/settings") {
      return sendJson(res, 200, settingsPayload());
    }
    if (req.method === "GET" && url.pathname === "/api/prefs") {
      return sendJson(res, 200, { ok: true, prefs: getPrefs() });
    }
    if (req.method === "POST" && url.pathname === "/api/prefs") {
      const body = await readBody(req);
      if (!body || !plainObject(body.prefs)) return sendJson(res, 400, { error: "prefs must be an object." });
      const text = JSON.stringify(body.prefs);
      if (text.length > PREFS_MAX_BYTES) return sendJson(res, 400, { error: "The settings are too large to save (over 2 MB)." });
      saveSettings({ prefs: body.prefs });
      return sendJson(res, 200, { ok: true, bytes: Buffer.byteLength(text, "utf8") });
    }
    if (req.method === "POST" && url.pathname === "/api/settings") {
      const body = await readBody(req);
      const hasBg = !!body && body.backgroundSchedules !== undefined;
      const hasWorkers = !!body && body.scanWorkers !== undefined;
      if (!hasBg && !hasWorkers) return sendJson(res, 400, { error: "backgroundSchedules must be true or false." });
      if (hasBg && typeof body.backgroundSchedules !== "boolean") return sendJson(res, 400, { error: "backgroundSchedules must be true or false." });
      if (hasWorkers && !validScanWorkers(body.scanWorkers)) return sendJson(res, 400, { error: "scanWorkers must be a whole number from 0 to 8 (0 = automatic)." });
      if (hasBg || hasWorkers) saveSettings({ ...(hasBg ? { backgroundSchedules: body.backgroundSchedules } : {}), ...(hasWorkers ? { scanWorkers: body.scanWorkers } : {}) });
      if (hasBg && body.backgroundSchedules) {
        // Keep running after the window closes: cancel any pending stop.
        if (windowShutdownTimer) { clearTimeout(windowShutdownTimer); windowShutdownTimer = null; }
      } else if (hasBg && OPEN_BROWSER && windowClients === 0 && liveWindowCount() === 0) {
        // Turned off with no window open: stop now, as a normal start would.
        scheduleWindowShutdown();
      }
      return sendJson(res, 200, settingsPayload());
    }
    if (req.method === "POST" && url.pathname === "/api/quit") {
      if (!backgroundModeOn()) return sendJson(res, 400, { error: "The app is not running in the background." });
      shuttingDown = true;
      logServerStop("quit from app");
      console.log("Duplicate File Finder stops (quit from app).");
      sendJson(res, 200, { ok: true });
      setTimeout(() => {
        try { server.close(); } catch { /* ignore */ }
        setTimeout(() => process.exit(0), 400);
      }, 60);
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/update-check") {
      return sendJson(res, 200, await checkForUpdate());
    }
    if (req.method === "POST" && url.pathname === "/api/update-install") {
      const body = await readBody(req);
      return await handleUpdateInstall(req, res, body);
    }
    if (req.method === "GET" && url.pathname === "/api/window") {
      return serveWindowLink(req, res);
    }
    if (req.method === "POST" && url.pathname === "/api/keep-alive") {
      // A second start of the app is opening a new browser window on this server.
      handoffHoldUntil = Date.now() + 15000;
      if (windowShutdownTimer) { clearTimeout(windowShutdownTimer); windowShutdownTimer = null; }
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === "POST" && url.pathname === "/api/window-beat") {
      const body = await readBody(req);
      return windowBeat(req, res, body);
    }
    if (req.method === "POST" && url.pathname === "/api/window-closed") {
      const body = await readBody(req);
      return windowClosed(req, res, body);
    }
    if (req.method === "GET" && url.pathname === "/api/start-folders") {
      // Folders from the command line or from a "Send to" call. Given only once.
      const folders = QUEUED_FOLDERS.splice(0, QUEUED_FOLDERS.length);
      return sendJson(res, 200, { ok: true, folders });
    }
    if (req.method === "POST" && url.pathname === "/api/queue-folders") {
      const body = await readBody(req);
      const added = [];
      for (const f of Array.isArray(body.folders) ? body.folders : []) {
        try {
          const abs = path.resolve(String(f));
          if (fs.statSync(abs).isDirectory() && !QUEUED_FOLDERS.includes(abs) && !added.includes(abs)) added.push(abs);
        } catch { /* skip */ }
      }
      QUEUED_FOLDERS.push(...added);
      return sendJson(res, 200, { ok: true, added: added.length });
    }
    if (req.method === "POST" && url.pathname === "/api/resolve-folders") {
      const body = await readBody(req);
      const names = (Array.isArray(body.names) ? body.names : []).map((n) => String(n || "").trim()).filter(Boolean);
      if (!names.length) return sendJson(res, 400, { error: "No folder names." });
      const known = Array.isArray(body.folders) ? body.folders : [];
      return sendJson(res, 200, { ok: true, results: resolveFoldersByName(names, known) });
    }
    if ((req.method === "GET" || req.method === "HEAD") && url.pathname === "/api/media") {
      return serveMedia(req, res, url.searchParams.get("path") || "");
    }
    if (req.method === "GET" && url.pathname === "/api/browse") {
      return sendJson(res, 200, browse(url.searchParams.get("path") || "", { files: url.searchParams.get("file") === "1", ext: url.searchParams.get("ext") || ".json" }));
    }
    if (req.method === "GET" && url.pathname === "/api/last-scan") {
      const st = ensureLastScanLoaded();
      if (!st) return sendJson(res, 200, { ok: true, scan: null });
      // The removed-file stash stays on the server: the page does not use it.
      const { removed, ...scan } = st;
      return sendJson(res, 200, { ok: true, scan });
    }
    if (req.method === "GET" && url.pathname === "/api/schedules") {
      return sendJson(res, 200, { ok: true, schedules: loadSchedules(), background: BACKGROUND });
    }
    if (req.method === "POST" && url.pathname === "/api/schedules") {
      const body = await readBody(req);
      const old = loadSchedules();
      const oldById = new Map(old.map((x) => [x.id, x]));
      const list = (Array.isArray(body.schedules) ? body.schedules : []).filter((x) => x && typeof x === "object" && x.id).map((x) => {
        const prev = oldById.get(x.id);
        if (prev && (Number(prev.lastRunAt) || 0) > (Number(x.lastRunAt) || 0)) return { ...x, lastRunAt: prev.lastRunAt, lastRunId: prev.lastRunId || x.lastRunId };
        return x;
      });
      saveSchedules(list);
      return sendJson(res, 200, { ok: true, schedules: loadSchedules() });
    }
    if (req.method === "GET" && url.pathname === "/api/scheduled-runs") {
      return sendJson(res, 200, { ok: true, runs: loadScheduledRuns().slice(0, SCHEDULED_RUNS_MAX) });
    }
    if (req.method === "POST" && url.pathname === "/api/corrupt-scan") {
      const body = await readBody(req);
      return await handleCorruptScan(req, res, body);
    }
    if (req.method === "POST" && url.pathname === "/api/similar-check") {
      const body = await readBody(req);
      return await handleSimilarCheck(req, res, body);
    }
    if (req.method === "POST" && url.pathname === "/api/scan") {
      const body = await readBody(req);
      return await handleScan(req, res, body);
    }
    if (req.method === "POST" && url.pathname === "/api/merge") {
      const body = await readBody(req);
      return await handleMergeStream(req, res, body);
    }
    if (req.method === "POST" && url.pathname === "/api/action") {
      const body = await readBody(req);
      return await handleAction(req, res, body);
    }
    if (req.method === "GET") return serveStatic(req, res, url.pathname);
    res.writeHead(405);
    res.end();
  } catch (err) {
    if (!res.headersSent) sendJson(res, 500, { error: err.message });
    else if (!res.writableEnded) res.end();
  }
});

function localHost() {
  return HOST === "0.0.0.0" || HOST === "::" ? "127.0.0.1" : HOST;
}

// ------------------------------------------------------------------ self-check

// The port the server listens on (it can be higher than BASE_PORT when that one is in use).
let LISTEN_PORT = BASE_PORT;

// Try to write and delete a small file in a folder. Shows a clear message on failure.
function checkWritable(name, dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, ".write-test-" + process.pid + "-" + Date.now());
    fs.writeFileSync(file, "write test");
    fs.unlinkSync(file);
    return { state: "ok", detail: `Can write in ${dir}` };
  } catch (err) {
    return { state: "fail", detail: `Cannot write in ${dir}: ${err.message}` };
  }
}

// Run a small scan, quarantine and restore on test files in a temp folder.
// Nothing in the user's folders, logs, cache or saved scans is touched.
async function checkScanQuarantineRestore() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "deduper-self-check-"));
  try {
    const src = path.join(root, "files");
    const qdir = path.join(root, "quarantine");
    const testLog = path.join(root, "test-log.csv");
    fs.mkdirSync(src, { recursive: true });
    fs.writeFileSync(path.join(src, "a.txt"), "same bytes for the self-check\n");
    fs.writeFileSync(path.join(src, "b.txt"), "same bytes for the self-check\n");
    fs.writeFileSync(path.join(src, "c.txt"), "other bytes for the self-check\n");
    const walked = walkFiles([src], { includeSubfolders: true });
    if (walked.files.length !== 3) throw new Error("Expected 3 test files, found " + walked.files.length + ".");
    const byHash = new Map();
    for (const f of walked.files) {
      const h = await hashFile(f.path, false);
      if (!byHash.has(h)) byHash.set(h, []);
      byHash.get(h).push(f.path);
    }
    const dup = [...byHash.values()].find((list) => list.length === 2);
    if (!dup) throw new Error("The two equal test files were not found as duplicates.");
    const extra = dup.sort()[0];
    const q = await quarantineFiles([extra], qdir, testLog);
    if (q.moved !== 1) throw new Error("Quarantine failed: " + ((q.results[0] && q.results[0].error) || "unknown error") + ".");
    if (fs.existsSync(extra)) throw new Error("The file is still in its folder after quarantine.");
    const listed = listQuarantine(qdir, testLog);
    if (!listed.exists || listed.files.length !== 1) throw new Error("The quarantined file is not in the quarantine folder.");
    const r = await restoreQuarantine(qdir, listed.files.map((f) => f.path), testLog);
    if (r.restored !== 1) throw new Error("Restore failed: " + ((r.results[0] && r.results[0].note) || "unknown error") + ".");
    if (!fs.existsSync(extra)) throw new Error("The file did not go back to its old folder.");
    return { state: "ok", detail: "Found two equal test files in a temp folder, moved one to quarantine and restored it. Nothing in your folders changed." };
  } catch (err) {
    return { state: "fail", detail: "The scan, quarantine and restore test failed: " + ((err && err.message) || err) };
  } finally {
    try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

// Checks that the app can work on this computer. Each check has a name, a
// state ("ok", "warn" or "fail") and a short detail message.
async function runSelfCheck() {
  const checks = [];

  // 1. Port: the app answers on this port on 127.0.0.1 in this computer.
  checks.push({
    id: "port",
    name: "Port",
    ...(server.listening
      ? { state: "ok", detail: `The app answers on http://localhost:${LISTEN_PORT} (127.0.0.1, this computer only).` + (LISTEN_PORT !== BASE_PORT ? ` Port ${BASE_PORT} was in use, so the app took the next free port.` : "") }
      : { state: "fail", detail: `The server is not listening on port ${LISTEN_PORT}. Close the app and start it again.` }),
  });

  // 2. App window: which browser shows the app, and whether it opened its own window.
  const exe = findAppBrowser();
  const browserName = !exe ? "" : /msedge/i.test(exe) ? "Microsoft Edge" : /chrome/i.test(exe) ? "Google Chrome" : /brave/i.test(exe) ? "Brave" : path.basename(exe);
  if (!OPEN_BROWSER) {
    checks.push({ id: "window", name: "App window", state: "warn", detail: "This app did not open its own window (started by hand or with --no-open). Start DuplicateFileFinder.exe to get the app window." });
  } else if (exe) {
    checks.push({ id: "window", name: "App window", state: "ok", detail: `App window mode is on. ${browserName} shows the app in its own window. Open app windows now: ${windowClients}.` });
  } else {
    checks.push({ id: "window", name: "App window", state: "warn", detail: "No Microsoft Edge, Google Chrome or Brave was found. The app opens in the normal browser instead. Install one of these browsers to get the app window." });
  }

  // 3. Recycle Bin: Windows PowerShell and its Recycle Bin script.
  const bin = await checkRecycleBin();
  checks.push({ id: "recycle", name: "Recycle Bin", state: bin.state, detail: bin.detail });

  // 4. Write access to the logs folder and the cache folder.
  checks.push({ id: "logs", name: "Logs folder", ...checkWritable("logs", path.dirname(LOG_FILE)) });
  checks.push({ id: "cache", name: "Cache folder", ...checkWritable("cache", CACHE_DIR) });

  // 5. Scan, quarantine and restore a small test set in a temp folder.
  checks.push({ id: "self-test", name: "Scan, quarantine and restore", ...(await checkScanQuarantineRestore()) });

  return checks;
}

// ------------------------------------------------------------------ stop with the app window

// Each open app page holds one long connection to /api/window. When the last
// one closes (the user closed the app window), the server stops by itself, so
// the black window closes too. This is on only when the app opened a window
// itself (the .exe, or --open). A short delay lets a page reload reconnect.
let windowClients = 0;
let windowShutdownTimer = null;
let shuttingDown = false;
// Window connections that sent a heartbeat in the last few seconds. A browser
// (or a middle box) can close the long link during a reload or a sleep; the
// heartbeat tells the server the window is still open, so it does not stop.
const liveWindowIds = new Map();
// The page sends a beat every few seconds. Hidden browser tabs and sleep can
// slow these timers, so a missing beat alone must not stop the app quickly.
const WINDOW_BEAT_TIMEOUT_MS = 5 * 60 * 1000;
const WINDOW_BEAT_INTERVAL_MS = 5000;
let windowWatchTimer = null;
let handoffHoldUntil = 0;
// True when the page said its window is closing. False means the window went
// quiet without closing (a missed heartbeat).
let windowCloseHeard = false;

function liveWindowCount() {
  const now = Date.now();
  for (const [id, at] of liveWindowIds) {
    if (now - at > WINDOW_BEAT_TIMEOUT_MS) liveWindowIds.delete(id);
  }
  return liveWindowIds.size;
}

function scheduleWindowShutdown() {
  if (backgroundModeOn() || !OPEN_BROWSER || shuttingDown || windowClients > 0) return;
  if (!windowWatchTimer) windowWatchTimer = setInterval(checkWindowGone, WINDOW_BEAT_INTERVAL_MS);
  checkWindowGone();
}

function checkWindowGone() {
  if (shuttingDown) return;
  // Background schedule mode: the app stays alive with no window open.
  if (backgroundModeOn()) return;
  // A live long connection from the page means the app window is still open.
  if (windowClients > 0) return;
  if (liveWindowCount() > 0) return;
  if (windowShutdownTimer) return;
  const holdLeft = handoffHoldUntil - Date.now();
  if (holdLeft > 0) {
    // A second start of the app just sent us its window. Give the browser time to connect.
    windowShutdownTimer = setTimeout(() => { windowShutdownTimer = null; checkWindowGone(); }, holdLeft + 100);
    return;
  }
  windowShutdownTimer = setTimeout(stopAfterWindowClosed, 2500);
}

function stopAfterWindowClosed() {
  windowShutdownTimer = null;
  if (shuttingDown) return;
  if (liveWindowCount() > 0) return;
  // A merge or sort that is running stops first (its page is gone, so it stops).
  if (activeMerge) { windowShutdownTimer = setTimeout(stopAfterWindowClosed, 400); return; }
  shuttingDown = true;
  logServerStop(windowCloseHeard ? "window closed" : "missed heartbeat");
  console.log("App window closed. Duplicate File Finder stops.");
  try { server.close(); } catch { /* ignore */ }
  // Give the last cache writes a moment to finish.
  setTimeout(() => process.exit(0), 400);
}

function serveWindowLink(req, res) {
  res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", "Connection": "keep-alive" });
  try { res.write(": connected\n\n"); } catch { /* ignore */ }
  windowClients++;
  windowCloseHeard = false;
  if (windowShutdownTimer) { clearTimeout(windowShutdownTimer); windowShutdownTimer = null; }
  // A comment line now and then keeps the connection open through a sleep.
  const keep = setInterval(() => { try { res.write(": keep\n\n"); } catch { /* ignore */ } }, 25000);
  const done = () => {
    clearInterval(keep);
    windowClients = Math.max(0, windowClients - 1);
    scheduleWindowShutdown();
  };
  req.on("close", done);
  res.on("error", () => {});
}

// One page says "I am still open" every few seconds. If the long /api/window
// link did not drop when the page closed, the missing beats stop the server.
function windowBeat(req, res, body) {
  const id = String((body && body.id) || "").slice(0, 80);
  if (!id) return sendJson(res, 400, { error: "No window id." });
  if (OPEN_BROWSER) {
    liveWindowIds.set(id, Date.now());
    windowCloseHeard = false;
    liveWindowCount();
    if (windowShutdownTimer) { clearTimeout(windowShutdownTimer); windowShutdownTimer = null; }
    // Beats can arrive after the page's connection dropped: keep watching.
    if (!windowWatchTimer) windowWatchTimer = setInterval(checkWindowGone, WINDOW_BEAT_INTERVAL_MS);
  }
  return sendJson(res, 200, { ok: true });
}

// The page says "this window is closing now" (pagehide sendBeacon). When the
// connection is gone too, stop soon instead of waiting for the beats to end.
function windowClosed(req, res, body) {
  const id = String((body && body.id) || "").slice(0, 80);
  if (id) liveWindowIds.delete(id);
  const live = liveWindowCount();
  if (live === 0) windowCloseHeard = true;
  if (OPEN_BROWSER && windowClients === 0 && live === 0) scheduleWindowShutdown();
  return sendJson(res, 200, { ok: true });
}

// If another copy of the app is already running, give it the folders from the
// command line (or the "Send to" shortcut) and open its page. Do not start a
// second server.
async function handOffToRunningApp() {
  const base = `http://${localHost()}:`;
  for (let p = BASE_PORT; p <= BASE_PORT + 20; p++) {
    try {
      const ping = await fetch(base + p + "/api/ping", { signal: AbortSignal.timeout(400) });
      if (!ping.ok) continue;
      const info = await ping.json().catch(() => null);
      if (!info || info.app !== "duplicate-file-finder" || info.closing) continue;
      try {
        await fetch(base + p + "/api/keep-alive", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}", signal: AbortSignal.timeout(800) });
      } catch { /* the page connection will keep it alive */ }
      if (QUEUED_FOLDERS.length) {
        const r = await fetch(base + p + "/api/queue-folders", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ folders: QUEUED_FOLDERS }),
          signal: AbortSignal.timeout(1500),
        });
        if (!r.ok) continue;
      }
      const url = `http://localhost:${p}/?folders=1`;
      console.log("Duplicate File Finder is already running at http://localhost:" + p);
      if (QUEUED_FOLDERS.length) console.log(`Sent ${QUEUED_FOLDERS.length} folder(s) to the running app.`);
      if (OPEN_BROWSER) openWebPage(url, true);
      return true;
    } catch { /* no app on this port */ }
  }
  return false;
}

async function main() {
  if (await handOffToRunningApp()) return;
  let port = BASE_PORT;
  let attempts = 0;
  server.on("error", (err) => {
    if (err.code === "EADDRINUSE" && attempts < 20) {
      attempts++;
      port++;
      server.listen(port, HOST);
    } else {
      console.error("Server error:", err.message);
      logServerStop("crash");
      process.exit(1);
    }
  });
  server.on("listening", () => {
    serverStarted = true;
    LISTEN_PORT = port;
    const url = `http://localhost:${port}`;
    console.log("Duplicate File Finder is running at " + url);
    console.log("Press Ctrl+C to stop.");
    if (backgroundModeOn()) console.log("Background mode: scheduled scans run with no app window.");
    startServerSchedules();
    if (OPEN_BROWSER) openWebPage(url, true);
  });
  server.listen(port, HOST);
}
const ERROR_LOG_FILE = path.join(path.dirname(LOG_FILE), "error.log");
let serverStarted = false;
let serverStopLogged = false;

function appendErrorLog(line) {
  try {
    fs.mkdirSync(path.dirname(ERROR_LOG_FILE), { recursive: true });
    fs.appendFileSync(ERROR_LOG_FILE, `${line}\n`);
  } catch { /* ignore */ }
}

// One line for each server stop, with the time and the reason.
function logServerStop(reason) {
  if (serverStopLogged) return;
  serverStopLogged = true;
  appendErrorLog(`[${new Date().toISOString()}] Server stopped: ${reason}`);
}

// An unexpected error is written to logs/error.log, so the app stays open and the
// user can report what went wrong.
function logServerError(kind, err) {
  appendErrorLog(`[${new Date().toISOString()}] ${kind}: ${err && err.stack ? err.stack : err}`);
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]) {
  try {
    process.on(signal, () => {
      logServerStop(`shutdown signal (${signal})`);
      process.exit(0);
    });
  } catch { /* signal is not supported on this system */ }
}
process.on("exit", (code) => {
  if (!serverStarted || serverStopLogged) return;
  logServerStop(code === 0 ? "shutdown signal" : "crash");
});
process.on("uncaughtException", (err) => { logServerError("uncaughtException", err); });
process.on("unhandledRejection", (err) => { logServerError("unhandledRejection", err); });

main();
