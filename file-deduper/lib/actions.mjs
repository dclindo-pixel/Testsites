// File actions: hash, walk folders, move/copy, quarantine, delete, merge.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { categoryOf } from "./metadata.mjs";

const SKIP_DIRS = new Set(["_quarantine", ".git", "node_modules", "$RECYCLE.BIN", "System Volume Information"]);

// User exclusions: name patterns with * (any text) and ? (one character).
// Matching does not care about upper or lower case.
export function compileNamePatterns(list) {
  return (Array.isArray(list) ? list : [])
    .map((s) => String(s === undefined || s === null ? "" : s).trim())
    .filter(Boolean)
    .map((p) => {
      const body = p.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
      try { return new RegExp("^" + body + "$", "i"); } catch { return null; }
    })
    .filter(Boolean);
}

/** Find files under folders. Returns [{path, name, ext, category, size, mtimeMs, birthtimeMs}]. */
export function walkFiles(folders, { includeSubfolders = true, allowed = null, exclude = null } = {}) {
  const exDirs = compileNamePatterns(exclude && exclude.dirs);
  const exFiles = compileNamePatterns(exclude && exclude.files);
  const out = [];
  const seen = new Set();
  let skippedEmpty = 0;

  function visit(dir, recursive) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isSymbolicLink()) continue;
      if (ent.isDirectory()) {
        if (SKIP_DIRS.has(ent.name)) continue;
        if (exDirs.some((re) => re.test(ent.name))) continue;
        if (recursive) visit(full, true);
        continue;
      }
      if (!ent.isFile()) continue;
      if (exFiles.some((re) => re.test(ent.name))) continue;
      const ext = path.extname(ent.name);
      const category = categoryOf(ext);
      if (allowed && !allowed[category]) continue;
      if (seen.has(full)) continue;
      let st;
      try {
        st = fs.statSync(full);
      } catch {
        continue;
      }
      if (st.size === 0) {
        skippedEmpty++;
        continue;
      }
      seen.add(full);
      out.push({ path: full, name: ent.name, ext, category, size: st.size, mtimeMs: st.mtimeMs, birthtimeMs: st.birthtimeMs || st.ctimeMs });
    }
  }

  for (const folder of folders) visit(folder, includeSubfolders);
  return { files: out, skippedEmpty };
}

/** SHA-256 of the whole file, or a fast hash of size + start/middle/end. */
export async function hashFile(filePath, quick = false) {
  const h = crypto.createHash("sha256");
  const fh = await fs.promises.open(filePath, "r");
  try {
    const st = await fh.stat();
    h.update(String(st.size) + ":");
    if (quick) {
      const chunk = 256 * 1024;
      const positions = [0, Math.max(0, Math.floor(st.size / 2) - chunk / 2), Math.max(0, st.size - chunk)];
      const buf = Buffer.alloc(chunk);
      for (const pos of positions) {
        const { bytesRead } = await fh.read(buf, 0, chunk, pos);
        h.update(buf.subarray(0, bytesRead));
      }
    } else {
      const buf = Buffer.alloc(1024 * 1024);
      let pos = 0;
      while (true) {
        const { bytesRead } = await fh.read(buf, 0, buf.length, pos);
        if (!bytesRead) break;
        h.update(buf.subarray(0, bytesRead));
        pos += bytesRead;
      }
    }
  } finally {
    await fh.close();
  }
  return h.digest("hex");
}

export function uniqueDest(folder, name) {
  let dest = path.join(folder, name);
  if (!fs.existsSync(dest)) return dest;
  const base = path.basename(name, path.extname(name));
  const ext = path.extname(name);
  let i = 1;
  do {
    dest = path.join(folder, `${base} (${i})${ext}`);
    i++;
  } while (fs.existsSync(dest));
  return dest;
}

export async function moveFile(src, dest) {
  try {
    await fs.promises.rename(src, dest);
  } catch (err) {
    if (err.code !== "EXDEV") throw err;
    await fs.promises.copyFile(src, dest);
    await fs.promises.unlink(src);
  }
}

export function isInside(child, folder) {
  const rel = path.relative(path.resolve(folder), path.resolve(child));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function csvCell(v) {
  const s = v === undefined || v === null ? "" : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Append rows [time, action, from, to, note] to a CSV log. */
export function appendLog(logFile, rows) {
  if (!rows.length) return;
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const hasHeader = fs.existsSync(logFile) && fs.statSync(logFile).size > 0;
  let out = hasHeader ? "" : "Time,Action,From,To,Note\r\n";
  const now = new Date().toISOString();
  for (const r of rows) out += csvCell(now) + "," + r.map(csvCell).join(",") + "\r\n";
  fs.appendFileSync(logFile, out, "utf8");
}

// ------------------------------------------------------------------ quarantine / delete

export async function quarantineFiles(paths, quarantineDir, logFile) {
  fs.mkdirSync(quarantineDir, { recursive: true });
  const results = [];
  const logRows = [];
  let bytes = 0;
  for (const p of paths) {
    try {
      const st = fs.statSync(p);
      if (!st.isFile()) throw new Error("Not a file");
      const dest = uniqueDest(quarantineDir, path.basename(p));
      await moveFile(p, dest);
      // Set the quarantine time so the age of the entry is clear.
      const now = new Date();
      await fs.promises.utimes(dest, now, now).catch(() => {});
      bytes += st.size;
      results.push({ path: p, ok: true, dest });
      logRows.push(["QUARANTINE", p, dest, `${st.size} bytes`]);
    } catch (err) {
      results.push({ path: p, ok: false, error: err.message });
      logRows.push(["QUARANTINE-FAILED", p, "", err.message]);
    }
  }
  appendLog(logFile, logRows);
  return { results, moved: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, bytes };
}

export async function deleteFiles(paths, logFile) {
  const results = [];
  const logRows = [];
  let bytes = 0;
  for (const p of paths) {
    try {
      const st = fs.statSync(p);
      if (!st.isFile()) throw new Error("Not a file");
      await fs.promises.unlink(p);
      bytes += st.size;
      results.push({ path: p, ok: true });
      logRows.push(["DELETE", p, "", `${st.size} bytes`]);
    } catch (err) {
      results.push({ path: p, ok: false, error: err.message });
      logRows.push(["DELETE-FAILED", p, "", err.message]);
    }
  }
  appendLog(logFile, logRows);
  return { results, deleted: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, bytes };
}

// ------------------------------------------------------------------ quarantine manager

// Old path of every file in the app log that the app moved to quarantine.
function quarantineOrigins(logFile) {
  const origByDest = new Map();
  for (const r of readLogRows(logFile)) {
    if (r.action === "QUARANTINE" && r.from && r.to) origByDest.set(r.to, r.from);
  }
  return origByDest;
}

/** List the files in a quarantine folder, newest first, with their old paths. */
export function listQuarantine(folder, logFile) {
  const dir = path.resolve(folder);
  let stat = null;
  try { stat = fs.statSync(dir); } catch { stat = null; }
  if (!stat || !stat.isDirectory()) return { folder: dir, exists: false, files: [] };
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
  catch (err) { return { folder: dir, exists: true, files: [], error: "Cannot read folder: " + err.message }; }
  const origByDest = quarantineOrigins(logFile);
  const files = [];
  for (const ent of entries) {
    if (!ent.isFile()) continue;
    const full = path.join(dir, ent.name);
    let st;
    try { st = fs.statSync(full); } catch { continue; }
    const orig = origByDest.get(full) || null;
    files.push({ path: full, name: ent.name, size: st.size, modified: Math.round(st.mtimeMs), orig, origExists: !!(orig && fs.existsSync(orig)) });
  }
  files.sort((a, b) => b.modified - a.modified || a.name.localeCompare(b.name));
  return { folder: dir, exists: true, files };
}

// One file from the list, checked to be a file directly inside the quarantine folder.
function quarantinedFile(folder, rawPath) {
  const dir = path.resolve(folder);
  const full = path.resolve(String(rawPath));
  if (!isInside(full, dir) || path.dirname(full) !== dir) throw new Error("File is not in this quarantine folder.");
  const st = fs.statSync(full);
  if (!st.isFile()) throw new Error("Not a file");
  return { full, st };
}

/** Move quarantined files back to the folders they came from (old path from the app log). */
export async function restoreQuarantine(folder, paths, logFile) {
  const origByDest = quarantineOrigins(logFile);
  const results = [];
  const logRows = [];
  let restored = 0, skipped = 0, failed = 0, bytes = 0;
  for (const p of paths) {
    try {
      const { full, st } = quarantinedFile(folder, p);
      const to = origByDest.get(full);
      if (!to) {
        skipped++;
        results.push({ path: full, to: "", ok: false, skipped: true, note: "The app log has no old path for this file." });
        continue;
      }
      if (fs.existsSync(to)) {
        skipped++;
        results.push({ path: full, to, ok: false, skipped: true, note: "A file already exists at the old path (skipped)." });
        continue;
      }
      fs.mkdirSync(path.dirname(to), { recursive: true });
      await moveFile(full, to);
      restored++;
      bytes += st.size;
      results.push({ path: full, to, ok: true, note: "Restored" });
      logRows.push(["QUARANTINE-RESTORE", full, to, `${st.size} bytes`]);
    } catch (err) {
      failed++;
      results.push({ path: String(p), to: "", ok: false, error: err.message, note: err.message });
      logRows.push(["QUARANTINE-RESTORE-FAILED", String(p), "", err.message]);
    }
  }
  appendLog(logFile, logRows);
  return { results, restored, skipped, failed, bytes };
}

/** Delete quarantined files for good. */
export async function deleteQuarantine(folder, paths, logFile) {
  const results = [];
  const logRows = [];
  let deleted = 0, failed = 0, bytes = 0;
  for (const p of paths) {
    try {
      const { full, st } = quarantinedFile(folder, p);
      await fs.promises.unlink(full);
      deleted++;
      bytes += st.size;
      results.push({ path: full, ok: true });
      logRows.push(["QUARANTINE-DELETE", full, "", `${st.size} bytes`]);
    } catch (err) {
      failed++;
      results.push({ path: String(p), ok: false, error: err.message });
      logRows.push(["QUARANTINE-DELETE-FAILED", String(p), "", err.message]);
    }
  }
  appendLog(logFile, logRows);
  return { results, deleted, failed, bytes };
}

// ------------------------------------------------------------------ Recycle Bin (Windows)

/** True when this system can send files to the Recycle Bin (Windows only). */
export function recycleBinAvailable() {
  return process.platform === "win32";
}

// Windows PowerShell script: sends each listed file to the Recycle Bin with the
// built-in VisualBasic file tools (no other program needed). Prints "OK<TAB>n"
// or "ERR<TAB>n<TAB>message" for each line n of the list file.
const RECYCLE_PS = `param([Parameter(Mandatory=$true)][string]$ListFile)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName Microsoft.VisualBasic
$tab = [string][char]9
$lines = [System.IO.File]::ReadAllLines($ListFile, [System.Text.Encoding]::UTF8)
for ($i = 0; $i -lt $lines.Length; $i++) {
  $p = $lines[$i]
  try {
    if (-not [System.IO.File]::Exists($p)) { throw 'File not found' }
    [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p, [Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs, [Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin)
    Write-Output ('OK' + $tab + $i)
  } catch {
    $msg = [string]$_.Exception.Message
    $msg = $msg.Replace([string][char]13, ' ').Replace([string][char]10, ' ')
    Write-Output ('ERR' + $tab + $i + $tab + $msg)
  }
}
`;

function runRecycleScript(scriptPath, listPath) {
  return new Promise((resolve, reject) => {
    const ps = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", scriptPath, "-ListFile", listPath], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let out = "", errOut = "", done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      try { ps.kill(); } catch { /* ignore */ }
      reject(new Error("Windows did not answer in time. The Recycle Bin step needs more time."));
    }, 120000);
    ps.stdout.on("data", (d) => { out += d.toString("utf8"); });
    ps.stderr.on("data", (d) => { errOut += d.toString("utf8"); });
    ps.on("error", (err) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      reject(new Error("Cannot start Windows PowerShell: " + err.message));
    });
    ps.on("close", (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (!out.trim()) reject(new Error("Windows PowerShell failed: " + (errOut.trim() || "exit code " + code)));
      else resolve(out);
    });
  });
}

/** Send files to the Windows Recycle Bin. They can be restored from the Recycle Bin later. */
export async function recycleFiles(paths, logFile) {
  if (!recycleBinAvailable()) throw new Error("Send to the Recycle Bin works on Windows only.");
  const results = [];
  const logRows = [];
  let bytes = 0;
  const send = [];
  for (const p of paths) {
    try {
      if (/[\r\n]/.test(p)) throw new Error("The file path has a line break.");
      const st = fs.statSync(p);
      if (!st.isFile()) throw new Error("Not a file");
      send.push({ p, size: st.size });
    } catch (err) {
      results.push({ path: p, ok: false, error: err.message });
      logRows.push(["RECYCLE-FAILED", p, "", err.message]);
    }
  }
  if (send.length) {
    // PowerShell reads the paths from a UTF-8 list file, so spaces and special characters in names are safe.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "deduper-recycle-"));
    const scriptPath = path.join(dir, "recycle.ps1");
    const listPath = path.join(dir, "files.txt");
    fs.writeFileSync(scriptPath, RECYCLE_PS, "utf8");
    fs.writeFileSync(listPath, send.map((s) => s.p).join("\r\n"), "utf8");
    let out = null;
    try {
      out = await runRecycleScript(scriptPath, listPath);
    } catch (err) {
      for (const s of send) {
        results.push({ path: s.p, ok: false, error: err.message });
        logRows.push(["RECYCLE-FAILED", s.p, "", err.message]);
      }
    } finally {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
    if (out !== null) {
      const status = new Map();
      for (const line of out.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const parts = line.split("\t");
        const idx = Number(parts[1]);
        if (!Number.isInteger(idx) || idx < 0 || idx >= send.length) continue;
        status.set(idx, parts[0] === "OK" ? { ok: true } : { ok: false, error: parts.slice(2).join("\t") || "Could not move to the Recycle Bin." });
      }
      for (let i = 0; i < send.length; i++) {
        const s = send[i];
        const st = status.get(i) || { ok: false, error: "No answer from Windows for this file." };
        if (st.ok) {
          bytes += s.size;
          results.push({ path: s.p, ok: true });
          logRows.push(["RECYCLE", s.p, "Recycle Bin", `${s.size} bytes`]);
        } else {
          results.push({ path: s.p, ok: false, error: st.error });
          logRows.push(["RECYCLE-FAILED", s.p, "", st.error]);
        }
      }
    }
  }
  appendLog(logFile, logRows);
  return { results, recycled: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, bytes };
}

// ------------------------------------------------------------------ empty folders

/** True when the folder has no entries at all. */
function isLeafEmpty(dir) {
  try {
    return fs.readdirSync(dir).length === 0;
  } catch {
    return false;
  }
}

/**
 * Find folders that hold no files and no other folders.
 * Returns deepest folders first. Top folders in `folders` are never returned.
 * Folders named _quarantine, .git, node_modules and similar are treated as not empty.
 */
export function findEmptyDirs(folders, includeSubfolders = true, exclude = null) {
  const found = [];
  const exDirs = compileNamePatterns(exclude && exclude.dirs);

  function scan(dir, isRoot) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return false;
    }
    let empty = true;
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isSymbolicLink()) { empty = false; continue; }
      if (!ent.isDirectory()) { empty = false; continue; }
      if (SKIP_DIRS.has(ent.name)) { empty = false; continue; }
      if (exDirs.some((re) => re.test(ent.name))) { empty = false; continue; }
      if (!includeSubfolders) {
        if (isLeafEmpty(full)) found.push(full);
        else empty = false;
        continue;
      }
      if (scan(full, false)) found.push(full);
      else empty = false;
    }
    return empty;
  }

  for (const f of folders) {
    const abs = path.resolve(f);
    if (fs.existsSync(abs)) scan(abs, true);
  }
  return found;
}

/** Remove the listed folders. Each folder must be empty; non-empty folders are skipped. */
export async function removeEmptyDirs(paths, allowedRoots, logFile, exclude = null) {
  const roots = (allowedRoots || []).map((r) => path.resolve(r));
  const exDirs = compileNamePatterns(exclude && exclude.dirs);
  const seen = new Set();
  const results = [];
  const logRows = [];
  // Deepest paths first, so child folders go before their parent.
  const sorted = [...paths].map((p) => path.resolve(p)).sort((a, b) => b.length - a.length);
  for (const p of sorted) {
    if (seen.has(p)) continue;
    seen.add(p);
    try {
      if (roots.length && (!roots.some((r) => isInside(p, r)) || roots.includes(p))) throw new Error("Folder is outside the chosen folders");
      const st = fs.lstatSync(p);
      if (!st.isDirectory() || st.isSymbolicLink()) throw new Error("Not a folder");
      if (exDirs.some((re) => re.test(path.basename(p)))) throw new Error("Folder is excluded by your exclusion list");
      if (fs.readdirSync(p).length > 0) throw new Error("Folder is not empty");
      fs.rmdirSync(p);
      results.push({ path: p, ok: true });
      logRows.push(["REMOVE-EMPTY-DIR", p, "", "folder removed"]);
    } catch (err) {
      results.push({ path: p, ok: false, error: err.message });
      logRows.push(["REMOVE-EMPTY-DIR-FAILED", p, "", err.message]);
    }
  }
  appendLog(logFile, logRows);
  return { results, removed: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length };
}

// ------------------------------------------------------------------ merge folders

/** Folder name inside the target folder for each file type (sort-by-type mode). */
export const CATEGORY_FOLDERS = {
  video: "Video",
  audio: "Music",
  document: "Documents",
  image: "Images",
  archive: "Archives",
  other: "Other",
};

const STOP_MESSAGE = "stopped-by-user";

/** Copy one file in chunks and report bytes written. Stop destroys the streams and removes the part file. */
async function copyWithProgress(src, dest, onBytes, shouldStop) {
  const rs = fs.createReadStream(src);
  const ws = fs.createWriteStream(dest);
  try {
    await new Promise((resolve, reject) => {
      let finished = false;
      const fail = (err) => {
        if (finished) return;
        finished = true;
        rs.destroy();
        ws.destroy();
        reject(err);
      };
      rs.on("data", (chunk) => {
        if (shouldStop && shouldStop()) { fail(new Error(STOP_MESSAGE)); return; }
        if (onBytes) onBytes(chunk.length);
      });
      rs.on("error", fail);
      ws.on("error", fail);
      ws.on("finish", () => { if (finished) return; finished = true; resolve(); });
      rs.pipe(ws);
    });
  } catch (err) {
    rs.destroy();
    ws.destroy();
    // Remove the part-created destination file so no broken copy stays behind.
    try { fs.unlinkSync(dest); } catch { /* ignore */ }
    throw err;
  }
}

/**
 * Move (or copy) all files from the source folders into one target folder.
 * Exact duplicates are skipped. Returns a report.
 * With byType = true, files go into one folder per file type inside the target:
 * Video, Music, Documents, Images, Archives, Other.
 * With dryRun = true, nothing is created, moved, copied or logged; the returned
 * report is only the plan (same counts and folders as a real run would make).
 * onProgress gets {done, total, current, bytesDone, bytesTotal}. shouldStop stops
 * the run before the next file, or during a copy (the part file is removed).
 */
export async function mergeFolders({ sources, target, mode = "move", includeSubfolders = true, types = null, byType = false, dryRun = false, exclude = null, logFile, onProgress, shouldStop, onMoved }) {
  const t0 = Date.now();
  const targetDir = path.resolve(target);
  if (!dryRun) fs.mkdirSync(targetDir, { recursive: true });

  const allowed = types
    ? { video: !!types.video, audio: !!types.audio, document: !!types.document, image: !!types.image, archive: !!types.archive, other: !!types.other }
    : null;

  // Index what is already in the target folder, by size.
  const bySize = new Map();
  let existingCount = 0;
  // hashPath is where the bytes to compare are read from. In a dry run a planned
  // destination does not exist yet, so the bytes are read from the source file.
  const indexFile = (p, size, hashPath = p) => {
    let list = bySize.get(size);
    if (!list) bySize.set(size, (list = []));
    list.push({ path: p, size, quick: null, full: null, hashPath });
    existingCount++;
  };
  for (const f of walkFiles([targetDir], { includeSubfolders: true, exclude }).files) indexFile(f.path, f.size);

  const srcDirs = [];
  const notes = [];
  for (const s of sources) {
    const abs = path.resolve(s);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) { notes.push(`Source not found, skipped: ${abs}`); continue; }
    if (isInside(abs, targetDir)) { notes.push(`Source is inside the target, skipped: ${abs}`); continue; }
    if (isInside(targetDir, abs)) { notes.push(`Target is inside this source, skipped: ${abs}`); continue; }
    srcDirs.push(abs);
  }

  const { files } = walkFiles(srcDirs, { includeSubfolders, allowed, exclude });
  files.sort((a, b) => a.path.localeCompare(b.path));

  const report = {
    startedAt: new Date(t0).toISOString(), target: targetDir, mode, byType, dryRun, merged: 0, skipped: 0, errors: 0, bytes: 0,
    byCategory: { video: 0, audio: 0, document: 0, image: 0, archive: 0, other: 0 },
    folders: [],
    details: [], notes, logPath: path.join(targetDir, byType ? "sort_log.csv" : "merge_log.csv"), total: files.length,
    stopped: false, bytesDone: 0, bytesTotal: files.reduce((s, f) => s + f.size, 0),
  };
  // One entry per destination folder: folder label (for sort), full path, counts.
  const folderPlan = new Map();
  const addToPlan = (destDir, size) => {
    let entry = folderPlan.get(destDir);
    if (!entry) folderPlan.set(destDir, (entry = { folder: byType ? path.basename(destDir) : "", path: destDir, files: 0, bytes: 0 }));
    entry.files++;
    entry.bytes += size;
  };
  const plannedDest = new Set();
  // Name clash check that also counts the names planned earlier in a dry run.
  const pickDest = (folder, name) => {
    if (!dryRun) return uniqueDest(folder, name);
    const base = path.basename(name, path.extname(name));
    const ext = path.extname(name);
    let dest = path.join(folder, name);
    let i = 1;
    while (fs.existsSync(dest) || plannedDest.has(dest)) {
      dest = path.join(folder, `${base} (${i})${ext}`);
      i++;
    }
    plannedDest.add(dest);
    return dest;
  };
  const logRows = [];
  const shared = { full: new Map() };
  const fullHashOf = async (p) => {
    if (shared.full.has(p)) return shared.full.get(p);
    const h = await hashFile(p, false);
    shared.full.set(p, h);
    return h;
  };

  let done = 0;
  let bytesDone = 0;
  let currentPath = "";
  let lastEmit = 0;
  const emitProgress = (force) => {
    if (!onProgress) return;
    const now = Date.now();
    if (!force && now - lastEmit < 80) return;
    lastEmit = now;
    onProgress({ done, total: files.length, current: currentPath, bytesDone, bytesTotal: report.bytesTotal });
  };
  emitProgress(true);
  for (const f of files) {
    if (shouldStop && shouldStop()) { report.stopped = true; break; }
    done++;
    currentPath = f.path;
    const fileStartBytes = bytesDone;
    emitProgress(true);
    try {
      let dupOf = null;
      const candidates = bySize.get(f.size) || [];
      if (candidates.length) {
        const q = await hashFile(f.path, true);
        for (const cand of candidates) {
          if (cand.path === f.path) continue;
          if (!fs.existsSync(cand.hashPath)) continue;
          if (cand.quick === null) cand.quick = await hashFile(cand.hashPath, true);
          if (cand.quick !== q) continue;
          const full = await fullHashOf(f.path);
          if (!cand.full) cand.full = await fullHashOf(cand.hashPath);
          if (cand.full === full) { dupOf = cand; break; }
        }
      }

      if (dupOf) {
        report.skipped++;
        report.details.push({ action: "SKIP", from: f.path, to: "", note: `same content as ${dupOf.path}` });
        logRows.push(["SKIP-DUPLICATE", f.path, dupOf.path, `${f.size} bytes`]);
        bytesDone = fileStartBytes + f.size;
        emitProgress(true);
        continue;
      }

      const destDir = byType ? path.join(targetDir, CATEGORY_FOLDERS[f.category] || "Other") : targetDir;
      if (byType && !dryRun) fs.mkdirSync(destDir, { recursive: true });
      const dest = pickDest(destDir, f.name);
      if (!dryRun) {
        const onBytes = (n) => { bytesDone += n; emitProgress(false); };
        if (mode === "copy") {
          await copyWithProgress(f.path, dest, onBytes, shouldStop);
          // Keep the original modified time on the copy.
          const st = fs.statSync(f.path);
          await fs.promises.utimes(dest, st.atime, st.mtime).catch(() => {});
        } else {
          try {
            await fs.promises.rename(f.path, dest);
          } catch (err) {
            if (err.code !== "EXDEV") throw err;
            // Other drive: copy with progress, then remove the source file.
            await copyWithProgress(f.path, dest, onBytes, shouldStop);
            const st = fs.statSync(f.path);
            await fs.promises.utimes(dest, st.atime, st.mtime).catch(() => {});
            await fs.promises.unlink(f.path);
          }
        }
      }
      bytesDone = fileStartBytes + f.size;
      emitProgress(true);
      report.merged++;
      report.bytes += f.size;
      if (byType) report.byCategory[f.category] = (report.byCategory[f.category] || 0) + 1;
      addToPlan(destDir, f.size);
      indexFile(dest, f.size, dryRun ? f.path : dest);
      report.details.push({ action: mode === "copy" ? "COPY" : "MOVE", from: f.path, to: dest, note: dryRun ? "dry run" : "" });
      logRows.push([mode === "copy" ? "COPY" : "MOVE", f.path, dest, `${f.size} bytes`]);
      // Tell the caller about every moved file, also after the details list is capped.
      if (mode === "move" && !dryRun && typeof onMoved === "function") onMoved(f.path, dest, f.size);
    } catch (err) {
      if (err && err.message === STOP_MESSAGE) { report.stopped = true; break; }
      report.errors++;
      report.details.push({ action: "ERROR", from: f.path, to: "", note: err.message });
      logRows.push(["ERROR", f.path, "", err.message]);
      bytesDone = fileStartBytes + f.size;
      emitProgress(true);
    }
  }
  report.stopped = !!(report.stopped || (shouldStop && shouldStop()));
  report.bytesDone = bytesDone;

  if (!dryRun) {
    appendLog(report.logPath, logRows);
    const prefix = byType ? "SORT-" : "MERGE-";
    appendLog(logFile, logRows.slice(0, 2000).map(([a, b, c, d]) => [prefix + a, b, c, d]));
  }
  if (report.details.length > 300) report.details = report.details.slice(0, 300);
  report.existingInTarget = existingCount;
  report.folders = [...folderPlan.values()].sort((a, b) => a.path.localeCompare(b.path));
  report.finishedAt = new Date().toISOString();
  report.elapsedMs = Date.now() - t0;
  return report;
}

// ------------------------------------------------------------------ undo (from the app log)

// Only moves can be undone: the file still exists at the new path, so it can go back.
// Copy-mode merge/sort and permanent delete leave nothing to move back.
const UNDOABLE_ACTIONS = { QUARANTINE: "quarantine", "MERGE-MOVE": "merge", "SORT-MOVE": "sort" };
const UNDO_KIND_LABEL = {
  quarantine: "Quarantine (removed extra copies)",
  merge: "Merge folders (move)",
  sort: "Sort by type (move)",
};

function parseCsvLine(line) {
  const out = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; }
        else inQuotes = false;
      } else cur += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ",") { out.push(cur); cur = ""; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

/** Read the app log. Returns [{time, action, from, to, note}]. Missing file gives []. */
export function readLogRows(logFile) {
  let text;
  try { text = fs.readFileSync(logFile, "utf8"); } catch { return []; }
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== "");
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const c = parseCsvLine(lines[i]);
    if (c.length < 4) continue;
    rows.push({ time: c[0], action: c[1], from: c[2], to: c[3], note: c[4] || "" });
  }
  return rows;
}

/**
 * Make the plan for the last undoable action in the log. Read-only: changes nothing.
 * Rows with the same Time value are one action batch.
 */
export function planUndo(logFile) {
  const rows = readLogRows(logFile);
  const batches = [];
  const byTime = new Map();
  for (const r of rows) {
    let b = byTime.get(r.time);
    if (!b) { b = { time: r.time, rows: [] }; byTime.set(r.time, b); batches.push(b); }
    b.rows.push(r);
  }
  // Batches that were already undone (UNDO rows carry "undo-of:<time>") are skipped,
  // so a second Undo goes one action further back.
  const undone = new Set();
  for (const r of rows) {
    if ((r.action === "UNDO" || r.action === "UNDO-SKIP") && r.note.startsWith("undo-of:")) undone.add(r.note.slice("undo-of:".length).split(/\s/)[0]);
  }
  for (let i = batches.length - 1; i >= 0; i--) {
    const batch = batches[i];
    if (undone.has(batch.time)) continue;
    const moves = batch.rows.filter((r) => UNDOABLE_ACTIONS[r.action] && r.from && r.to && r.from !== r.to);
    if (!moves.length) continue;
    const kind = UNDOABLE_ACTIONS[moves[0].action];
    const items = moves.map((r) => {
      const item = { action: r.action, kind: UNDOABLE_ACTIONS[r.action], from: r.from, current: r.to, size: 0, status: "restore", note: "Will move back to the old folder" };
      try {
        const st = fs.statSync(r.to);
        if (!st.isFile()) throw new Error("not a file");
        item.size = st.size;
      } catch {
        item.status = "skip";
        item.note = "File is no longer at this path (skipped)";
        return item;
      }
      if (fs.existsSync(r.from)) {
        item.status = "conflict";
        item.note = "A file already exists at the old path (skipped)";
      }
      return item;
    });
    const restoreItems = items.filter((it) => it.status === "restore");
    return {
      found: true,
      time: batch.time,
      kind,
      kindLabel: UNDO_KIND_LABEL[kind] || kind,
      total: items.length,
      restoreCount: restoreItems.length,
      skippedCount: items.length - restoreItems.length,
      bytes: restoreItems.reduce((s, it) => s + it.size, 0),
      items,
    };
  }
  return { found: false, message: "Nothing to undo. No quarantine, merge-move or sort-move actions were found in the app log." };
}

/** Move the files of the last undoable batch back to their old folders. */
export async function applyUndo(logFile) {
  const t0 = Date.now();
  const startedAt = new Date(t0).toISOString();
  const plan = planUndo(logFile);
  if (!plan.found) throw new Error(plan.message);
  const results = [];
  const logRows = [];
  let restored = 0;
  let skipped = 0;
  let failed = 0;
  let bytes = 0;
  for (const item of plan.items) {
    if (item.status !== "restore") {
      skipped++;
      results.push({ ...item, ok: false });
      continue;
    }
    try {
      if (!fs.existsSync(item.current)) throw new Error("File is no longer at the new location");
      if (fs.existsSync(item.from)) throw new Error("A file already exists at the old path");
      fs.mkdirSync(path.dirname(item.from), { recursive: true });
      await moveFile(item.current, item.from);
      restored++;
      bytes += item.size;
      results.push({ ...item, ok: true, note: "Restored" });
      logRows.push(["UNDO", item.current, item.from, `undo-of:${plan.time} ${item.size} bytes`]);
    } catch (err) {
      failed++;
      results.push({ ...item, ok: false, status: "failed", note: err.message });
      logRows.push(["UNDO-FAILED", item.current, item.from, err.message]);
    }
  }
  // Mark the batch as handled even when nothing could be restored, so the next Undo
  // goes one action further back.
  if (restored === 0) logRows.push(["UNDO-SKIP", "", "", `undo-of:${plan.time}`]);
  appendLog(logFile, logRows);
  return { time: plan.time, kind: plan.kind, kindLabel: plan.kindLabel, total: plan.total, restored, skipped, failed, bytes, results, startedAt, finishedAt: new Date().toISOString(), elapsedMs: Date.now() - t0 };
}
