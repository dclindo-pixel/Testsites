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
import { analyzeFile, categoryOf, typeLabel, qualityText, formatDuration, formatSize, resolutionInfo, TYPE_LABELS } from "./lib/metadata.mjs";
import { walkFiles, hashFile, quarantineFiles, deleteFiles, recycleFiles, recycleBinAvailable, mergeFolders, findEmptyDirs, removeEmptyDirs, planUndo, applyUndo, listQuarantine, restoreQuarantine, deleteQuarantine } from "./lib/actions.mjs";
import { writeReport } from "./lib/report.mjs";
import { loadHashCache, saveHashCache, hashCacheMatches } from "./lib/store.mjs";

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
const LAST_SCAN_FILE = path.join(CACHE_DIR, "last-scan.json");
const LAST_SCAN_VERSION = 1;
const BASE_PORT = Number(process.env.DEDUPER_PORT || 8765);
const HOST = process.env.DEDUPER_HOST || "127.0.0.1";
// The .exe opens the browser by default (pass --no-open to stop that).
const OPEN_BROWSER = process.argv.includes("--open") || (!!EMBEDDED && !process.argv.includes("--no-open"));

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
    res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store" });
    res.end(EMBEDDED[relPath]);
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

function browse(rawPath) {
  const places = listPlaces();
  let dir = rawPath && String(rawPath).trim() ? path.resolve(String(rawPath).trim().replace(/^"|"$/g, "")) : (process.platform === "win32" ? places[0]?.path || os.homedir() : os.homedir());
  if (rawPath && !fs.existsSync(dir)) {
    return { error: "Folder not found: " + dir, path: path.dirname(dir), parent: path.dirname(dir) !== path.dirname(path.dirname(dir)) ? path.dirname(path.dirname(dir)) : null, dirs: [], places };
  }
  let dirs = [];
  try {
    dirs = fs.readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => ({ name: d.name, path: path.join(dir, d.name) }))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  } catch (err) {
    return { error: "Cannot read folder: " + err.message, path: dir, parent: path.dirname(dir), dirs: [], places };
  }
  const parent = path.dirname(dir) !== dir ? path.dirname(dir) : null;
  return { path: dir, parent, dirs, places };
}

// ------------------------------------------------------------------ last scan result

// Result of the last finished scan. Kept in memory and in last-scan.json, so it
// is still there after a page reload or an app restart.
let lastScanState = null;
let lastScanLoaded = false;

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
  const st = ensureLastScanLoaded();
  if (!st) return Promise.resolve();
  stashRemovedScanPaths(st, gone);
  st.files = (st.files || []).filter((f) => !gone.has(f.id));
  st.groups = (st.groups || []).map((g) => ({ ...g, paths: (g.paths || []).filter((p) => !gone.has(p)) })).filter((g) => g.paths.length > 1);
  st.nearGroups = (st.nearGroups || []).map((g) => ({ ...g, paths: (g.paths || []).filter((p) => !gone.has(p)) })).filter((g) => g.paths.length > 1);
  refreshLastScanSummary(st);
  return writeLastScan();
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

function buildMeta(f) {
  const info = analyzeFile(f.path, f.ext, f.size);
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
  // Groups with the most versions and the longest length first.
  out.sort((a, b) => (b.paths.length - 1) * b.durationSec - (a.paths.length - 1) * a.durationSec);
  return out;
}

async function handleScan(req, res, body) {
  res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no" });
  const send = (obj) => { try { if (!res.writableEnded) res.write(JSON.stringify(obj) + "\n"); } catch { cancelled = true; } };
  let cancelled = false;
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
    const walked = walkFiles(valid, { includeSubfolders, allowed, exclude });
    const files = walked.files;
    send({ type: "progress", phase: "metadata", done: 0, total: files.length, text: `Reading details of ${files.length} files...` });

    let lastProgress = Date.now();
    const metas = [];
    for (let i = 0; i < files.length; i++) {
      if (cancelled) return;
      const meta = buildMeta(files[i]);
      metas.push(meta);
      send({ type: "file", file: meta });
      if (i % 5 === 0 || Date.now() - lastProgress > 120) {
        send({ type: "progress", phase: "metadata", done: i + 1, total: files.length, current: files[i].name, text: `Reading details ${i + 1} of ${files.length}: ${files[i].name}` });
        lastProgress = Date.now();
        await new Promise((r) => setImmediate(r));
      }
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

    // Hashes are cached by path, size and modified time. A rescan reads only new
    // or changed files; unchanged files reuse their saved hash.
    const hashCache = loadHashCache(HASH_CACHE_FILE);
    let cacheHits = 0, cacheMisses = 0;
    const cacheEntryFor = (f) => {
      let e = hashCache[f.path];
      if (!hashCacheMatches(e, f.size, f.mtimeMs)) {
        e = { size: f.size, mtime: f.mtimeMs, quick: "", full: "", at: Date.now() };
        hashCache[f.path] = e;
      }
      e.at = Date.now();
      return e;
    };

    // Fast hash first, full hash only when the fast hash matches.
    const quickGroups = new Map();
    for (let i = 0; i < candidates.length; i++) {
      if (cancelled) return;
      const f = candidates[i];
      try {
        const entry = cacheEntryFor(f);
        let q = entry.quick;
        if (q) cacheHits++;
        else { q = await hashFile(f.path, true); entry.quick = q; cacheMisses++; }
        if (!quickGroups.has(f.size + ":" + q)) quickGroups.set(f.size + ":" + q, []);
        quickGroups.get(f.size + ":" + q).push(f);
      } catch { /* unreadable file: skip */ delete hashCache[f.path]; }
      if (i % 3 === 0) {
        send({ type: "progress", phase: "hashing", done: i + 1, total: candidates.length, current: f.name, text: `Fast check ${i + 1} of ${candidates.length}: ${f.name}` });
        await new Promise((r) => setImmediate(r));
      }
    }

    const needFull = [];
    for (const list of quickGroups.values()) if (list.length > 1) needFull.push(...list);

    const fullGroups = new Map();
    for (let i = 0; i < needFull.length; i++) {
      if (cancelled) return;
      const f = needFull[i];
      try {
        const entry = cacheEntryFor(f);
        let h = entry.full;
        if (h) cacheHits++;
        else { h = await hashFile(f.path, false); entry.full = h; cacheMisses++; }
        if (!fullGroups.has(h)) fullGroups.set(h, []);
        fullGroups.get(h).push(f);
        // Send a group as soon as two copies have the same full hash, and again
        // when another copy joins it. The page replaces the group with the same id.
        const gl = fullGroups.get(h);
        if (gl.length >= 2) {
          send({ type: "group", group: { id: h, size: gl[0].size, category: gl[0].category, paths: gl.map((x) => x.path).sort() } });
        }
      } catch { delete hashCache[f.path]; }
      send({ type: "progress", phase: "hashing", done: i + 1, total: needFull.length, current: f.name, text: `Full check ${i + 1} of ${needFull.length}: ${f.name}` });
      await new Promise((r) => setImmediate(r));
    }

    const groups = [];
    let extraCopies = 0;
    let wastedBytes = 0;
    for (const [hash, list] of fullGroups) {
      if (list.length < 2) continue;
      groups.push({ id: hash, size: list[0].size, category: list[0].category, paths: list.map((f) => f.path).sort() });
      extraCopies += list.length - 1;
      wastedBytes += list[0].size * (list.length - 1);
    }
    groups.sort((a, b) => b.size * (b.paths.length - 1) - a.size * (a.paths.length - 1));

    for (const g of groups) send({ type: "group", group: g });

    const exactHashByPath = new Map();
    for (const [hash, list] of fullGroups) for (const f of list) exactHashByPath.set(f.path, hash);
    const nearGroups = buildNearGroups(metas, exactHashByPath);
    for (const g of nearGroups) send({ type: "near-group", group: g });

    const finished = Date.now();
    const summary = {
      files: files.length,
      groups: groups.length,
      extraCopies,
      wastedBytes,
      nearGroups: nearGroups.length,
      skippedEmpty: walked.skippedEmpty,
      hashCacheHits: cacheHits,
      hashCacheMisses: cacheMisses,
      elapsedMs: finished - started,
      startedAt: new Date(started).toISOString(),
      finishedAt: new Date(finished).toISOString(),
    };
    // Save this result, so it is still here after a reload or an app restart.
    lastScanState = {
      version: LAST_SCAN_VERSION,
      folders: valid,
      summary,
      files: metas,
      groups,
      nearGroups,
    };
    lastScanLoaded = true;
    await Promise.all([saveHashCache(HASH_CACHE_FILE, hashCache), writeLastScan()]);
    send({ type: "done", summary });
  } catch (err) {
    send({ type: "error", message: err.message });
  } finally {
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
  try {
    if (action === "quarantine") {
      const paths = Array.isArray(body.paths) ? body.paths : [];
      const quarantineDir = path.resolve(String(body.quarantineDir || "").trim() || path.join(os.homedir(), "_quarantine"));
      if (!paths.length) return sendJson(res, 400, { error: "No files selected." });
      for (const p of paths) {
        if (!fs.existsSync(p)) return sendJson(res, 400, { error: "File not found: " + p });
      }
      const result = await quarantineFiles(paths, quarantineDir, LOG_FILE);
      await pruneLastScan(result.results.filter((r) => r.ok).map((r) => r.path));
      return sendJson(res, 200, ok({ ...result, quarantineDir }));
    }
    if (action === "delete") {
      const paths = Array.isArray(body.paths) ? body.paths : [];
      if (!paths.length) return sendJson(res, 400, { error: "No files selected." });
      for (const p of paths) {
        if (!fs.existsSync(p)) return sendJson(res, 400, { error: "File not found: " + p });
      }
      const result = await deleteFiles(paths, LOG_FILE);
      await pruneLastScan(result.results.filter((r) => r.ok).map((r) => r.path));
      return sendJson(res, 200, ok(result));
    }
    if (action === "recycle") {
      if (!recycleBinAvailable()) return sendJson(res, 400, { error: "Send to the Recycle Bin works on Windows only." });
      const paths = Array.isArray(body.paths) ? body.paths : [];
      if (!paths.length) return sendJson(res, 400, { error: "No files selected." });
      for (const p of paths) {
        if (!fs.existsSync(p)) return sendJson(res, 400, { error: "File not found: " + p });
      }
      const result = await recycleFiles(paths, LOG_FILE);
      await pruneLastScan(result.results.filter((r) => r.ok).map((r) => r.path));
      return sendJson(res, 200, ok(result));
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
    if (action === "quarantine-empty") {
      const folder = String(body.folder || "").trim();
      const paths = Array.isArray(body.paths) ? body.paths : [];
      if (!folder) return sendJson(res, 400, { error: "Choose a quarantine folder." });
      if (!paths.length) return sendJson(res, 400, { error: "No files selected." });
      const result = await deleteQuarantine(folder, paths, LOG_FILE);
      return sendJson(res, 200, ok(result));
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
    if (action === "undo-preview") {
      return sendJson(res, 200, { ok: true, plan: planUndo(LOG_FILE) });
    }
    if (action === "undo") {
      const result = await applyUndo(LOG_FILE);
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

// ------------------------------------------------------------------ server

const server = http.createServer(async (req, res) => {
  // A page that closes or reloads in the middle of a request must not stop the app.
  req.on("error", () => {});
  res.on("error", () => {});
  try {
    const url = new URL(req.url, "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/api/ping") {
      return sendJson(res, 200, { ok: true, app: "duplicate-file-finder", platform: process.platform, recycleBin: recycleBinAvailable() });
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
      return sendJson(res, 200, browse(url.searchParams.get("path") || ""));
    }
    if (req.method === "GET" && url.pathname === "/api/last-scan") {
      const st = ensureLastScanLoaded();
      if (!st) return sendJson(res, 200, { ok: true, scan: null });
      // The removed-file stash stays on the server: the page does not use it.
      const { removed, ...scan } = st;
      return sendJson(res, 200, { ok: true, scan });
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
      if (!info || info.app !== "duplicate-file-finder") continue;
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
      process.exit(1);
    }
  });
  server.on("listening", () => {
    const url = `http://localhost:${port}`;
    console.log("Duplicate File Finder is running at " + url);
    console.log("Press Ctrl+C to stop.");
    if (OPEN_BROWSER) openWebPage(url, true);
  });
  server.listen(port, HOST);
}
// An unexpected error is written to logs/error.log, so the app stays open and the
// user can report what went wrong.
function logServerError(kind, err) {
  try {
    const dir = path.dirname(LOG_FILE);
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, "error.log"), `[${new Date().toISOString()}] ${kind}: ${err && err.stack ? err.stack : err}\n`);
  } catch { /* ignore */ }
}
process.on("uncaughtException", (err) => { logServerError("uncaughtException", err); });
process.on("unhandledRejection", (err) => { logServerError("unhandledRejection", err); });

main();
