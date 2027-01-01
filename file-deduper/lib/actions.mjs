// File actions: hash, walk folders, move/copy, quarantine, delete, merge.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn, spawnSync, execFile } from "node:child_process";
import { categoryOf } from "./metadata.mjs";

const SKIP_DIRS = new Set(["_quarantine", ".git", "node_modules", "$RECYCLE.BIN", "System Volume Information"]);

// Windows long paths: add the \\?\ prefix so paths over 260 characters work.
export function fsPath(p) {
  const s = String(p || "");
  if (process.platform !== "win32") return s;
  if (s.startsWith("\\\\?\\")) return s;
  if (s.startsWith("\\\\")) return "\\\\?\\UNC\\" + s.slice(2);
  if (/^[A-Za-z]:/.test(s)) return "\\\\?\\" + s;
  return s;
}

// Clear words for common Windows file locks and permission errors.
export function fsErrText(err) {
  const code = err && err.code;
  if (code === "EBUSY" || code === "ETXTBSY") return "The file is open in another program.";
  if (process.platform === "win32" && (code === "EPERM" || code === "EACCES")) return "The file is open in another program, or you do not have permission.";
  return (err && err.message) || String(err || "Unknown error");
}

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

// Cloud sync folder names. Files that are "online only" in these folders download
// from the internet when the app reads them to make a hash.
const CLOUD_MARKERS = ["onedrive", "sharepoint", "dropbox", "google drive", "googledrive", "iclouddrive", "box sync", "creative cloud files"];

/** True when a folder path looks like a cloud sync folder (OneDrive, Dropbox, ...). */
export function isCloudSyncFolder(folder) {
  const s = String(folder || "").toLowerCase();
  if (!s) return false;
  const segs = s.split(/[\\/]+/).filter(Boolean);
  if (segs.some((seg) => CLOUD_MARKERS.some((m) => seg.includes(m)))) return true;
  if (process.platform === "win32") {
    for (const envName of ["OneDrive", "OneDriveCommercial", "OneDriveConsumer"]) {
      const root = String(process.env[envName] || "").replace(/[\\/]+$/, "").toLowerCase();
      if (root && (s === root || s.startsWith(root + "\\") || s.startsWith(root + "/"))) return true;
    }
  }
  return false;
}

/** Paths of OneDrive / cloud files that are online only (not on this disk).
 * Windows only. Any error returns []. These files are skipped so a scan never
 * makes Windows download them. */
export async function findOnlineOnlyFiles(folders, includeSubfolders = true) {
  if (process.platform !== "win32") return [];
  try {
    const roots = (Array.isArray(folders) ? folders : [])
      .map((f) => path.resolve(String(f || "")))
      .filter((f) => f && isCloudSyncFolder(f));
    if (!roots.length) return [];
    const list = roots.map((r) => "'" + r.replace(/'/g, "''") + "'").join(",");
    const lines = [
      "$ErrorActionPreference='SilentlyContinue'",
      "$roots=@(" + list + ")",
      "$flag=[IO.FileAttributes]::Offline -bor [IO.FileAttributes]::RecallOnDataAccess",
      "foreach($r in $roots){",
      includeSubfolders
        ? "Get-ChildItem -LiteralPath $r -Recurse -Force -File -ErrorAction SilentlyContinue |"
        : "Get-ChildItem -LiteralPath $r -Force -File -ErrorAction SilentlyContinue |",
      "Where-Object { ($_.Attributes -band $flag) -ne 0 } | ForEach-Object { $_.FullName }",
      "}",
    ];
    const enc = Buffer.from(lines.join("\n"), "utf16le").toString("base64");
    // Run PowerShell in the background, so the app server stays quick while it works.
    const r = await new Promise((resolve) => {
      execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", enc], {
        timeout: 120000, windowsHide: true, encoding: "utf8", maxBuffer: 16 * 1024 * 1024,
      }, (error, stdout) => resolve({ error, stdout }));
    });
    if (r.error || !r.stdout) return [];
    const out = [];
    for (const line of r.stdout.split(/\r?\n/)) {
      const p = line.trim();
      if (!p) continue;
      try { if (fs.statSync(fsPath(p)).isFile()) out.push(p); } catch { /* gone */ }
    }
    return out;
  } catch { return []; }
}

/** Walk folders one file at a time. Used by walkFiles (all at once) and
 * walkFilesAsync (gives the app server time to answer other requests). */
function* walkEntries(folders, { includeSubfolders = true, allowed = null, exclude = null, onlineOnly = null } = {}) {
  const exDirs = compileNamePatterns(exclude && exclude.dirs);
  const exFiles = compileNamePatterns(exclude && exclude.files);
  const out = [];
  const seen = new Set();
  const emptyFiles = [];
  const unreadable = [];
  const MAX_UNREADABLE = 500;
  const addUnreadable = (p, err) => {
    if (unreadable.length < MAX_UNREADABLE) unreadable.push({ path: p, error: (err && (err.code || err.message)) || "Cannot read" });
  };
  const normPath = (p) => {
    const r = path.resolve(String(p || ""));
    return process.platform === "win32" ? r.toLowerCase() : r;
  };
  const onlineSet = new Set();
  if (onlineOnly) for (const p of onlineOnly) onlineSet.add(normPath(p));
  let skippedEmpty = 0;

  function* visit(dir, recursive) {
    let entries;
    try {
      entries = fs.readdirSync(fsPath(dir), { withFileTypes: true });
    } catch (err) {
      addUnreadable(dir, err);
      return;
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isSymbolicLink()) continue;
      if (ent.isDirectory()) {
        if (SKIP_DIRS.has(ent.name)) continue;
        if (exDirs.some((re) => re.test(ent.name))) continue;
        if (recursive) yield* visit(full, true);
        continue;
      }
      if (!ent.isFile()) continue;
      if (exFiles.some((re) => re.test(ent.name))) continue;
      const ext = path.extname(ent.name);
      const category = categoryOf(ext);
      if (allowed && !allowed[category]) continue;
      if (seen.has(full)) continue;
      if (onlineSet.size && onlineSet.has(normPath(full))) {
        // Online only cloud file: reading it would download it. Skip it and list it.
        addUnreadable(full, { message: "Online only (not downloaded)" });
        continue;
      }
      let st;
      try {
        // bigint stats keep the device and file index exact (needed on NTFS).
        st = fs.statSync(fsPath(full), { bigint: true });
      } catch (err) {
        addUnreadable(full, err);
        continue;
      }
      const size = Number(st.size);
      if (size === 0) {
        skippedEmpty++;
        emptyFiles.push({ path: full, name: ent.name, folder: dir, ext, category, size: 0, modified: Math.round(Number(st.mtimeMs)) });
        yield 1;
        continue;
      }
      seen.add(full);
      out.push({
        path: full, name: ent.name, ext, category, size,
        mtimeMs: Number(st.mtimeMs), birthtimeMs: Number(st.birthtimeMs || st.ctimeMs),
        fileId: String(st.dev) + ":" + String(st.ino), hardLinks: Number(st.nlink),
      });
      yield 1;
    }
  }

  for (const folder of folders) yield* visit(folder, includeSubfolders);
  return { files: out, skippedEmpty, emptyFiles, unreadable };
}

/** Find files under folders. Returns [{path, name, ext, category, size, mtimeMs, birthtimeMs, fileId, hardLinks}].
 * fileId (device + file index) is the same for hard links that share one file on disk. */
export function walkFiles(folders, opts = {}) {
  const g = walkEntries(folders, opts);
  let r = g.next();
  while (!r.done) r = g.next();
  return r.value;
}

/** Same as walkFiles, but pauses between groups of entries. The app server uses
 * this for scans, so the page and the stop button answer while a large folder is listed. */
export async function walkFilesAsync(folders, opts = {}) {
  const g = walkEntries(folders, opts);
  let r = g.next();
  let n = 0;
  while (!r.done) {
    if (++n % 128 === 0) await new Promise((resolve) => setImmediate(resolve));
    r = g.next();
  }
  return r.value;
}

export const QUICK_CHUNK_BYTES = 256 * 1024;
// Files up to this size fit in the three fast-hash parts (start, middle, end).
// For these files the fast hash covers every byte, so no full check is needed.
export const QUICK_WHOLE_MAX_BYTES = 3 * QUICK_CHUNK_BYTES;

/** SHA-256 of the whole file, or a fast hash of size + start/middle/end. */
export async function hashFile(filePath, quick = false) {
  const h = crypto.createHash("sha256");
  const fh = await fs.promises.open(fsPath(filePath), "r");
  try {
    const st = await fh.stat();
    h.update(String(st.size) + ":");
    if (quick && st.size <= QUICK_WHOLE_MAX_BYTES) {
      // Small file: read it once from start to end. The hash covers the whole file.
      const buf = Buffer.allocUnsafe(Math.max(1, st.size));
      let pos = 0;
      while (pos < st.size) {
        const { bytesRead } = await fh.read(buf, pos, st.size - pos, pos);
        if (!bytesRead) break;
        pos += bytesRead;
      }
      h.update(buf.subarray(0, pos));
    } else if (quick) {
      // Large file: read the start, the middle and the end.
      const chunk = QUICK_CHUNK_BYTES;
      const positions = [0, Math.floor(st.size / 2) - chunk / 2, st.size - chunk];
      const buf = Buffer.allocUnsafe(chunk);
      for (const pos of positions) {
        const { bytesRead } = await fh.read(buf, 0, chunk, pos);
        h.update(buf.subarray(0, bytesRead));
      }
    } else {
      const buf = Buffer.allocUnsafe(4 * 1024 * 1024);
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
  const a = fsPath(src), b = fsPath(dest);
  try {
    await fs.promises.rename(a, b);
  } catch (err) {
    if (err.code !== "EXDEV") throw err;
    await fs.promises.copyFile(a, b);
    await fs.promises.unlink(a);
  }
}

export function isInside(child, folder) {
  const rel = path.relative(path.resolve(folder), path.resolve(child));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function fmtSizeShort(n) {
  n = Math.abs(Number(n) || 0);
  if (!n) return "0 B";
  const u = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  const v = n / Math.pow(1024, i);
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(v >= 10 ? 1 : 2)} ${u[i]}`;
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

// Move files into a folder. opts.logAction is the action name in the app log
// (QUARANTINE by default). opts.touch === false keeps the file's modified time
// (used by Move to another folder; the quarantine folder sets the time to now).
export async function quarantineFiles(paths, quarantineDir, logFile, opts = {}) {
  fs.mkdirSync(quarantineDir, { recursive: true });
  const logAction = opts.logAction || "QUARANTINE";
  const touch = opts.touch !== false;
  const results = [];
  const logRows = [];
  let bytes = 0;
  for (const p of paths) {
    try {
      const st = fs.statSync(fsPath(p));
      if (!st.isFile()) throw new Error("Not a file");
      const dest = uniqueDest(quarantineDir, path.basename(p));
      await moveFile(p, dest);
      if (touch) {
        // Set the quarantine time so the age of the entry is clear.
        const now = new Date();
        await fs.promises.utimes(dest, now, now).catch(() => {});
      }
      bytes += st.size;
      results.push({ path: p, ok: true, dest });
      logRows.push([logAction, p, dest, `${st.size} bytes`]);
    } catch (err) {
      results.push({ path: p, ok: false, error: fsErrText(err) });
      logRows.push([logAction + "-FAILED", p, "", fsErrText(err)]);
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
      const st = fs.statSync(fsPath(p));
      if (!st.isFile()) throw new Error("Not a file");
      try {
        await fs.promises.unlink(fsPath(p));
      } catch (err) {
        // Windows does not delete a read-only file. Clear that flag and try again.
        if (process.platform === "win32" && ["EPERM", "EACCES", "EBUSY"].includes(err.code)) {
          await fs.promises.chmod(fsPath(p), 0o666).catch(() => {});
          await fs.promises.unlink(fsPath(p));
        } else {
          throw err;
        }
      }
      bytes += st.size;
      results.push({ path: p, ok: true });
      logRows.push(["DELETE", p, "", `${st.size} bytes`]);
    } catch (err) {
      results.push({ path: p, ok: false, error: fsErrText(err) });
      logRows.push(["DELETE-FAILED", p, "", fsErrText(err)]);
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

/** Delete old or extra quarantined files: older than olderDays days, then oldest over maxMb. */
export async function autoCleanQuarantine(folder, { maxMb = 0, olderDays = 0 } = {}, logFile) {
  const info = listQuarantine(folder, logFile);
  if (!info.exists) return { deleted: 0, failed: 0, bytes: 0, folder: info.folder, cleaned: [] };
  const now = Date.now();
  const entries = info.files.filter((f) => f && f.path).sort((a, b) => (a.modified || 0) - (b.modified || 0));
  const pick = new Set();
  if (olderDays > 0) {
    const cut = now - olderDays * 86400000;
    for (const f of entries) if ((f.modified || 0) < cut) pick.add(f.path);
  }
  let remain = entries.filter((f) => !pick.has(f.path));
  let total = remain.reduce((s, f) => s + (Number(f.size) || 0), 0);
  const limit = Math.max(0, Number(maxMb) || 0) * 1024 * 1024;
  if (limit > 0) {
    for (const f of remain) {
      if (total <= limit) break;
      pick.add(f.path);
      total -= Number(f.size) || 0;
    }
  }
  const paths = [...pick];
  if (!paths.length) return { deleted: 0, failed: 0, bytes: 0, folder: info.folder, cleaned: [] };
  const res = await deleteQuarantine(folder, paths, logFile);
  return { deleted: res.deleted, failed: res.failed, bytes: res.bytes, folder: info.folder, cleaned: paths };
}

// ------------------------------------------------------------------ Recycle Bin (Windows)

/** True when this system can send files to the Recycle Bin (Windows only). */
export function recycleBinAvailable() {
  return process.platform === "win32";
}

/**
 * Self-check for the Recycle Bin on Windows: start Windows PowerShell with the
 * same script that sends files to the Recycle Bin, on a file that does not
 * exist. The script must answer "ERR 0 File not found". Nothing is changed.
 * Returns { state, detail }: state is "ok", "warn" or "fail".
 */
export async function checkRecycleBin() {
  if (process.platform !== "win32") {
    return { state: "warn", detail: "The Recycle Bin works on Windows only. This computer is not Windows." };
  }
  const psPath = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  if (!fs.existsSync(psPath)) {
    return { state: "fail", detail: "Windows PowerShell was not found at " + psPath + ". Send to Recycle Bin needs it." };
  }
  const dir = path.join(os.tmpdir(), "duplicate-file-finder-self-check-" + process.pid);
  try {
    fs.mkdirSync(dir, { recursive: true });
    const script = path.join(dir, "recycle-check.ps1");
    const list = path.join(dir, "recycle-check.txt");
    fs.writeFileSync(script, RECYCLE_PS, "utf8");
    fs.writeFileSync(list, path.join(dir, "no-such-file.txt") + "\r\n", "utf8");
    const out = await runRecycleScript(script, list);
    if (/^ERR\t0\t/m.test(out)) {
      return { state: "ok", detail: "Windows PowerShell runs the Recycle Bin script. Sending files to the Recycle Bin should work." };
    }
    return { state: "warn", detail: "The Recycle Bin script gave an unexpected answer: " + out.trim().slice(0, 200) };
  } catch (err) {
    return { state: "fail", detail: err.message };
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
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

// Run a Windows PowerShell script file with extra arguments. Resolves with the text it prints.
function runPowerShellScript(scriptPath, extraArgs, timeoutMs, timeoutMessage) {
  return new Promise((resolve, reject) => {
    const ps = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", scriptPath, ...extraArgs], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let out = "", errOut = "", done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      try { ps.kill(); } catch { /* ignore */ }
      reject(new Error(timeoutMessage));
    }, timeoutMs);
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

function runRecycleScript(scriptPath, listPath) {
  return runPowerShellScript(scriptPath, ["-ListFile", listPath], 120000, "Windows did not answer in time. The Recycle Bin step needs more time.");
}

// Windows PowerShell script: make (or remake) the Desktop and Send to shortcuts so
// they point at the given .exe. Prints "OK<TAB>name<TAB>path" or "ERR<TAB>name<TAB>message".
const SHORTCUT_PS = `param([Parameter(Mandatory=$true)][string]$ExePath)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$tab = [string][char]9
$sh = New-Object -ComObject WScript.Shell
$items = @(
  @{ Name = 'Desktop'; Dir = [Environment]::GetFolderPath('Desktop'); Desc = 'Find and remove duplicate files' },
  @{ Name = 'Send to'; Dir = ([Environment]::GetFolderPath('ApplicationData') + '\\Microsoft\\Windows\\SendTo'); Desc = 'Add folder to Duplicate File Finder' }
)
foreach ($it in $items) {
  try {
    if (-not [System.IO.Directory]::Exists($it.Dir)) { throw ('Folder not found: ' + $it.Dir) }
    $lnk = Join-Path $it.Dir 'Duplicate File Finder.lnk'
    $sc = $sh.CreateShortcut($lnk)
    $sc.TargetPath = $ExePath
    $sc.WorkingDirectory = Split-Path -Path $ExePath
    $sc.Description = $it.Desc
    $sc.IconLocation = $ExePath + ',0'
    $sc.Save()
    Write-Output ('OK' + $tab + $it.Name + $tab + $lnk)
  } catch {
    $msg = [string]$_.Exception.Message
    $msg = $msg.Replace([string][char]13, ' ').Replace([string][char]10, ' ')
    Write-Output ('ERR' + $tab + $it.Name + $tab + $msg)
  }
}
`;

/**
 * Remake the Desktop and Send to shortcuts so they point at exePath (Windows).
 * Returns { exePath, results: [{ name, path, ok, error }], repaired, failed }.
 */
export async function repairShortcuts(exePath) {
  const dir = path.join(os.tmpdir(), "duplicate-file-finder-shortcuts-" + process.pid);
  const script = path.join(dir, "repair-shortcuts.ps1");
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(script, SHORTCUT_PS, "utf8");
    const out = await runPowerShellScript(script, ["-ExePath", exePath], 30000, "Windows did not answer in time. Try Repair shortcuts again.");
    const results = [];
    for (const line of out.split(/\r?\n/)) {
      const parts = line.split("\t");
      if (parts[0] === "OK") results.push({ name: parts[1] || "Shortcut", path: parts[2] || "", ok: true });
      else if (parts[0] === "ERR") results.push({ name: parts[1] || "Shortcut", path: "", ok: false, error: parts.slice(2).join("\t") || "Unknown error" });
    }
    if (!results.length) results.push({ name: "Shortcuts", path: "", ok: false, error: "Windows PowerShell gave no answer." });
    return { exePath, results, repaired: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length };
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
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
          results.push({ path: s.p, ok: true, size: s.size });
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

// Windows PowerShell script: restore files from the Recycle Bin. Each line of the
// list file is the original path of the file. Prints "OK<TAB>n" or
// "ERR<TAB>n<TAB>message" for each line n of the list file.
const RESTORE_RECYCLE_PS = `param([Parameter(Mandatory=$true)][string]$ListFile)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$tab = [string][char]9
$lines = [System.IO.File]::ReadAllLines($ListFile, [System.Text.Encoding]::UTF8)
$sh = New-Object -ComObject Shell.Application
$bin = $sh.NameSpace(10)
for ($i = 0; $i -lt $lines.Length; $i++) {
  $p = $lines[$i]
  try {
    $dir = ([System.IO.Path]::GetDirectoryName($p)).TrimEnd('\\')
    $leaf = [System.IO.Path]::GetFileName($p)
    $found = $null
    foreach ($it in $bin.Items()) {
      try {
        $from = ([string]$it.ExtendedProperty('System.Recycle.DeletedFrom')).TrimEnd('\\')
        $nm = [string]$it.Name
        if ($leaf -and ($nm -ieq $leaf) -and ((!$dir) -or ($from -ieq $dir))) { $found = $it; break }
      } catch { }
    }
    if ($null -eq $found) { throw 'Item not found in the Recycle Bin' }
    try { $found.InvokeVerb('ESTORE') } catch { }
    Start-Sleep -Milliseconds 400
    if (([System.IO.File]::Exists($p)) -or ([System.IO.Directory]::Exists($p))) { Write-Output ('OK' + $tab + $i); continue }
    try {
      foreach ($v in $found.Verbs()) {
        try {
          if ([string]$v.Name -match 'Restore|复原|還原|还原|Wiederherstellen|Restaurer|Ripristina|Restaurar') { $v.DoIt(); Start-Sleep -Milliseconds 400; break }
        } catch { }
      }
    } catch { }
    if (([System.IO.File]::Exists($p)) -or ([System.IO.Directory]::Exists($p))) { Write-Output ('OK' + $tab + $i) }
    else { throw 'Windows did not restore this file' }
  } catch {
    $msg = [string]$_.Exception.Message
    $msg = $msg.Replace([string][char]13, ' ').Replace([string][char]10, ' ')
    Write-Output ('ERR' + $tab + $i + $tab + $msg)
  }
}
`;

/**
 * Restore files from the Windows Recycle Bin back to their original paths.
 * records: [{ path }] or [path]. Windows only.
 * Returns { results: [{ path, ok, error? }], restored, failed }.
 */
export async function restoreRecycledFiles(records) {
  if (!recycleBinAvailable()) throw new Error("Restore from the Recycle Bin works on Windows only.");
  const list = (Array.isArray(records) ? records : []).map((r) => String(r && typeof r === "object" ? r.path || "" : r || ""));
  const results = [];
  const send = [];
  for (const p of list) {
    if (!p) { results.push({ path: p, ok: false, error: "The entry has no path." }); continue; }
    if (/[\r\n]/.test(p)) { results.push({ path: p, ok: false, error: "The file path has a line break." }); continue; }
    if (fs.existsSync(p)) { results.push({ path: p, ok: false, error: "A file already exists at this path." }); continue; }
    send.push(p);
  }
  if (send.length) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "deduper-restore-"));
    const scriptPath = path.join(dir, "restore.ps1");
    const listPath = path.join(dir, "files.txt");
    fs.writeFileSync(scriptPath, RESTORE_RECYCLE_PS, "utf8");
    fs.writeFileSync(listPath, send.join("\r\n"), "utf8");
    let out = null;
    try {
      out = await runPowerShellScript(scriptPath, ["-ListFile", listPath], 120000, "Windows did not answer in time. Restoring from the Recycle Bin needs more time.");
    } catch (err) {
      for (const p of send) results.push({ path: p, ok: false, error: err.message });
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
        status.set(idx, parts[0] === "OK" ? { ok: true } : { ok: false, error: parts.slice(2).join("\t") || "Could not restore this file." });
      }
      for (let i = 0; i < send.length; i++) {
        const st = status.get(i) || { ok: false, error: "No answer from Windows for this file." };
        results.push({ path: send[i], ok: st.ok, ...(st.ok ? {} : { error: st.error }) });
      }
    }
  }
  return { results, restored: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length };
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

/** Folder names for sort by size, in order from small to large. */
export const SIZE_FOLDERS = [
  { max: 1048576, label: "Under 1 MB" },
  { max: 10 * 1048576, label: "1 MB to 10 MB" },
  { max: 100 * 1048576, label: "10 MB to 100 MB" },
  { max: 1024 * 1048576, label: "100 MB to 1 GB" },
  { max: Infinity, label: "1 GB and more" },
];

/** Ways to sort files into folders: by type, by extension, by date or by size. */
export const SORT_METHODS = ["type", "ext", "date", "size"];

/**
 * Folder name inside the target folder for one file, for a sort method.
 * "type" (or anything unknown): Video, Music, Documents, Images, Archives, Other.
 * "ext": the file extension in lower case, for example mp4, or "No extension".
 * "date": the year of the file's modified date, for example 2025, or "Unknown date".
 * "size": one size range from SIZE_FOLDERS, for example "1 MB to 10 MB".
 */
export function sortFolderName(method, f) {
  if (method === "ext") {
    const raw = f.ext != null ? String(f.ext) : path.extname(f.name || f.path || "");
    const ext = raw.replace(/^\./, "").toLowerCase();
    return ext || "No extension";
  }
  if (method === "date") {
    // walkFiles gives mtimeMs; files from a scan give modified.
    const t = Number(f.mtimeMs != null ? f.mtimeMs : f.modified) || 0;
    return t > 0 ? String(new Date(t).getFullYear()) : "Unknown date";
  }
  if (method === "size") {
    const s = Number(f.size) || 0;
    const bucket = SIZE_FOLDERS.find((b) => s < b.max) || SIZE_FOLDERS[SIZE_FOLDERS.length - 1];
    return bucket.label;
  }
  return CATEGORY_FOLDERS[f.category] || "Other";
}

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
 * With byType = true, files go into subfolders inside the target, one per group.
 * sortBy picks the groups: "type" (default) Video, Music, Documents, Images,
 * Archives, Other; "ext" one folder per file extension; "date" one folder per
 * year of the modified date; "size" one folder per size range.
 * With dryRun = true, nothing is created, moved, copied or logged; the returned
 * report is only the plan (same counts and folders as a real run would make).
 * onProgress gets {done, total, current, bytesDone, bytesTotal}. shouldStop stops
 * the run before the next file, or during a copy (the part file is removed).
 */
export async function mergeFolders({ sources, target, mode = "move", includeSubfolders = true, types = null, byType = false, sortBy = null, dryRun = false, exclude = null, logFile, onProgress, shouldStop, onMoved }) {
  const t0 = Date.now();
  const targetDir = path.resolve(target);
  if (!dryRun) fs.mkdirSync(targetDir, { recursive: true });

  // Sort mode and its method. byType = true keeps the old "sort by type" behavior.
  const sortMethod = byType ? (SORT_METHODS.includes(sortBy) ? sortBy : "type") : null;
  const isSort = !!sortMethod;

  // The file type ticks only pick files when the files are sorted by type.
  const allowed = types && (!isSort || sortMethod === "type")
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
    startedAt: new Date(t0).toISOString(), target: targetDir, mode, byType: isSort, sortBy: sortMethod || "", dryRun, merged: 0, skipped: 0, errors: 0, bytes: 0,
    byCategory: { video: 0, audio: 0, document: 0, image: 0, archive: 0, other: 0 },
    folders: [],
    details: [], notes, logPath: path.join(targetDir, isSort ? "sort_log.csv" : "merge_log.csv"), total: files.length,
    stopped: false, bytesDone: 0, bytesTotal: files.reduce((s, f) => s + f.size, 0),
    skippedFiles: [],
  };
  // One entry per destination folder: folder label (for sort), full path, counts.
  const folderPlan = new Map();
  const addToPlan = (destDir, size) => {
    let entry = folderPlan.get(destDir);
    if (!entry) folderPlan.set(destDir, (entry = { folder: isSort ? path.basename(destDir) : "", path: destDir, files: 0, bytes: 0 }));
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
        report.skippedFiles.push({ from: f.path, dupOf: dupOf.path, size: f.size, sizeText: fmtSizeShort(f.size) });
        report.details.push({ action: "SKIP", from: f.path, to: "", note: `same content as ${dupOf.path}` });
        logRows.push(["SKIP-DUPLICATE", f.path, dupOf.path, `${f.size} bytes`]);
        bytesDone = fileStartBytes + f.size;
        emitProgress(true);
        continue;
      }

      const destDir = isSort ? path.join(targetDir, sortFolderName(sortMethod, f)) : targetDir;
      if (isSort && !dryRun) fs.mkdirSync(destDir, { recursive: true });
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
      if (sortMethod === "type") report.byCategory[f.category] = (report.byCategory[f.category] || 0) + 1;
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
    const prefix = isSort ? "SORT-" : "MERGE-";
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
  sort: "Sort files (move)",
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

// Group log rows into batches by equal Time value, and note which batches were already undone.
function logBatches(rows) {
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
  return { batches, undone };
}

// Make the undo plan for one batch. Read-only.
function undoPlanForBatch(batch) {
  const moves = batch.rows.filter((r) => UNDOABLE_ACTIONS[r.action] && r.from && r.to && r.from !== r.to);
  if (!moves.length) return null;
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

/**
 * Make the plan for the last undoable action in the log. Read-only: changes nothing.
 * Rows with the same Time value are one action batch.
 */
export function planUndo(logFile) {
  const rows = readLogRows(logFile);
  const { batches, undone } = logBatches(rows);
  for (let i = batches.length - 1; i >= 0; i--) {
    const batch = batches[i];
    if (undone.has(batch.time)) continue;
    const plan = undoPlanForBatch(batch);
    if (plan) return plan;
  }
  return { found: false, message: "Nothing to undo. No quarantine, merge-move or sort-move actions were found in the app log." };
}

/** Make the plan for one action batch, chosen by its time. Read-only. */
export function planUndoAt(logFile, time) {
  const want = String(time === undefined || time === null ? "" : time);
  const rows = readLogRows(logFile);
  const { batches, undone } = logBatches(rows);
  const batch = batches.find((b) => b.time === want);
  if (!batch) return { found: false, message: "This action was not found in the app log. The log may have changed." };
  if (undone.has(batch.time)) return { found: false, message: "This action was already undone." };
  const plan = undoPlanForBatch(batch);
  if (!plan) return { found: false, message: "This action cannot be undone. Only quarantine, merge with Move and Sort files with Move can go back." };
  return plan;
}

// Move the files of one undo plan back to their old folders, and write the log rows.
async function applyUndoPlan(logFile, plan) {
  const t0 = Date.now();
  const startedAt = new Date(t0).toISOString();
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

/** Move the files of the last undoable batch back to their old folders. */
export async function applyUndo(logFile) {
  const plan = planUndo(logFile);
  if (!plan.found) throw new Error(plan.message);
  return await applyUndoPlan(logFile, plan);
}

/** Move the files of one chosen action batch back to their old folders. */
export async function applyUndoAt(logFile, time) {
  const plan = planUndoAt(logFile, time);
  if (!plan.found) throw new Error(plan.message);
  return await applyUndoPlan(logFile, plan);
}

// ------------------------------------------------------------------ action history

// Short names for each action that appears in the app log.
const ACTION_LABEL = {
  QUARANTINE: "Quarantine (removed extra copies)",
  "QUARANTINE-FAILED": "Quarantine (failed)",
  "QUARANTINE-RESTORE": "Restore from quarantine",
  "QUARANTINE-RESTORE-FAILED": "Restore from quarantine (failed)",
  "QUARANTINE-DELETE": "Delete quarantined files permanently",
  "QUARANTINE-DELETE-FAILED": "Delete quarantined files permanently (failed)",
  DELETE: "Permanent delete",
  "DELETE-FAILED": "Permanent delete (failed)",
  RECYCLE: "Send to the Recycle Bin",
  "RECYCLE-FAILED": "Send to the Recycle Bin (failed)",
  "REMOVE-EMPTY-DIR": "Remove empty folders",
  "REMOVE-EMPTY-DIR-FAILED": "Remove empty folders (failed)",
  "MERGE-MOVE": "Merge folders (move)",
  "MERGE-COPY": "Merge folders (copy)",
  "MERGE-SKIP": "Merge folders (copies skipped)",
  "MERGE-ERROR": "Merge folders (failed)",
  "SORT-MOVE": "Sort files (move)",
  "SORT-COPY": "Sort files (copy)",
  "SORT-SKIP": "Sort files (copies skipped)",
  "SORT-ERROR": "Sort files (failed)",
  UNDO: "Undo",
  "UNDO-SKIP": "Undo (nothing restored)",
  "UNDO-FAILED": "Undo (failed)",
};
// Per-type rules for kind and short text when a batch holds one kind of change.
const HISTORY_MAIN_ACTIONS = ["QUARANTINE", "QUARANTINE-RESTORE", "QUARANTINE-DELETE", "DELETE", "RECYCLE", "REMOVE-EMPTY-DIR", "MERGE-MOVE", "MERGE-COPY", "MERGE-SKIP", "MERGE-ERROR", "SORT-MOVE", "SORT-COPY", "SORT-SKIP", "SORT-ERROR", "UNDO", "UNDO-SKIP", "UNDO-FAILED"];
// Actions that count as a real change for the "files" column.
const HISTORY_CHANGE_ACTIONS = new Set(["QUARANTINE", "QUARANTINE-RESTORE", "QUARANTINE-DELETE", "DELETE", "RECYCLE", "REMOVE-EMPTY-DIR", "MERGE-MOVE", "MERGE-COPY", "SORT-MOVE", "SORT-COPY", "UNDO"]);

/**
 * List the actions in the app log, newest first, for the History window. Read-only.
 * Returns [{ time, actions, kind, kindLabel, label, files, bytes, undoable, undone, canUndo }].
 */
export function listActionHistory(logFile, { limit = 100 } = {}) {
  const max = Math.max(1, Math.min(1000, Number(limit) || 100));
  const rows = readLogRows(logFile);
  const { batches, undone } = logBatches(rows);
  const out = [];
  for (let i = batches.length - 1; i >= 0 && out.length < max; i--) {
    const batch = batches[i];
    const actions = [];
    for (const r of batch.rows) if (!actions.includes(r.action)) actions.push(r.action);
    const mainAction = HISTORY_MAIN_ACTIONS.find((a) => actions.includes(a)) || actions[0] || "";
    const moves = batch.rows.filter((r) => UNDOABLE_ACTIONS[r.action] && r.from && r.to && r.from !== r.to);
    const undoable = moves.length > 0;
    const isUndone = undone.has(batch.time);
    const kind = moves.length ? UNDOABLE_ACTIONS[moves[0].action] : (mainAction.startsWith("UNDO") ? "undo" : "");
    let label = ACTION_LABEL[mainAction] || mainAction || "Action";
    if (isUndone && undoable) label += " (undone)";
    let files = batch.rows.filter((r) => HISTORY_CHANGE_ACTIONS.has(r.action)).length;
    if (!files) files = batch.rows.length;
    let bytes = 0;
    for (const r of batch.rows) {
      const m = /(\d+)\s+bytes/.exec(r.note || "");
      if (m && (HISTORY_CHANGE_ACTIONS.has(r.action) || files === batch.rows.length)) bytes += Number(m[1]) || 0;
    }
    out.push({
      time: batch.time,
      actions,
      kind,
      kindLabel: kind ? (UNDO_KIND_LABEL[kind] || (kind === "undo" ? "Undo" : kind)) : "",
      label,
      files,
      bytes,
      undoable,
      undone: isUndone,
      canUndo: undoable && !isUndone,
    });
  }
  return out;
}

// ------------------------------------------------------------------ exported undo list

// Version of the undo list file format.
const UNDO_LIST_FORMAT = "duplicate-file-finder-undo-list";
const UNDO_LIST_VERSION = 1;

/**
 * Make an undo list from the last undoable action in the log. Read-only.
 * The list holds what is needed to move the files back later: old path, current
 * path, size and the time of the action.
 */
export function buildUndoList(logFile) {
  const plan = planUndo(logFile);
  if (!plan.found) return { found: false, message: plan.message };
  const items = plan.items.map((it) => ({
    action: it.action,
    kind: it.kind,
    from: it.from,
    current: it.current,
    size: it.size,
    status: it.status,
    note: it.note,
  }));
  return {
    found: true,
    format: UNDO_LIST_FORMAT,
    version: UNDO_LIST_VERSION,
    createdAt: new Date().toISOString(),
    actionTime: plan.time,
    kind: plan.kind,
    kindLabel: plan.kindLabel,
    total: plan.total,
    restoreCount: plan.restoreCount,
    skippedCount: plan.skippedCount,
    bytes: plan.bytes,
    items,
  };
}

/** Save an undo list as a JSON file in a folder. Returns { path, bytes, list }. */
export function writeUndoList(logFile, folder, name) {
  const list = buildUndoList(logFile);
  if (!list.found) throw new Error(list.message);
  const dir = path.resolve(String(folder || "").trim());
  if (!String(folder || "").trim()) throw new Error("Choose a folder for the undo list.");
  fs.mkdirSync(dir, { recursive: true });
  const d = new Date();
  const p2 = (n) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
  let base = String(name || "").trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/[. ]+$/g, "");
  if (!base) base = `undo-list-${stamp}`;
  base = base.replace(/\.(json)$/i, "");
  let file = path.join(dir, base + ".json");
  let i = 1;
  while (fs.existsSync(file)) { file = path.join(dir, `${base} (${i}).json`); i++; }
  const text = JSON.stringify(list, null, 2) + "\n";
  fs.writeFileSync(file, text, "utf8");
  return { path: file, bytes: Buffer.byteLength(text, "utf8"), list, restoreCount: list.restoreCount, total: list.total, bytesData: list.bytes, kindLabel: list.kindLabel, actionTime: list.actionTime };
}

// Check one undo list item and say what would happen. Read-only.
function checkUndoListItem(it) {
  const out = { from: String(it.from || ""), current: String(it.current || ""), action: String(it.action || ""), kind: String(it.kind || ""), size: Math.max(0, Number(it.size) || 0), status: "restore", note: "Will move back to the old folder" };
  if (!out.from || !out.current) { out.status = "skip"; out.note = "The list entry has no old path or no current path (skipped)"; return out; }
  let st;
  try {
    st = fs.statSync(out.current);
    if (!st.isFile()) throw new Error("not a file");
    out.size = st.size;
  } catch {
    out.status = "skip";
    out.note = "File is no longer at this path (skipped)";
    return out;
  }
  if (fs.existsSync(out.from)) { out.status = "conflict"; out.note = "A file already exists at the old path (skipped)"; }
  return out;
}

/** Read an exported undo list file and check each entry. Read-only. */
export function readUndoListFile(file) {
  const full = path.resolve(String(file || "").trim());
  if (!String(file || "").trim()) throw new Error("Choose an undo list file.");
  let raw;
  try { raw = fs.readFileSync(full, "utf8"); }
  catch (err) { throw new Error("Cannot read the undo list file: " + err.message); }
  let data;
  try { data = JSON.parse(raw); }
  catch { throw new Error("This file is not an undo list that the app can read (bad JSON)."); }
  if (!data || data.format !== UNDO_LIST_FORMAT || !Array.isArray(data.items)) {
    throw new Error("This file is not an undo list made by Duplicate File Finder.");
  }
  if (Number(data.version) > UNDO_LIST_VERSION) {
    throw new Error("This undo list was made by a newer app version. Update the app, then try again.");
  }
  const items = data.items.map(checkUndoListItem);
  const restoreItems = items.filter((it) => it.status === "restore");
  return {
    found: true,
    fromFile: true,
    file: full,
    createdAt: data.createdAt || "",
    actionTime: data.actionTime || "",
    kind: data.kind || "",
    kindLabel: data.kindLabel || "Removed files",
    total: items.length,
    restoreCount: restoreItems.length,
    skippedCount: items.length - restoreItems.length,
    bytes: restoreItems.reduce((s, it) => s + it.size, 0),
    items,
  };
}

/** Move the files of an exported undo list back to their old folders. */
export async function applyUndoList(file, logFile) {
  const t0 = Date.now();
  const startedAt = new Date(t0).toISOString();
  const plan = readUndoListFile(file);
  const results = [];
  const logRows = [];
  let restored = 0, skipped = 0, failed = 0, bytes = 0;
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
      logRows.push(["UNDO", item.current, item.from, `undo-list:${plan.actionTime || ""} ${item.size} bytes`]);
    } catch (err) {
      failed++;
      results.push({ ...item, ok: false, status: "failed", note: err.message });
      logRows.push(["UNDO-FAILED", item.current, item.from, err.message]);
    }
  }
  if (logFile) appendLog(logFile, logRows);
  return { time: plan.actionTime, kind: plan.kind, kindLabel: plan.kindLabel, fromFile: true, file: plan.file, total: plan.total, restored, skipped, failed, bytes, results, startedAt, finishedAt: new Date().toISOString(), elapsedMs: Date.now() - t0 };
}
