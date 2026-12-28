"use strict";

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const esc = (s) => String(s === undefined || s === null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmtCount = (n) => Number(n || 0).toLocaleString("en-US");
const plural = (n, one, many) => `${fmtCount(n)} ${Number(n) === 1 ? one : many}`;
const fmtSize = (bytes) => {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const v = bytes / Math.pow(1024, i);
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(v >= 10 ? 1 : 2)} ${units[i]}`;
};
const fmtDate = (ms) => (ms ? new Date(ms).toLocaleString() : "\u2014");
const fmtTime = (ms) => (ms ? new Date(ms).toLocaleString() : "\u2014");
const fmtDur = (ms) => {
  if (ms === undefined || ms === null || isNaN(ms)) return "\u2014";
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 1) return "under 1 s";
  if (s < 60) return s + " s";
  const m = Math.floor(s / 60), r = s % 60;
  if (m < 60) return r ? `${m} min ${r} s` : `${m} min`;
  const h = Math.floor(m / 60), mr = m % 60;
  return mr ? `${h} h ${mr} min` : `${h} h`;
};
const sepOf = (p) => (p && p.includes("\\") ? "\\" : "/");

const CAT_ICON = { video: "\u{1F3AC}", audio: "\u{1F3B5}", document: "\u{1F4C4}", image: "\u{1F5BC}\uFE0F", archive: "\u{1F5DC}\uFE0F", other: "\u{1F4C1}" };

// Table columns. Each attribute has its own column; the user can turn columns on or off.
const COLUMNS = [
  { key: "name", label: "File name" },
  { key: "size", label: "Size" },
  { key: "type", label: "Type" },
  { key: "length", label: "Length" },
  { key: "quality", label: "Quality" },
  { key: "resolution", label: "Resolution" },
  { key: "codec", label: "Codec" },
  { key: "bitrate", label: "Bitrate" },
  { key: "created", label: "Date created" },
  { key: "modified", label: "Date modified" },
  { key: "path", label: "Folder path" },
];
const DEFAULT_COLUMNS = { name: true, size: true, type: true, length: true, quality: true, resolution: false, codec: false, bitrate: false, created: true, modified: true, path: true };
// Columns of the live duplicates window (during a scan), in display order.
const LIVE_COLUMNS = ["name", "type", "path", "size", "length", "quality", "resolution", "codec", "bitrate", "created", "modified"];
const LIVE_COLUMN_LABEL = { name: "File name", type: "File type", path: "File path", size: "Size", length: "Length", quality: "Quality", resolution: "Resolution", codec: "Codec", bitrate: "Bitrate", created: "Date created", modified: "Date modified" };
const DEFAULT_LIVE_COLUMNS = { name: true, type: true, path: true, size: true, length: true, quality: true, resolution: true, codec: true, bitrate: true, created: false, modified: false };
const KEEP_RULE_LABEL = { "newest-largest": "keep the newest file, then the largest", newest: "keep the newest file", oldest: "keep the oldest file", shortest: "keep the copy with the shortest path" };
const KEEP_RULES = ["newest-largest", "newest", "oldest", "shortest"];

const state = {
  folders: [],
  includeSubfolders: true,
  types: { video: true, audio: true, document: true, image: true, archive: true, other: true },
  files: [],
  fileMap: new Map(),
  groups: [],
  keepers: new Map(),
  nearGroups: [],
  nearKeepers: new Map(),
  selectedNearId: null,
  keepRule: "newest-largest",
  // Per-type keep rule. Empty string = use the main keepRule.
  keepRules: { video: "", audio: "", document: "", image: "", archive: "", other: "" },
  columns: { ...DEFAULT_COLUMNS },
  liveColumns: { ...DEFAULT_LIVE_COLUMNS },
  // Column sort of the results tables (not saved). key = column key or null, dir = 1 or -1.
  filesSort: { key: null, dir: 1 },
  groupSort: { key: null, dir: 1 },
  selectedGroupId: null,
  checked: new Set(),
  scanning: false,
  abort: null,
  removeMode: "quarantine",
  // True on Windows: the confirm window then offers "Send to the Recycle Bin".
  recycleBin: false,
  quarantineDir: "",
  mergeTarget: "",
  sortTarget: "",
  sortTypes: { video: true, audio: true, document: true, image: true, archive: true, other: true },
  exportFolder: "",
  exportName: "",
  excludeDirs: [],
  excludeFiles: [],
  // Recent finished scans: [{ folders: [...], includeSubfolders, at, startedAt, elapsedMs }], newest first.
  recentScans: [],
  // Time log: start and finish time of each process, newest first.
  activityLog: [],
  lastScan: null,
  // Live scan window state (not saved).
  liveDismissed: false,
  liveClosingSelf: false,
};

let visibleFileIds = [];
let pendingRemove = null;
let pendingPlan = null;
let browserPick = null;
let browserCwd = "";

// ------------------------------------------------------------------ prefs

function savePrefs() {
  try {
    localStorage.setItem("dupfinder-prefs", JSON.stringify({
      folders: state.folders,
      includeSubfolders: state.includeSubfolders,
      types: state.types,
      keepRule: state.keepRule,
      keepRules: state.keepRules,
      columns: state.columns,
      liveColumns: state.liveColumns,
      removeMode: state.removeMode,
      quarantineDir: state.quarantineDir,
      mergeTarget: state.mergeTarget,
      sortTarget: state.sortTarget,
      sortTypes: state.sortTypes,
      exportFolder: state.exportFolder,
      exportName: state.exportName,
      excludeDirs: state.excludeDirs,
      excludeFiles: state.excludeFiles,
      recentScans: state.recentScans.slice(0, 8),
      activityLog: state.activityLog.slice(0, 50),
    }));
  } catch { /* ignore */ }
}

function loadPrefs() {
  try {
    const raw = localStorage.getItem("dupfinder-prefs");
    if (!raw) return;
    const p = JSON.parse(raw);
    if (Array.isArray(p.folders)) state.folders = p.folders.filter((f) => typeof f === "string");
    if (typeof p.includeSubfolders === "boolean") state.includeSubfolders = p.includeSubfolders;
    if (p.types && typeof p.types === "object") Object.assign(state.types, p.types);
    if (KEEP_RULES.includes(p.keepRule)) state.keepRule = p.keepRule;
    if (p.keepRules && typeof p.keepRules === "object") {
      for (const cat of Object.keys(state.keepRules)) {
        if (KEEP_RULES.includes(p.keepRules[cat])) state.keepRules[cat] = p.keepRules[cat];
      }
    }
    if (p.columns && typeof p.columns === "object") {
      for (const c of COLUMNS) if (typeof p.columns[c.key] === "boolean") state.columns[c.key] = p.columns[c.key];
    }
    if (p.liveColumns && typeof p.liveColumns === "object") {
      for (const k of LIVE_COLUMNS) if (typeof p.liveColumns[k] === "boolean") state.liveColumns[k] = p.liveColumns[k];
    }
    if (["quarantine", "recycle", "delete"].includes(p.removeMode)) state.removeMode = p.removeMode;
    if (typeof p.quarantineDir === "string") state.quarantineDir = p.quarantineDir;
    if (typeof p.mergeTarget === "string") state.mergeTarget = p.mergeTarget;
    if (typeof p.sortTarget === "string") state.sortTarget = p.sortTarget;
    if (p.sortTypes && typeof p.sortTypes === "object") Object.assign(state.sortTypes, p.sortTypes);
    if (typeof p.exportFolder === "string") state.exportFolder = p.exportFolder;
    if (typeof p.exportName === "string") state.exportName = p.exportName;
    if (Array.isArray(p.excludeDirs)) state.excludeDirs = p.excludeDirs.filter((x) => typeof x === "string");
    if (Array.isArray(p.excludeFiles)) state.excludeFiles = p.excludeFiles.filter((x) => typeof x === "string");
    if (Array.isArray(p.recentScans)) {
      state.recentScans = p.recentScans
        .filter((e) => e && Array.isArray(e.folders) && e.folders.length && e.folders.every((f) => typeof f === "string"))
        .map((e) => ({ folders: e.folders.slice(), includeSubfolders: e.includeSubfolders !== false, at: Number(e.at) || 0, startedAt: Number(e.startedAt) || 0, elapsedMs: Number(e.elapsedMs) || 0 }))
        .slice(0, 8);
    }
    if (Array.isArray(p.activityLog)) {
      state.activityLog = p.activityLog
        .filter((e) => e && typeof e.name === "string")
        .map((e) => ({ name: e.name, start: Number(e.start) || 0, end: Number(e.end) || 0, result: typeof e.result === "string" ? e.result : "", ok: e.ok !== false }))
        .slice(0, 50);
    }
  } catch { /* ignore */ }
}

// ------------------------------------------------------------------ toast + progress

let toastTimer = null;
function showToast(message, kind = "") {
  const el = $("#toast");
  el.textContent = message;
  el.className = "toast " + kind;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, kind === "err" ? 6500 : 4200);
}

// Browsers use the words "Failed to fetch" when the app server cannot be reached.
// Give a message that says what to do instead.
function errText(err) {
  const msg = (err && err.message) || String(err || "");
  if (/failed to fetch|networkerror|load failed|network request failed/i.test(msg)) {
    return "Cannot reach the app. Check that the black app window is still open, then try again.";
  }
  return msg;
}

function setProgress(pct, text) {
  $("#progressWrap").hidden = false;
  $("#progressBar").style.width = Math.max(0, Math.min(100, pct)) + "%";
  if (text) $("#progressText").textContent = text;
}

// ------------------------------------------------------------------ time log

// Start and finish times from the server result, or local times when missing.
function serverTimes(data, fallbackStart) {
  const start = data && data.startedAt ? Date.parse(data.startedAt) : NaN;
  const end = data && data.finishedAt ? Date.parse(data.finishedAt) : NaN;
  return { start: start || fallbackStart, end: end || Date.now() };
}

// Add one process to the time log. Newest first; the last 50 are kept.
function logActivity(name, start, end, result, ok = true) {
  if (!start || !end) return;
  state.activityLog.unshift({ name, start, end, result: result || "", ok });
  if (state.activityLog.length > 50) state.activityLog.length = 50;
  savePrefs();
}

function renderActivity() {
  const body = $("#timelogBody");
  if (!body) return;
  const items = state.activityLog || [];
  if (!items.length) {
    body.innerHTML = `<p class="hint" style="margin-top:0">No processes yet. Run a scan or an action, then open this window again.</p>`;
    return;
  }
  body.innerHTML = `
    <p class="hint" style="margin-top:0">Start time, finish time and time taken for each process, newest first. The last 50 processes are kept in your browser settings. The log files (<code>logs/action-log.csv</code>, <code>merge_log.csv</code>, <code>sort_log.csv</code>) also hold the time of every change.</p>
    <div class="table-scroll" style="max-height:320px">
      <table class="data">
        <thead><tr><th>Process</th><th>Started</th><th>Finished</th><th>Took</th><th>Result</th></tr></thead>
        <tbody>${items.map((e) => `<tr>
          <td>${esc(e.name)}</td>
          <td class="num">${esc(fmtTime(e.start))}</td>
          <td class="num">${esc(fmtTime(e.end))}</td>
          <td class="num">${esc(fmtDur(e.end - e.start))}</td>
          <td>${esc(e.result || "")}</td>
        </tr>`).join("")}</tbody>
      </table>
    </div>`;
}

function openTimelog() {
  renderActivity();
  $("#timelogDlg").showModal();
}

// ------------------------------------------------------------------ folders

function renderFolders() {
  const wrap = $("#folderList");
  if (!state.folders.length) {
    wrap.innerHTML = `<div class="folder-empty">No folders yet. Click "Add folder" to choose a folder to scan.</div>`;
    return;
  }
  wrap.innerHTML = state.folders.map((f, i) =>
    `<span class="folder-chip" title="${esc(f)}"><span class="p">${esc(f)}</span><button type="button" data-remove-folder="${i}" title="Remove this folder from the list">&times;</button></span>`
  ).join("");
}

function defaultQuarantineDir() {
  if (state.quarantineDir) return state.quarantineDir;
  if (!state.folders.length) return "";
  const sep = sepOf(state.folders[0]);
  return state.folders[0].replace(/[\\/]+$/, "") + sep + "_quarantine";
}

// ------------------------------------------------------------------ folder browser

async function browseTo(p) {
  let data;
  try {
    const r = await fetch("/api/browse" + (p ? "?path=" + encodeURIComponent(p) : ""));
    data = await r.json();
  } catch (err) {
    data = { error: errText(err), path: p || "", parent: "", dirs: [], places: [] };
  }
  browserCwd = data.path || "";
  $("#browserPath").value = browserCwd;
  $("#browserUp").disabled = !data.parent;
  $("#browserUp").dataset.parent = data.parent || "";
  const errBox = $("#browserError");
  if (data.error) { errBox.hidden = false; errBox.textContent = data.error; } else { errBox.hidden = true; }
  $("#browserPlaces").innerHTML = (data.places || []).map((pl) => `<button type="button" class="place-btn" data-goto="${esc(pl.path)}">${esc(pl.name)}</button>`).join("");
  const dirs = data.dirs || [];
  $("#browserDirs").innerHTML = dirs.length
    ? dirs.map((d) => `<div class="dir-row" data-goto="${esc(d.path)}"><span class="ic">\u{1F4C1}</span><span>${esc(d.name)}</span></div>`).join("")
    : `<div class="dir-empty">No subfolders here. Click <b>Use this folder</b> to pick this folder.</div>`;
}

function openBrowser(title, initialPath, onPick) {
  browserPick = onPick;
  $("#browserTitle").textContent = title;
  $("#browserDlg").showModal();
  browseTo(initialPath || browserCwd || "");
}

// ------------------------------------------------------------------ scan

function computeSummary() {
  let extraCopies = 0, wastedBytes = 0;
  for (const g of state.groups) {
    const files = g.paths.map((p) => state.fileMap.get(p)).filter(Boolean);
    if (!files.length) continue;
    extraCopies += files.length - 1;
    wastedBytes += files[0].size * (files.length - 1);
  }
  return { files: state.files.length, groups: state.groups.length, nearGroups: state.nearGroups.length, extraCopies, wastedBytes };
}

function visibleColumns() {
  return COLUMNS.filter((c) => state.columns[c.key]);
}

// Value of one file for sorting by a column. Numbers compare as numbers, the rest as text.
function sortValue(colKey, f) {
  const info = f.info || {};
  switch (colKey) {
    case "name": return (f.name || "").toLowerCase();
    case "size": return f.size || 0;
    case "type": return f.type || "";
    case "length": return f.durationSec || 0;
    case "quality": return f.quality || "";
    case "resolution": return (info.width || 0) * (info.height || 0);
    case "codec": return [info.videoCodec, info.audioCodec].filter(Boolean).join(" / ").toLowerCase();
    case "bitrate": return info.bitrateKbps || 0;
    case "created": return f.created || 0;
    case "modified": return f.modified || 0;
    case "path": return (f.folder || "").toLowerCase();
  }
  return "";
}

function compareByColumn(sort, a, b) {
  const va = sortValue(sort.key, a), vb = sortValue(sort.key, b);
  const d = typeof va === "number" && typeof vb === "number"
    ? va - vb
    : String(va).localeCompare(String(vb), undefined, { numeric: true, sensitivity: "base" });
  return d * sort.dir;
}

// One click on a column header sorts by that column. A second click reverses the order.
function toggleColumnSort(sort, key) {
  if (sort.key === key) sort.dir = -sort.dir;
  else { sort.key = key; sort.dir = 1; }
}

function sortHeaderCell(sort, colKey, label) {
  const active = sort.key === colKey;
  const arrow = active ? (sort.dir === 1 ? " \u25B2" : " \u25BC") : "";
  const tip = "Click to sort by this column. Click again to reverse the order. Right-click to add or hide columns.";
  return `<th class="sortable${active ? " sorted" : ""}" data-sort="${colKey}" title="${tip}">${esc(label)}${arrow}</th>`;
}

/** One table cell for a column and a file. */
function columnCell(colKey, f, isKeeper) {
  const info = f.info || {};
  switch (colKey) {
    case "name":
      return `<td class="name-cell">${esc(f.name)}${isKeeper ? '<span class="keep-tag">KEEP</span>' : ""}</td>`;
    case "size":
      return `<td class="num">${esc(f.sizeText)}</td>`;
    case "type":
      return `<td>${esc(f.type)}</td>`;
    case "length":
      return `<td class="num">${esc(f.duration || "\u2014")}</td>`;
    case "quality":
      return `<td class="q">${esc(f.quality || "\u2014")}</td>`;
    case "resolution":
      return `<td class="num">${esc(info.width && info.height ? `${info.width} \u00d7 ${info.height}${f.resolution ? ` (${f.resolution})` : ""}` : "\u2014")}</td>`;
    case "codec": {
      const codecs = [info.videoCodec, info.audioCodec].filter(Boolean).join(" / ");
      return `<td>${esc(codecs || "\u2014")}</td>`;
    }
    case "bitrate":
      return `<td class="num">${esc(info.bitrateKbps ? fmtCount(info.bitrateKbps) + " kbps" : "\u2014")}</td>`;
    case "created":
      return `<td class="num">${esc(fmtDate(f.created))}</td>`;
    case "modified":
      return `<td class="num">${esc(fmtDate(f.modified))}</td>`;
    case "path":
      return `<td class="path" title="${esc(f.path)}">${esc(f.folder)}</td>`;
  }
  return "<td></td>";
}

function openColumnsDialog() {
  $("#columnsBody").innerHTML = COLUMNS.map((c) =>
    `<label class="check"><input type="checkbox" data-col="${c.key}" ${state.columns[c.key] ? "checked" : ""}> ${esc(c.label)}</label>`
  ).join("");
  $("#columnsDlg").showModal();
}

// The keep rule for one file type: its own rule, or the main rule if none is set.
function ruleForCategory(cat) {
  const own = state.keepRules[cat];
  return KEEP_RULES.includes(own) ? own : state.keepRule;
}

function pickKeeper(files) {
  const rule = ruleForCategory(files[0] && files[0].category);
  const sorted = [...files].sort((a, b) => {
    if (rule === "newest-largest") {
      return (b.modified - a.modified) || (b.size - a.size) || (a.path.length - b.path.length) || a.path.localeCompare(b.path);
    }
    if (rule === "newest") return (b.modified - a.modified) || (b.size - a.size) || (a.path.length - b.path.length) || a.path.localeCompare(b.path);
    if (rule === "oldest") return (a.modified - b.modified) || (b.size - a.size) || (a.path.length - b.path.length) || a.path.localeCompare(b.path);
    return (a.path.length - b.path.length) || (b.size - a.size) || a.path.localeCompare(b.path);
  });
  return sorted[0].id;
}

function computeKeepers(force = false) {
  for (const g of state.groups) {
    if (!force && g.paths.includes(state.keepers.get(g.id))) continue;
    const files = g.paths.map((p) => state.fileMap.get(p)).filter(Boolean);
    if (files.length) state.keepers.set(g.id, pickKeeper(files));
  }
}

// For near-identical versions, suggest the best quality copy to keep: largest
// file, then newest, then shortest path. This is only a suggestion; the user can pick another.
function pickNearKeeper(files) {
  const sorted = [...files].sort((a, b) => (b.size - a.size) || (b.modified - a.modified) || (a.path.length - b.path.length) || a.path.localeCompare(b.path));
  return sorted[0].id;
}

function computeNearKeepers(force = false) {
  for (const g of state.nearGroups) {
    if (!force && g.paths.includes(state.nearKeepers.get(g.id))) continue;
    const files = g.paths.map((p) => state.fileMap.get(p)).filter(Boolean);
    if (files.length) state.nearKeepers.set(g.id, pickNearKeeper(files));
  }
}

function updateProgress(ev) {
  const left = (pct) => timeLeftText(state.scanStartedAt, pct);
  const setPct = (pct) => { state.scanPct = pct; };
  const show = (pct, text) => { setPct(pct); setProgress(pct, text); if ($("#liveScanDlg").open) $("#liveScanTitle").textContent = liveScanTitle(); };
  if (ev.phase === "listing") { show(3, withPct(3, ev.text || "Listing files...") + left(3)); return; }
  if (ev.phase === "metadata") {
    const pct = ev.total ? 3 + 32 * (ev.done / ev.total) : 15;
    show(pct, withPct(pct, ev.text || "Reading details...") + left(pct));
    return;
  }
  if (ev.phase === "hashing") {
    const pct = ev.total ? 37 + 62 * (ev.done / ev.total) : 99;
    show(pct, withPct(pct, ev.text || "Comparing...") + left(pct));
  }
}

// Put the percentage at the start of the progress text, for example "42% · Reading details...".
// It comes first so a long line that is cut off still shows the percentage.
function withPct(pct, text) {
  return `${Math.max(0, Math.min(100, Math.round(pct)))}% \u00b7 ${text}`;
}

// Time needed to complete, from the time already used and the percentage done.
// Gives "" when too little time has passed to make a good guess.
function timeLeftText(startedAt, pct) {
  if (!startedAt || pct < 3 || pct >= 100) return "";
  const elapsed = Date.now() - startedAt;
  if (elapsed < 1200) return "";
  const sec = Math.round((elapsed * (100 - pct)) / pct / 1000);
  if (sec < 5) return " \u00b7 almost done";
  if (sec < 60) return ` \u00b7 about ${sec} sec left`;
  const min = Math.ceil(sec / 60);
  if (min < 60) return ` \u00b7 about ${min} min left`;
  return min % 60 === 0
    ? ` \u00b7 about ${min / 60} h left`
    : ` \u00b7 about ${Math.floor(min / 60)} h ${min % 60} min left`;
}

// ------------------------------------------------------------------ live duplicates while scanning

function closeLiveScan() {
  const dlg = $("#liveScanDlg");
  if (!dlg.open) return;
  state.liveClosingSelf = true;
  dlg.close();
}

function updateLiveButton() {
  const btn = $("#btnLiveScan");
  if (!btn) return;
  btn.hidden = !state.scanning || !state.groups.length;
  btn.textContent = `Found duplicates (${state.groups.length})`;
}

// One cell of the live table. The path column shows the full file path.
function liveCell(key, f, isKeeper) {
  if (key === "path") return `<td class="path" title="${esc(f.path)}">${esc(f.path)}</td>`;
  return columnCell(key, f, isKeeper);
}

// One group as HTML for the live window. The keep rule marks the KEEP copy.
function liveGroupHtml(g) {
  const files = g.paths.map((p) => state.fileMap.get(p)).filter(Boolean);
  if (!files.length) return "";
  const keeper = pickKeeper(files);
  const icon = CAT_ICON[g.category] || CAT_ICON.other;
  const cols = LIVE_COLUMNS.filter((k) => state.liveColumns[k]);
  return `<div class="live-group">
    <div class="live-head">${icon} <b>${esc(plural(files.length, "copy", "copies"))}</b> \u00b7 ${esc(files[0].sizeText)} each \u00b7 ${esc(fmtSize(files[0].size * (files.length - 1)))} can be freed</div>
    <div class="table-scroll">
      <table class="data live-table">
        <thead><tr><th class="radio-cell">Remove</th>${cols.map((k) => `<th title="Right-click to add or hide columns">${esc(LIVE_COLUMN_LABEL[k])}</th>`).join("")}</tr></thead>
        <tbody>${files.map((f) => `<tr class="${f.id === keeper ? "kept" : ""}">
          <td class="radio-cell"><input type="checkbox" data-live-check="${esc(f.id)}" ${state.checked.has(f.id) ? "checked" : ""} title="Tick to select this copy"></td>
          ${cols.map((k) => liveCell(k, f, f.id === keeper)).join("")}
        </tr>`).join("")}</tbody>
      </table>
    </div>
  </div>`;
}

// ------------------------------------------------------------------ right-click column menu

let colMenuScope = null;

function openColumnMenu(x, y, scope, anchor) {
  colMenuScope = scope;
  const menu = $("#colMenu");
  const keys = scope === "live" ? LIVE_COLUMNS : COLUMNS.map((c) => c.key);
  const labelOf = (k) => (scope === "live" ? LIVE_COLUMN_LABEL[k] : (COLUMNS.find((c) => c.key === k) || {}).label) || k;
  const map = scope === "live" ? state.liveColumns : state.columns;
  menu.innerHTML = `<div class="col-menu-title">Columns: click to show or hide</div>` + keys.map((k) =>
    `<label class="col-menu-item"><input type="checkbox" data-col-toggle="${k}" ${map[k] ? "checked" : ""}> ${esc(labelOf(k))}</label>`
  ).join("");
  // Inside an open dialog the menu must sit in the same top layer, above the dialog.
  const host = (anchor && anchor.closest("dialog")) || document.body;
  if (menu.parentElement !== host) host.appendChild(menu);
  menu.hidden = false;
  const r = menu.getBoundingClientRect();
  menu.style.left = Math.max(8, Math.min(x, window.innerWidth - r.width - 8)) + "px";
  menu.style.top = Math.max(8, Math.min(y, window.innerHeight - r.height - 8)) + "px";
}

function closeColumnMenu() {
  const menu = $("#colMenu");
  if (menu && !menu.hidden) { menu.hidden = true; colMenuScope = null; }
}

// Title of the live duplicates window: the scan percentage comes first.
function liveScanTitle() {
  const groups = state.groups || [];
  const found = `${plural(groups.length, "duplicate group", "duplicate groups")} found so far`;
  if (state.scanning) {
    const pct = Math.round(state.scanPct || 0);
    return `Scanning ${pct}%: ${found}`;
  }
  return groups.length ? `Scan finished: ${plural(groups.length, "duplicate group", "duplicate groups")}` : "Scan finished: no duplicates found";
}

// Show the duplicate groups found so far. Groups come from the scan stream.
function renderLiveScan() {
  const body = $("#liveScanBody");
  if (!body) return;
  const scanning = state.scanning;
  const groups = state.groups || [];
  $("#liveScanTitle").textContent = liveScanTitle();
  $("#liveScanStop").hidden = !scanning;
  $("#liveScanStop").disabled = false;
  const sel = state.checked.size;
  $("#liveScanInfo").textContent = sel ? `${plural(sel, "file", "files")} ticked` : "";
  if (!groups.length) {
    body.innerHTML = `<p class="hint" style="margin-top:0">${scanning
      ? "Looking for duplicates... Groups appear here as soon as they are found."
      : "No duplicate files found. Every scanned file has different content."}</p>`;
    return;
  }
  // The ticked files come from state.checked, so a new group can be drawn at once.
  body.innerHTML = `<p class="hint" style="margin-top:0">Duplicate groups appear here as soon as the scan finds them. Tick the copies you want to remove. The ticked files stay selected in the <b>All files</b> tab when the scan ends. Nothing is removed until you confirm. <b>Right-click a column header</b> to add or hide columns.</p>${groups.map(liveGroupHtml).join("")}`;
}

function openLiveScan() {
  state.liveDismissed = false;
  renderLiveScan();
  $("#liveScanDlg").showModal();
}

function handleScanEvent(ev, ui) {
  switch (ev.type) {
    case "warning": ui.warnings.push(ev.message); break;
    case "error": ui.error = ev.message; break;
    case "file":
      state.files.push(ev.file);
      state.fileMap.set(ev.file.id, ev.file);
      $("#tabFileCount").textContent = fmtCount(state.files.length);
      break;
    case "group": {
      // A group can be sent again with the same id when another copy joins it.
      const i = state.groups.findIndex((x) => x.id === ev.group.id);
      if (i >= 0) state.groups[i] = ev.group; else state.groups.push(ev.group);
      updateLiveButton();
      if (!$("#liveScanDlg").open && !state.liveDismissed) openLiveScan();
      else renderLiveScan();
      break;
    }
    case "near-group": state.nearGroups.push(ev.group); break;
    case "progress": updateProgress(ev); break;
    case "done":
      ui.summary = ev.summary;
      // Same order as the results list: most wasted space first.
      state.groups.sort((a, b) => b.size * (b.paths.length - 1) - a.size * (a.paths.length - 1));
      if ($("#liveScanDlg").open) renderLiveScan();
      break;
  }
}

async function startScan() {
  if (state.scanning) return;
  if (!state.folders.length) { showToast("Add at least one folder first.", "warn"); return; }
  if (!Object.values(state.types).some(Boolean)) { showToast("Turn on at least one file type.", "warn"); return; }

  const t0 = Date.now();
  state.scanning = true;
  state.abort = new AbortController();
  state.files = [];
  state.fileMap = new Map();
  state.groups = [];
  state.keepers = new Map();
  state.nearGroups = [];
  state.nearKeepers = new Map();
  state.selectedNearId = null;
  state.checked = new Set();
  state.selectedGroupId = null;
  closeLiveScan();
  state.liveDismissed = false;
  $("#btnLiveScan").hidden = true;
  $("#results").hidden = true;
  $("#btnScan").disabled = true;
  $("#btnStop").hidden = false;
  state.scanStartedAt = t0;
  state.scanPct = 1;
  setProgress(1, "1% \u00b7 Starting scan...");
  $("#tabFileCount").textContent = "0";
  $("#tabGroupCount").textContent = "0";
  $("#tabNearCount").textContent = "0";
  $("#btnExport").disabled = true;

  const ui = { summary: null, error: null, warnings: [], stopped: false };
  try {
    const res = await fetch("/api/scan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ folders: state.folders, includeSubfolders: state.includeSubfolders, types: state.types, excludeDirs: state.excludeDirs, excludeFiles: state.excludeFiles }),
      signal: state.abort.signal,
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
        handleScanEvent(ev, ui);
      }
    }
  } catch (err) {
    if (err.name === "AbortError") ui.stopped = true;
    else ui.error = errText(err);
  } finally {
    state.scanning = false;
    state.abort = null;
    $("#btnScan").disabled = false;
    $("#btnStop").hidden = true;
    $("#progressWrap").hidden = true;
  }

  const tEnd = Date.now();
  updateLiveButton();
  if (ui.error && !ui.summary) {
    closeLiveScan();
    logActivity("Scan", t0, tEnd, "Failed: " + ui.error, false);
    showToast(ui.error, "err");
    return;
  }
  if (ui.stopped || !ui.summary) {
    closeLiveScan();
    state.files = [];
    state.fileMap = new Map();
    state.groups = [];
    state.checked = new Set();
    logActivity("Scan", t0, tEnd, ui.stopped ? "Stopped by you" : "Failed", !ui.stopped);
    showToast(ui.stopped ? "Scan stopped." : "Scan failed.", "warn");
    return;
  }
  if (ui.warnings.length) showToast(ui.warnings[0], "warn");
  state.summary = ui.summary;
  const scanStart = Date.parse(ui.summary.startedAt) || t0;
  const scanEnd = Date.parse(ui.summary.finishedAt) || tEnd;
  state.lastScan = { startedAt: scanStart, finishedAt: scanEnd, elapsedMs: ui.summary.elapsedMs || (scanEnd - scanStart) };
  computeKeepers(true);
  computeNearKeepers(true);
  state.selectedGroupId = state.groups.length ? state.groups[0].id : null;
  state.selectedNearId = state.nearGroups.length ? state.nearGroups[0].id : null;
  // Update the live window to its finished state (if it is still open).
  if ($("#liveScanDlg").open) renderLiveScan();
  $("#results").hidden = false;
  showLastScan(false);
  addRecentScan();
  switchTab("groups");
  renderAll();
  const nearText = state.nearGroups.length ? `, ${plural(state.nearGroups.length, "near-identical group", "near-identical groups")}` : "";
  const cacheText = state.summary.hashCacheHits ? `, ${plural(state.summary.hashCacheHits, "hash", "hashes")} reused from cache` : "";
  logActivity("Scan", scanStart, scanEnd, `${plural(state.summary.files, "file", "files")}, ${plural(state.groups.length, "duplicate group", "duplicate groups")}${nearText}${cacheText}`, true);
  if (state.groups.length || state.nearGroups.length) showToast(`Scan finished: ${fmtCount(state.summary.files)} files, ${fmtCount(state.groups.length)} duplicate groups${nearText}.`, "ok");
  else showToast(`Scan finished: ${fmtCount(state.summary.files)} files, no duplicates found.`, "ok");
}

function stopScan() {
  if (state.abort) state.abort.abort();
}

// Line above the results: when the last scan finished and how long it took.
function showLastScan(restored) {
  const ls = state.lastScan;
  const lastEl = $("#lastScanText");
  if (!lastEl || !ls) return;
  lastEl.textContent = `Last scan: finished ${fmtTime(ls.finishedAt)} \u00b7 took ${fmtDur(ls.elapsedMs)}${restored ? " \u00b7 saved result" : ""}`;
  const cacheNote = state.summary && state.summary.hashCacheHits ? `\nHashes reused from cache: ${fmtCount(state.summary.hashCacheHits)}` : "";
  lastEl.title = `Started: ${fmtTime(ls.startedAt)}\nFinished: ${fmtTime(ls.finishedAt)}\nTime: ${fmtDur(ls.elapsedMs)}${restored ? "\nThis result was saved by the last scan and loaded again." : ""}${cacheNote}`;
}

// ------------------------------------------------------------------ saved last scan

// Load the result of the last finished scan from the app server. It is kept on
// disk, so it is still here after a page reload or an app restart.
async function loadSavedScan() {
  if (state.scanning || state.files.length) return;
  let data;
  try {
    const r = await fetch("/api/last-scan");
    data = await r.json();
  } catch { return; }
  const saved = data && data.scan;
  if (!saved || !Array.isArray(saved.files) || state.scanning || state.files.length) return;
  const files = saved.files.filter((f) => f && typeof f.id === "string");
  if (!files.length) return;
  state.files = files;
  state.fileMap = new Map(files.map((f) => [f.id, f]));
  state.groups = (Array.isArray(saved.groups) ? saved.groups : [])
    .map((g) => ({ ...g, paths: (g.paths || []).filter((p) => state.fileMap.has(p)) }))
    .filter((g) => g.paths.length > 1);
  state.nearGroups = (Array.isArray(saved.nearGroups) ? saved.nearGroups : [])
    .map((g) => ({ ...g, paths: (g.paths || []).filter((p) => state.fileMap.has(p)) }))
    .filter((g) => g.paths.length > 1);
  state.keepers = new Map();
  state.nearKeepers = new Map();
  computeKeepers(true);
  computeNearKeepers(true);
  state.selectedGroupId = state.groups.length ? state.groups[0].id : null;
  state.selectedNearId = state.nearGroups.length ? state.nearGroups[0].id : null;
  state.checked = new Set();
  const s = saved.summary || {};
  state.summary = s;
  state.lastScan = {
    startedAt: s.startedAt ? Date.parse(s.startedAt) || 0 : 0,
    finishedAt: s.finishedAt ? Date.parse(s.finishedAt) || 0 : 0,
    elapsedMs: s.elapsedMs || 0,
  };
  // If step 1 has no folders, use the folders of the saved scan again.
  if (!state.folders.length && Array.isArray(saved.folders) && saved.folders.length) {
    state.folders = saved.folders.filter((f) => typeof f === "string");
    savePrefs();
    renderFolders();
    renderMergeSources();
  }
  $("#results").hidden = false;
  showLastScan(true);
  renderAll();
}

// ------------------------------------------------------------------ render: summary, groups

function renderSummary() {
  const s = computeSummary();
  $("#summary").innerHTML = `
    <div class="tile"><div class="v">${fmtCount(s.files)}</div><div class="l">Files scanned</div></div>
    <div class="tile ${s.groups ? "warn" : "good"}"><div class="v">${fmtCount(s.groups)}</div><div class="l">Duplicate groups</div></div>
    <div class="tile ${s.nearGroups ? "warn" : "good"}"><div class="v">${fmtCount(s.nearGroups)}</div><div class="l">Near-identical groups</div></div>
    <div class="tile ${s.extraCopies ? "warn" : "good"}"><div class="v">${fmtCount(s.extraCopies)}</div><div class="l">Extra copies you can remove</div></div>
    <div class="tile ${s.wastedBytes ? "warn" : "good"}"><div class="v">${fmtSize(s.wastedBytes)}</div><div class="l">Space you can free</div></div>`;
}

function renderTabsCounts() {
  $("#tabGroupCount").textContent = fmtCount(state.groups.length);
  $("#tabNearCount").textContent = fmtCount(state.nearGroups.length);
  $("#tabFileCount").textContent = fmtCount(state.files.length);
  $("#btnExport").disabled = !state.files.length;
}

function renderGroupList() {
  const list = $("#groupList");
  if (!state.groups.length) {
    list.innerHTML = `<div class="group-empty">\u2705 No duplicate files found.<br>Every scanned file has different content.</div>`;
    return;
  }
  const q = $("#groupSearch").value.trim().toLowerCase();
  const groups = state.groups.filter((g) => !q || g.paths.some((p) => (state.fileMap.get(p)?.name || "").toLowerCase().includes(q)));
  if (!groups.length) {
    list.innerHTML = `<div class="group-empty">No duplicate group matches your search.</div>`;
    return;
  }
  list.innerHTML = groups.map((g) => {
    const files = g.paths.map((p) => state.fileMap.get(p)).filter(Boolean);
    if (!files.length) return "";
    const keeper = state.fileMap.get(state.keepers.get(g.id)) || files[0];
    const extra = files.length - 1;
    const icon = CAT_ICON[g.category] || CAT_ICON.other;
    return `<div class="group-item ${g.id === state.selectedGroupId ? "active" : ""}" data-group="${esc(g.id)}">
      <div class="group-icon">${icon}</div>
      <div style="min-width:0;flex:1">
        <div class="t" title="${esc(keeper.name)}">${esc(keeper.name)}</div>
        <div class="m">${files.length} copies \u00b7 ${esc(keeper.sizeText)} each</div>
        <div class="free">${esc(fmtSize(keeper.size * extra))} can be freed</div>
      </div>
    </div>`;
  }).join("");
}

function renderGroupDetail() {
  const el = $("#groupDetail");
  const g = state.groups.find((x) => x.id === state.selectedGroupId);
  if (!g) {
    el.innerHTML = state.groups.length
      ? `<div class="gd-empty">\u{1F448} Select a duplicate group on the left to see its copies.</div>`
      : `<div class="gd-empty"><div class="big-ico">\u2705</div><div style="font-weight:600;color:var(--text);font-size:15px">No duplicates found</div><div>All scanned files have different content.</div></div>`;
    return;
  }
  const files = g.paths.map((p) => state.fileMap.get(p)).filter(Boolean);
  if (!files.length) { el.innerHTML = ""; return; }
  const keeperPath = state.keepers.get(g.id) || files[0].id;
  const keeper = state.fileMap.get(keeperPath) || files[0];
  const gsort = state.groupSort;
  const sorted = [...files].sort((a, b) => {
    if (gsort.key) {
      const d = compareByColumn(gsort, a, b);
      if (d) return d;
    }
    if (a.id === keeperPath) return -1;
    if (b.id === keeperPath) return 1;
    return a.folder.localeCompare(b.folder) || a.name.localeCompare(b.name);
  });
  const extra = files.length - 1;
  const bytes = keeper.size * extra;
  const icon = CAT_ICON[g.category] || CAT_ICON.other;
  const cols = visibleColumns();

  el.innerHTML = `
    <div class="gd-head">
      <div class="group-icon">${icon}</div>
      <div style="min-width:0">
        <div class="gd-title">${esc(keeper.name)}</div>
        <div class="gd-sub">${esc(keeper.type)} \u00b7 ${files.length} identical copies \u00b7 ${esc(keeper.sizeText)} each</div>
      </div>
    </div>
    <div class="gd-identical">\u2713 Content is identical in every copy (SHA-256: ${esc(g.id.slice(0, 16))}...)</div>
    <div class="table-scroll">
      <table class="data">
        <thead>
          <tr>
            <th class="radio-cell" title="Pick the copy to keep">Keep</th>
            ${cols.map((c) => sortHeaderCell(gsort, c.key, c.label)).join("")}
          </tr>
        </thead>
        <tbody>
          ${sorted.map((f) => `
            <tr class="${f.id === keeperPath ? "kept" : ""}">
              <td class="radio-cell"><input type="radio" name="keepRadio" value="${esc(f.id)}" ${f.id === keeperPath ? "checked" : ""} title="Keep this copy"></td>
              ${cols.map((c) => columnCell(c.key, f, f.id === keeperPath)).join("")}
            </tr>`).join("")}
        </tbody>
      </table>
    </div>
    <div class="gd-actions">
      <button class="btn danger" id="btnRemoveOthers" ${extra ? "" : "disabled"}>Remove ${extra} other cop${extra === 1 ? "y" : "ies"} (${esc(fmtSize(bytes))})</button>
      <button class="btn outline" id="btnCompareGroup">Compare copies side by side</button>
      <button class="btn outline" id="btnGroupCols">Columns...</button>
    </div>
    <p class="hint">Click a radio button in the <b>Keep</b> column to choose the copy to keep. Other copies go to the quarantine folder first, or to the Recycle Bin (Windows) or permanent delete if you pick those options. Scroll sideways if the table is wider than the window.</p>`;

  el.dataset.keeper = keeperPath;
  el.dataset.group = g.id;

  $("#btnRemoveOthers", el).addEventListener("click", () => {
    removePaths(sorted.filter((f) => f.id !== keeperPath).map((f) => f.id), state.removeMode);
  });
  $("#btnCompareGroup", el).addEventListener("click", () => openCompare(sorted));
  $("#btnGroupCols", el).addEventListener("click", openColumnsDialog);
  $$('input[name="keepRadio"]', el).forEach((r) => r.addEventListener("change", () => {
    if (!r.checked) return;
    state.keepers.set(g.id, r.value);
    renderGroupList();
    renderGroupDetail();
  }));
}

// ------------------------------------------------------------------ render: near-identical groups

function renderNearList() {
  const list = $("#nearList");
  if (!state.nearGroups.length) {
    list.innerHTML = `<div class="group-empty">No near-identical files found.<br>No videos or songs share a length with another quality or size.</div>`;
    return;
  }
  const q = $("#nearSearch").value.trim().toLowerCase();
  const groups = state.nearGroups.filter((g) => !q || g.paths.some((p) => (state.fileMap.get(p)?.name || "").toLowerCase().includes(q)));
  if (!groups.length) {
    list.innerHTML = `<div class="group-empty">No near-identical group matches your search.</div>`;
    return;
  }
  list.innerHTML = groups.map((g) => {
    const files = g.paths.map((p) => state.fileMap.get(p)).filter(Boolean);
    if (!files.length) return "";
    const keeper = state.fileMap.get(state.nearKeepers.get(g.id)) || files[0];
    const icon = CAT_ICON[g.category] || CAT_ICON.other;
    const resList = [...new Set(files.map((f) => f.resolution).filter((r) => r && r !== "\u2014"))];
    const qualityText = resList.length > 1 ? resList.join(" / ") : `${files.length} versions`;
    return `<div class="group-item ${g.id === state.selectedNearId ? "active" : ""}" data-near="${esc(g.id)}">
      <div class="group-icon">${icon}</div>
      <div style="min-width:0;flex:1">
        <div class="t" title="${esc(keeper.name)}">${esc(keeper.name)}</div>
        <div class="m">${files.length} versions \u00b7 ${esc(g.duration)} long</div>
        <div class="free">${esc(qualityText)}</div>
      </div>
    </div>`;
  }).join("");
}

function renderNearDetail() {
  const el = $("#nearDetail");
  const g = state.nearGroups.find((x) => x.id === state.selectedNearId);
  if (!g) {
    el.innerHTML = state.nearGroups.length
      ? `<div class="gd-empty">\u{1F448} Select a near-identical group on the left to see its versions.</div>`
      : `<div class="gd-empty"><div class="big-ico">\u{1F50D}</div><div style="font-weight:600;color:var(--text);font-size:15px">No near-identical files found</div><div>The scan found no videos or songs with a close length and a different quality or size.</div></div>`;
    return;
  }
  const files = g.paths.map((p) => state.fileMap.get(p)).filter(Boolean);
  if (!files.length) { el.innerHTML = ""; return; }
  const keeperPath = state.nearKeepers.get(g.id) || files[0].id;
  const keeper = state.fileMap.get(keeperPath) || files[0];
  const sorted = [...files].sort((a, b) => {
    if (a.id === keeperPath) return -1;
    if (b.id === keeperPath) return 1;
    return b.size - a.size || a.folder.localeCompare(b.folder) || a.name.localeCompare(b.name);
  });
  const extra = files.length - 1;
  const bytes = sorted.filter((f) => f.id !== keeperPath).reduce((s, f) => s + f.size, 0);
  const icon = CAT_ICON[g.category] || CAT_ICON.other;
  const cols = visibleColumns();

  el.innerHTML = `
    <div class="gd-head">
      <div class="group-icon">${icon}</div>
      <div style="min-width:0">
        <div class="gd-title">${esc(keeper.name)}</div>
        <div class="gd-sub">${esc(keeper.type)} \u00b7 ${files.length} versions \u00b7 length ${esc(g.duration)} \u00b7 different quality or size</div>
      </div>
    </div>
    <div class="gd-near">\u26A0 Not exact copies. Likely the same content in another quality. Compare first: equal length can also be a coincidence.</div>
    <div class="table-scroll">
      <table class="data">
        <thead>
          <tr>
            <th class="radio-cell" title="Pick the version to keep">Keep</th>
            ${cols.map((c) => `<th>${esc(c.label)}</th>`).join("")}
          </tr>
        </thead>
        <tbody>
          ${sorted.map((f) => `
            <tr class="${f.id === keeperPath ? "kept" : ""}">
              <td class="radio-cell"><input type="radio" name="nearKeepRadio" value="${esc(f.id)}" ${f.id === keeperPath ? "checked" : ""} title="Keep this version"></td>
              ${cols.map((c) => columnCell(c.key, f, f.id === keeperPath)).join("")}
            </tr>`).join("")}
        </tbody>
      </table>
    </div>
    <div class="gd-actions">
      <button class="btn danger" id="btnRemoveNear" ${extra ? "" : "disabled"}>Remove ${extra} other version${extra === 1 ? "" : "s"} (${esc(fmtSize(bytes))})</button>
      <button class="btn outline" id="btnCompareNear">Compare versions side by side</button>
      <button class="btn outline" id="btnNearCols">Columns...</button>
    </div>
    <p class="hint">The suggested copy to keep is the largest file (best quality). Click a radio button to choose another. Removed versions go to the quarantine folder first, or to the Recycle Bin (Windows) or permanent delete if you pick those options. Nothing is removed without your confirmation.</p>`;

  el.dataset.group = g.id;

  $("#btnRemoveNear", el).addEventListener("click", () => {
    removePaths(sorted.filter((f) => f.id !== keeperPath).map((f) => f.id), state.removeMode);
  });
  $("#btnCompareNear", el).addEventListener("click", () => openCompare(sorted));
  $("#btnNearCols", el).addEventListener("click", openColumnsDialog);
  $$('input[name="nearKeepRadio"]', el).forEach((r) => r.addEventListener("change", () => {
    if (!r.checked) return;
    state.nearKeepers.set(g.id, r.value);
    renderNearList();
    renderNearDetail();
  }));
}

// ------------------------------------------------------------------ render: all files table

// Size choices for the All files tab. Each one is a simple limit on the file size.
const SIZE_FILTERS = {
  xl: (size) => size > 1024 * 1024 * 1024, // over 1 GB
  l: (size) => size > 500 * 1024 * 1024, // over 500 MB
  m: (size) => size > 200 * 1024 * 1024, // over 200 MB
  s: (size) => size > 1024 * 1024, // over 1 MB
  xs: (size) => size < 1024 * 1024, // under 1 MB
};

function renderFilesTable() {
  const wrap = $("#filesTableWrap");
  if (!state.files.length) {
    wrap.innerHTML = `<div class="dir-empty">No files.</div>`;
    visibleFileIds = [];
    updateFileButtons();
    return;
  }
  const q = $("#fileSearch").value.trim().toLowerCase();
  const cat = $("#fileTypeFilter").value;
  const res = $("#fileResFilter").value;
  const sizeKey = $("#fileSizeFilter").value;
  const sizeOk = SIZE_FILTERS[sizeKey] || null;
  const fsort = state.filesSort;
  let rows = state.files.filter((f) =>
    (!cat || f.category === cat) &&
    (!res || f.resolutionBucket === res) &&
    (!sizeOk || sizeOk(f.size)) &&
    (!q || f.name.toLowerCase().includes(q) || f.folder.toLowerCase().includes(q) || (f.quality || "").toLowerCase().includes(q) || (f.resolution || "").toLowerCase() === q));
  if (fsort.key) {
    rows = [...rows].sort((a, b) => compareByColumn(fsort, a, b) || a.path.localeCompare(b.path));
  }
  visibleFileIds = rows.map((f) => f.id);
  $("#filesHint").textContent = `${fmtCount(rows.length)} of ${fmtCount(state.files.length)} files shown. Tick files to compare them, or to remove them.`;

  const cols = visibleColumns();
  wrap.innerHTML = `<table class="data">
    <thead>
      <tr>
        <th class="radio-cell"><input type="checkbox" id="chkAllFiles" title="Select all shown files"></th>
        ${cols.map((c) => sortHeaderCell(fsort, c.key, c.label)).join("")}
      </tr>
    </thead>
    <tbody>
      ${rows.map((f) => `
        <tr data-id="${esc(f.id)}" class="${state.checked.has(f.id) ? "kept" : ""}">
          <td class="radio-cell"><input type="checkbox" class="file-check" data-id="${esc(f.id)}" ${state.checked.has(f.id) ? "checked" : ""}></td>
          ${cols.map((c) => columnCell(c.key, f, false)).join("")}
        </tr>`).join("")}
    </tbody>
  </table>`;

  const all = $("#chkAllFiles", wrap);
  if (all) {
    const checkedVisible = rows.filter((f) => state.checked.has(f.id)).length;
    all.checked = rows.length > 0 && checkedVisible === rows.length;
    all.indeterminate = checkedVisible > 0 && checkedVisible < rows.length;
  }
  updateFileButtons();
}

function updateFileButtons() {
  const n = state.checked.size;
  $("#btnCompareFiles").disabled = n < 2 || n > 4;
  $("#btnQuarantineFiles").disabled = n === 0;
  $("#btnDeleteFiles").disabled = n === 0;
  $("#btnCompareFiles").textContent = n ? `Compare selected (${n})` : "Compare selected";
  $("#btnQuarantineFiles").textContent = n ? `Move to quarantine (${n})` : "Move selected to quarantine";
  $("#btnDeleteFiles").textContent = n ? `Delete permanently (${n})` : "Delete selected";
}

// ------------------------------------------------------------------ render all

function renderAll() {
  renderSummary();
  renderTabsCounts();
  renderGroupList();
  renderGroupDetail();
  renderNearList();
  renderNearDetail();
  renderFilesTable();
  renderMergeSources();
  renderSortPanel();
  updateRemoveAllButton();
}

function switchTab(name) {
  $$(".tab").forEach((t) => t.classList.toggle("active", t.dataset.tab === name));
  document.getElementById("panel-groups").hidden = name !== "groups";
  document.getElementById("panel-near").hidden = name !== "near";
  document.getElementById("panel-files").hidden = name !== "files";
  document.getElementById("panel-merge").hidden = name !== "merge";
  document.getElementById("panel-sort").hidden = name !== "sort";
  if (name === "merge") renderMergeSources();
  if (name === "sort") renderSortPanel();
  if (name === "near") { renderNearList(); renderNearDetail(); }
}

// ------------------------------------------------------------------ compare

function openCompare(files) {
  if (!files || files.length < 2) { showToast("Pick at least 2 files to compare.", "warn"); return; }
  let sameContent = false;
  const g0 = state.groups.find((g) => g.paths.includes(files[0].id));
  if (g0 && files.every((f) => g0.paths.includes(f.id))) sameContent = true;

  const rows = [];
  const add = (label, fn) => {
    const vals = files.map((f) => {
      const v = fn(f);
      return v === undefined || v === null || v === "" ? "\u2014" : String(v);
    });
    if (vals.some((v) => v !== "\u2014")) rows.push({ label, vals });
  };
  add("File name", (f) => f.name);
  add("Folder path", (f) => f.folder);
  add("File type", (f) => f.type);
  add("File size", (f) => `${f.sizeText} (${fmtCount(f.size)} bytes)`);
  add("Length", (f) => f.duration || "");
  add("Resolution", (f) => (f.info && f.info.width && f.info.height ? `${f.info.width} \u00d7 ${f.info.height}${f.resolution ? ` (${f.resolution})` : ""}` : ""));
  add("Video codec", (f) => (f.info && f.info.videoCodec) || "");
  add("Audio codec", (f) => (f.info && f.info.audioCodec) || "");
  add("Bitrate", (f) => (f.info && f.info.bitrateKbps ? `${fmtCount(f.info.bitrateKbps)} kbps` : ""));
  add("Channels", (f) => {
    const ch = f.info && f.info.channels;
    if (!ch) return "";
    return ch === 1 ? "1 (Mono)" : ch === 2 ? "2 (Stereo)" : String(ch);
  });
  add("Sample rate", (f) => (f.info && f.info.sampleRate ? `${fmtCount(f.info.sampleRate)} Hz` : ""));
  add("Bits per sample", (f) => (f.info && f.info.bitsPerSample) || "");
  add("Pages", (f) => (f.info && f.info.pages) || "");
  add("Words", (f) => (f.info && f.info.words) || "");
  add("Lines", (f) => (f.info && f.info.lines) || "");
  add("File format", (f) => (f.info && f.info.format) || "");
  add("Date created", (f) => fmtDate(f.created));
  add("Date modified", (f) => fmtDate(f.modified));
  add("Full path", (f) => f.path);

  const banner = sameContent
    ? `<div class="cmp-banner same">\u2713 Same content: these files are exact copies (identical bytes).</div>`
    : `<div class="cmp-banner diff">These files are not exact copies. Yellow cells show where they differ.</div>`;

  // Preview thumbs: images directly, videos as a frame at about 1 second (the
  // video can be played or moved with its bar). Other types get a placeholder.
  const thumbHtml = (f) => {
    const src = `/api/media?path=${encodeURIComponent(f.path)}&v=${encodeURIComponent(f.modified || 0)}`;
    if (f.category === "image") {
      return `<div class="cmp-thumb"><img src="${src}" alt="Preview of ${esc(f.name)}" loading="lazy" onerror="this.parentNode.classList.add('failed'); this.remove()"><span class="ph">No preview in this browser</span></div>`;
    }
    if (f.category === "video") {
      return `<div class="cmp-thumb"><video src="${src}#t=1" muted playsinline preload="auto" controls title="Frame at about 1 second"></video><span class="ph">No video preview in this browser (unsupported format)</span></div>`;
    }
    return `<div class="cmp-thumb placeholder"><span class="ph">${CAT_ICON[f.category] || CAT_ICON.other}<br>No preview for this type</span></div>`;
  };
  const hasMedia = files.some((f) => f.category === "image" || f.category === "video");
  const previews = `<div class="cmp-previews">
      ${files.map((f) => `<div class="cmp-preview">
        ${thumbHtml(f)}
        <div class="cmp-preview-name" title="${esc(f.name)}">${esc(f.name)}</div>
        <div class="cmp-preview-sub">${esc(f.sizeText)}${f.resolution ? ` \u00b7 ${esc(f.resolution)}` : ""}</div>
      </div>`).join("")}
    </div>
    ${hasMedia ? `<p class="hint" style="margin-top:6px">Preview: images show their picture. Videos show a frame at about 1 second: use the play button or the time bar to check more. A browser can show only formats it can play (for example MP4 with H.264, or WebM).</p>` : ""}`;

  $("#compareBody").innerHTML = `${banner}
    ${previews}
    <div class="table-scroll" style="max-height:58vh">
      <table class="cmp">
        <thead>
          <tr>
            <th class="corr">Attribute</th>
            ${files.map((f) => `<th>${esc(f.name)}<div class="muted" style="font-weight:400;font-size:12px">${esc(f.sizeText)}</div></th>`).join("")}
          </tr>
        </thead>
        <tbody>
          ${rows.map((r) => {
            const allSame = r.vals.every((v) => v === r.vals[0]);
            return `<tr>
              <td class="attr">${esc(r.label)}</td>
              ${r.vals.map((v) => `<td class="${allSame ? "same" : v === r.vals[0] ? "same" : "diff"}">${esc(v)}</td>`).join("")}
            </tr>`;
          }).join("")}
        </tbody>
      </table>
    </div>`;
  $("#compareDlg").showModal();
}

// ------------------------------------------------------------------ remove (quarantine / delete)

function removePaths(paths, preferredMode, opts = {}) {
  const files = paths.map((p) => state.fileMap.get(p)).filter(Boolean);
  if (!files.length) { showToast("Nothing to remove.", "warn"); return; }
  const total = files.reduce((a, f) => a + f.size, 0);
  let mode = preferredMode || state.removeMode || "quarantine";
  if (mode === "recycle" && !state.recycleBin) mode = "quarantine";
  pendingRemove = { paths: files.map((f) => f.id) };
  const listHtml = opts.listHtml || `<div class="cf-list">
      ${files.map((f) => `<div class="cf-item"><span class="p" title="${esc(f.path)}">${esc(f.name)} \u2014 ${esc(f.folder)}</span><span class="s">${esc(f.sizeText)}</span></div>`).join("")}
    </div>`;

  $("#confirmTitle").textContent = opts.title || `Remove ${files.length} file${files.length === 1 ? "" : "s"}?`;
  $("#confirmBody").innerHTML = `
    ${opts.note ? `<p class="hint" style="margin-top:0">${opts.note}</p>` : ""}
    ${listHtml}
    <div class="cf-total">Total: ${esc(fmtSize(total))} in ${files.length} file${files.length === 1 ? "" : "s"}</div>
    <div class="cf-opt ${mode === "quarantine" ? "selected" : ""}" id="optQuarantine">
      <label class="check"><input type="radio" name="removeMode" value="quarantine" ${mode === "quarantine" ? "checked" : ""}> Move to quarantine folder (safe \u2014 you can move them back)</label>
      <div class="q-dir-row" id="qDirRow" ${mode === "quarantine" ? "" : "hidden"}>
        <input id="qDirInput" class="input" type="text" value="${esc(defaultQuarantineDir())}" placeholder="Quarantine folder path" spellcheck="false">
        <button type="button" class="btn outline small" id="qDirBrowse">Browse...</button>
      </div>
    </div>
    ${state.recycleBin ? `<div class="cf-opt ${mode === "recycle" ? "selected" : ""}" id="optRecycle">
      <label class="check"><input type="radio" name="removeMode" value="recycle" ${mode === "recycle" ? "checked" : ""}> Send to the Recycle Bin (you can restore the files from the Recycle Bin in Windows)</label>
    </div>` : ""}
    <div class="cf-opt danger ${mode === "delete" ? "selected" : ""}" id="optDelete">
      <label class="check"><input type="radio" name="removeMode" value="delete" ${mode === "delete" ? "checked" : ""}> Delete permanently (cannot be undone)</label>
    </div>`;

  syncConfirmMode();
  $("#confirmDlg").showModal();
}

function syncConfirmMode() {
  const checked = $("#confirmBody").querySelector('input[name="removeMode"]:checked');
  const mode = checked ? checked.value : "quarantine";
  $("#optQuarantine").classList.toggle("selected", mode === "quarantine");
  const optRecycle = $("#optRecycle");
  if (optRecycle) optRecycle.classList.toggle("selected", mode === "recycle");
  $("#optDelete").classList.toggle("selected", mode === "delete");
  $("#qDirRow").hidden = mode !== "quarantine";
  const go = $("#confirmGo");
  go.textContent = mode === "delete" ? "Delete permanently" : mode === "recycle" ? "Send to Recycle Bin" : "Move to quarantine";
  go.classList.toggle("danger", true);
  go.classList.toggle("primary", false);
}

async function runRemove() {
  if (!pendingRemove) return;
  const modeInput = $("#confirmBody").querySelector('input[name="removeMode"]:checked');
  const mode = modeInput ? modeInput.value : "quarantine";

  let quarantineDir = "";
  if (mode === "quarantine") {
    quarantineDir = $("#qDirInput").value.trim();
    if (!quarantineDir) { showToast("Choose a quarantine folder.", "warn"); return; }
  }

  // Permanent delete asks one more time before anything is removed.
  if (mode === "delete") {
    const files = pendingRemove.paths.map((p) => state.fileMap.get(p)).filter(Boolean);
    const total = files.reduce((a, f) => a + f.size, 0);
    $("#confirmDeleteBody").innerHTML = `
      <p style="margin-top:0">You picked <b>Delete permanently</b> for ${plural(files.length, "file", "files")} (${esc(fmtSize(total))}).</p>
      <p class="hint">These files are deleted for good. They do not go to the Recycle Bin and they do not go to the quarantine folder. This cannot be undone.</p>`;
    $("#confirmDeleteDlg").showModal();
    return;
  }
  await performRemove(mode, quarantineDir);
}

async function performRemove(mode, quarantineDir) {
  if (!pendingRemove) return;
  const paths = pendingRemove.paths;
  state.removeMode = mode;
  savePrefs();
  if (mode === "quarantine") {
    state.quarantineDir = quarantineDir;
    savePrefs();
  }

  const btn = $("#confirmGo");
  const oldText = btn.textContent;
  const t0 = Date.now();
  const actName = mode === "delete" ? "Permanent delete" : mode === "recycle" ? "Send to Recycle Bin" : "Move to quarantine";
  btn.disabled = true;
  btn.textContent = "Working...";
  try {
    const res = await fetch("/api/action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: mode === "delete" ? "delete" : mode === "recycle" ? "recycle" : "quarantine", paths, quarantineDir: mode === "quarantine" ? quarantineDir : "" }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Action failed");
    const okPaths = new Set((data.results || []).filter((r) => r.ok).map((r) => r.path));
    const failed = (data.results || []).filter((r) => !r.ok);
    const t = serverTimes(data, t0);
    pendingRemove = null;
    $("#confirmDlg").close();
    applyRemoved(okPaths);
    if (mode === "delete") {
      logActivity(actName, t.start, t.end, `${plural(data.deleted, "file", "files")} deleted (${fmtSize(data.bytes)})${failed.length ? ", " + failed.length + " failed" : ""}`, failed.length === 0);
      showToast(`Deleted ${fmtCount(data.deleted)} file${data.deleted === 1 ? "" : "s"} (${fmtSize(data.bytes)}).`, "ok");
    } else if (mode === "recycle") {
      logActivity(actName, t.start, t.end, `${plural(data.recycled, "file", "files")} sent to the Recycle Bin (${fmtSize(data.bytes)})${failed.length ? ", " + failed.length + " failed" : ""}`, failed.length === 0);
      showToast(`Sent ${fmtCount(data.recycled)} file${data.recycled === 1 ? "" : "s"} (${fmtSize(data.bytes)}) to the Recycle Bin. You can restore them from the Recycle Bin in Windows.`, "ok");
    } else {
      logActivity(actName, t.start, t.end, `${plural(data.moved, "file", "files")} moved to ${data.quarantineDir} (${fmtSize(data.bytes)})${failed.length ? ", " + failed.length + " failed" : ""}`, failed.length === 0);
      showToast(`Moved ${fmtCount(data.moved)} file${data.moved === 1 ? "" : "s"} (${fmtSize(data.bytes)}) to ${data.quarantineDir}`, "ok");
    }
    if (failed.length) showToast(`${failed.length} file(s) could not be removed: ${failed[0].error}`, "err");
  } catch (err) {
    logActivity(actName, t0, Date.now(), "Failed: " + err.message, false);
    showToast(errText(err), "err");
  } finally {
    btn.disabled = false;
    btn.textContent = oldText;
  }
}

function applyRemoved(pathsSet) {
  state.files = state.files.filter((f) => !pathsSet.has(f.id));
  for (const p of pathsSet) {
    state.fileMap.delete(p);
    state.checked.delete(p);
  }
  state.groups = state.groups
    .map((g) => ({ ...g, paths: g.paths.filter((p) => !pathsSet.has(p)) }))
    .filter((g) => g.paths.length > 1);
  for (const g of state.groups) {
    if (!g.paths.includes(state.keepers.get(g.id))) state.keepers.delete(g.id);
  }
  computeKeepers();
  if (!state.groups.some((g) => g.id === state.selectedGroupId)) {
    state.selectedGroupId = state.groups.length ? state.groups[0].id : null;
  }
  state.nearGroups = state.nearGroups
    .map((g) => ({ ...g, paths: g.paths.filter((p) => !pathsSet.has(p)) }))
    .filter((g) => g.paths.length > 1);
  for (const g of state.nearGroups) {
    if (!g.paths.includes(state.nearKeepers.get(g.id))) state.nearKeepers.delete(g.id);
  }
  computeNearKeepers();
  if (!state.nearGroups.some((g) => g.id === state.selectedNearId)) {
    state.selectedNearId = state.nearGroups.length ? state.nearGroups[0].id : null;
  }
  renderAll();
}

// Extra copies across all duplicate groups: every copy that is not the keeper of its group.
function allExtraCopies() {
  const out = [];
  for (const g of state.groups) {
    const files = g.paths.map((p) => state.fileMap.get(p)).filter(Boolean);
    if (files.length < 2) continue;
    const keeperId = state.keepers.get(g.id) || files[0].id;
    const keeper = state.fileMap.get(keeperId) || files[0];
    for (const f of files) if (f.id !== keeper.id) out.push({ file: f, group: g, keeper });
  }
  return out;
}

function updateRemoveAllButton() {
  const btn = $("#btnRemoveAllExtras");
  const info = $("#removeAllExtrasInfo");
  if (!btn) return;
  const extras = allExtraCopies();
  const total = extras.reduce((s, e) => s + e.file.size, 0);
  btn.disabled = !extras.length;
  btn.textContent = extras.length ? `Remove extras in all groups (${fmtCount(extras.length)})` : "Remove extras in all groups";
  if (info) {
    info.textContent = extras.length
      ? `${plural(extras.length, "extra copy", "extra copies")} in ${plural(state.groups.length, "group", "groups")} \u00b7 ${fmtSize(total)} can be freed. You will see the full list before anything changes.`
      : "";
  }
}

// Show the full list of extra copies in all groups, then remove them after one confirmation.
function openRemoveAllExtras() {
  const extras = allExtraCopies();
  if (!extras.length) { showToast("No extra copies to remove.", "ok"); return; }
  const byGroup = new Map();
  for (const e of extras) {
    if (!byGroup.has(e.group.id)) byGroup.set(e.group.id, { keeper: e.keeper, files: [] });
    byGroup.get(e.group.id).files.push(e.file);
  }
  const total = extras.reduce((s, e) => s + e.file.size, 0);
  const n = extras.length, ng = byGroup.size;
  const listHtml = `<div class="cf-list tall">
    ${[...byGroup.values()].map((b) => `
      <div class="cf-group">
        <div class="cf-group-head" title="Keep: ${esc(b.keeper.path)}">Keep: <b>${esc(b.keeper.name)}</b> \u00b7 ${esc(b.keeper.sizeText)} \u00b7 ${esc(b.keeper.folder)}</div>
        ${b.files.map((f) => `<div class="cf-item"><span class="p" title="${esc(f.path)}">${esc(f.name)} \u2014 ${esc(f.folder)}</span><span class="s">${esc(f.sizeText)}</span></div>`).join("")}
      </div>`).join("")}
  </div>`;
  removePaths(extras.map((e) => e.file.id), state.removeMode, {
    title: `Remove ${plural(n, "extra copy", "extra copies")} in ${plural(ng, "group", "groups")}?`,
    note: `This removes the extra copies in all duplicate groups. Each group keeps the copy picked by your keep rules, or the copy you picked by hand. Total to remove: <b>${esc(fmtSize(total))}</b> in ${plural(n, "file", "files")}. Nothing changes until you confirm below.`,
    listHtml,
  });
}

// ------------------------------------------------------------------ empty folders

let pendingEmptyDirs = [];

async function checkEmptyDirs() {
  if (!state.folders.length) { showToast("Add at least one folder first.", "warn"); return; }
  const btn = $("#btnEmptyDirs");
  btn.disabled = true;
  try {
    const res = await fetch("/api/action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "list-empty-dirs", folders: state.folders, includeSubfolders: state.includeSubfolders, excludeDirs: state.excludeDirs }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Could not check folders");
    openEmptyDirsDialog(data.dirs || []);
  } catch (err) {
    showToast(errText(err), "err");
  } finally {
    btn.disabled = false;
  }
}

function openEmptyDirsDialog(dirs) {
  if (!dirs.length) { showToast("No empty folders found.", "ok"); return; }
  pendingEmptyDirs = dirs;
  $("#emptyBody").innerHTML = `
    <p class="hint" style="margin-top:0">These folders hold no files and no other folders. Remove them?</p>
    <div class="cf-list">${dirs.map((d) => `<div class="cf-item"><span class="p" title="${esc(d)}">${esc(d)}</span></div>`).join("")}</div>
    <div class="cf-total">${fmtCount(dirs.length)} empty folder${dirs.length === 1 ? "" : "s"}</div>
    <p class="hint">The top folders from step 1 are never removed. A folder that contains a _quarantine folder is not removed.</p>`;
  $("#emptyDlg").showModal();
}

async function removeEmptyFolders() {
  if (!pendingEmptyDirs.length) return;
  const btn = $("#emptyGo");
  const t0 = Date.now();
  btn.disabled = true;
  const old = btn.textContent;
  btn.textContent = "Working...";
  try {
    const res = await fetch("/api/action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "remove-empty-dirs", folders: state.folders, includeSubfolders: state.includeSubfolders, paths: pendingEmptyDirs, excludeDirs: state.excludeDirs }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Could not remove folders");
    const t = serverTimes(data, t0);
    logActivity("Remove empty folders", t.start, t.end, `${plural(data.removed, "folder", "folders")} removed${data.failed ? ", " + fmtCount(data.failed) + " skipped" : ""}`, !data.failed);
    pendingEmptyDirs = [];
    $("#emptyDlg").close();
    if (data.failed) {
      const first = (data.results || []).find((r) => !r.ok);
      showToast(`Removed ${fmtCount(data.removed)} empty folder${data.removed === 1 ? "" : "s"}. ${data.failed} skipped: ${first ? first.error : ""}`, "warn");
    } else {
      showToast(`Removed ${fmtCount(data.removed)} empty folder${data.removed === 1 ? "" : "s"}.`, "ok");
    }
  } catch (err) {
    logActivity("Remove empty folders", t0, Date.now(), "Failed: " + err.message, false);
    showToast(errText(err), "err");
  } finally {
    btn.disabled = false;
    btn.textContent = old;
  }
}

// ------------------------------------------------------------------ merge folders

function renderMergeSources() {
  const el = $("#mergeSources");
  el.innerHTML = state.folders.length
    ? state.folders.map((f) => `<span class="src-chip">${esc(f)}</span>`).join("")
    : `<span class="muted">No folders yet. Add folders in step 1.</span>`;
  $("#btnMerge").disabled = !state.folders.length;
}

// Send a merge/sort request. Nothing changes on disk when params.dryRun is true.
async function postMerge(params) {
  const res = await fetch("/api/action", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "merge", ...params }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Request failed");
  return data.report;
}

async function runMerge() {
  const target = $("#mergeTarget").value.trim();
  if (!state.folders.length) { showToast("Add source folders in step 1 first.", "warn"); return; }
  if (!target) { showToast("Choose a target folder.", "warn"); return; }
  const modeInput = document.querySelector('input[name="mergeMode"]:checked');
  const mode = modeInput ? modeInput.value : "move";
  state.mergeTarget = target;
  savePrefs();
  const params = { sources: state.folders, target, mode, includeSubfolders: state.includeSubfolders, types: state.types, excludeDirs: state.excludeDirs, excludeFiles: state.excludeFiles };
  await planOrRun(params, $("#mergeDryRun").checked);
}

// Make the plan first. With dryOnly, show the plan and stop. Otherwise ask for
// confirmation, and change nothing until the user clicks Confirm.
async function planOrRun(params, dryOnly) {
  const isSort = params.byType === true;
  const btn = $(isSort ? "#btnSort" : "#btnMerge");
  const status = $(isSort ? "#sortStatus" : "#mergeStatus");
  const t0 = Date.now();
  const planName = (isSort ? "Sort by type" : "Merge folders") + " dry run";
  btn.disabled = true;
  status.textContent = "Making the plan...";
  try {
    const report = await postMerge({ ...params, dryRun: true });
    status.textContent = "";
    if (dryOnly) {
      const t = serverTimes(report, t0);
      logActivity(planName, t.start, t.end, `Plan only: ${plural(report.merged, "file", "files")} to ${params.mode === "copy" ? "copy" : "move"}, ${plural(report.skipped, "duplicate", "duplicates")} to skip. Nothing changed.`, true);
      showReport(report, params.mode);
      return;
    }
    pendingPlan = { params, mode: params.mode };
    showPlanConfirm(report);
  } catch (err) {
    if (dryOnly) logActivity(planName, t0, Date.now(), "Failed: " + err.message, false);
    showToast(errText(err), "err");
    status.textContent = "";
  } finally {
    btn.disabled = false;
  }
}

function folderPlanTable(report) {
  const rows = (report.folders || []).map((f) => `<tr>
    <td>${esc(report.byType ? f.folder : "Target folder")}</td>
    <td class="num">${fmtCount(f.files)}</td>
    <td class="num">${esc(fmtSize(f.bytes))}</td>
    <td class="path">${esc(f.path)}</td>
  </tr>`).join("");
  if (!rows) return `<p class="hint">No files to ${report.mode === "copy" ? "copy" : "move"}.</p>`;
  return `<div class="table-scroll" style="max-height:220px">
    <table class="data">
      <thead><tr><th>Folder</th><th>Files</th><th>Size</th><th>Target path</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
  </div>`;
}

function showPlanConfirm(report) {
  const verb = report.mode === "copy" ? "copy" : "move";
  $("#planTitle").textContent = report.byType ? "Confirm sort by type" : "Confirm merge";
  $("#planBody").innerHTML = `
    <p class="hint" style="margin-top:0"><b>Nothing has changed yet.</b> Check the plan below. Files change only after you click Confirm.</p>
    <div class="rep-stats">
      <div class="rep-stat"><div class="v">${fmtCount(report.merged)}</div><div class="l">Files to ${verb}</div></div>
      <div class="rep-stat"><div class="v">${fmtCount(report.skipped)}</div><div class="l">Duplicates to skip</div></div>
      <div class="rep-stat"><div class="v">${fmtCount(report.errors)}</div><div class="l">Errors</div></div>
      <div class="rep-stat"><div class="v">${esc(fmtSize(report.bytes))}</div><div class="l">Data to ${verb}</div></div>
    </div>
    <h3 style="font-size:14px;margin:16px 0 4px">Where the files will go</h3>
    ${folderPlanTable(report)}
    ${report.notes && report.notes.length ? `<div class="rep-notes">${report.notes.map(esc).join("<br>")}</div>` : ""}
    <div class="rep-log">Target folder: ${esc(report.target)}</div>`;
  $("#planGo").textContent = `Confirm: ${verb} files`;
  $("#planDlg").showModal();
}

let mergeJobId = null;
let mergeStopRequested = false;

async function confirmPlan() {
  if (!pendingPlan) return;
  const { params } = pendingPlan;
  pendingPlan = null;
  $("#planDlg").close();
  await executeMerge(params);
}

// Run a merge or sort for real. Progress comes from the server as a stream of
// lines. The Merge or Sort tab shows a progress bar and a Stop button.
async function executeMerge(params) {
  const isSort = params.byType === true;
  const el = isSort
    ? { btn: "#btnSort", stop: "#btnSortStop", wrap: "#sortProgressWrap", bar: "#sortProgressBar", text: "#sortProgressText", status: "#sortStatus", dry: "#sortDryRun" }
    : { btn: "#btnMerge", stop: "#btnMergeStop", wrap: "#mergeProgressWrap", bar: "#mergeProgressBar", text: "#mergeProgressText", status: "#mergeStatus", dry: "#mergeDryRun" };
  const verb = params.mode === "copy" ? "Copying" : "Moving";
  const verbDone = params.mode === "copy" ? "copied" : "moved";
  const t0 = Date.now();
  const actName = `${isSort ? "Sort by type" : "Merge folders"} (${params.mode === "copy" ? "copy" : "move"})`;
  const btn = $(el.btn);
  const stopBtn = $(el.stop);
  const wrap = $(el.wrap);
  const bar = $(el.bar);
  const text = $(el.text);
  btn.disabled = true;
  $(el.dry).disabled = true;
  $(el.status).textContent = "";
  stopBtn.hidden = false;
  stopBtn.disabled = false;
  wrap.hidden = false;
  bar.style.width = "0%";
  text.textContent = "Starting...";
  mergeJobId = null;
  mergeStopRequested = false;
  let report = null;
  try {
    const res = await fetch("/api/merge", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(params),
    });
    if (!res.ok || !res.body) {
      const d = await res.json().catch(() => ({}));
      throw new Error(d.error || "Merge failed");
    }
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
        if (ev.type === "start") {
          mergeJobId = ev.jobId;
        } else if (ev.type === "progress") {
          const total = ev.bytesTotal || 0;
          const atEnd = ev.total && ev.done >= ev.total && (!total || ev.bytesDone >= total);
          const pct = atEnd ? 100 : total
            ? Math.min(99, Math.round(100 * (ev.bytesDone / total)))
            : (ev.total ? Math.min(99, Math.round(100 * (ev.done / ev.total))) : 0);
          bar.style.width = pct + "%";
          const name = (ev.current || "").split(/[\\/]/).pop();
          text.textContent = `${pct}% \u00b7 ${verb} ${Math.min(ev.done, ev.total)} of ${ev.total} files` +
            (total ? ` \u00b7 ${fmtSize(ev.bytesDone)} of ${fmtSize(total)}` : "") +
            (name ? ` \u00b7 ${name}` : "") + timeLeftText(t0, pct) +
            (mergeStopRequested ? " \u00b7 stopping..." : "");
        } else if (ev.type === "done") {
          report = ev.report;
        } else if (ev.type === "error") {
          throw new Error(ev.message || "Merge failed");
        }
      }
    }
    if (!report) throw new Error("The app stopped before the merge finished.");
    bar.style.width = "100%";
    const t = serverTimes(report, t0);
    const sum = `${plural(report.merged, "file", "files")} ${verbDone}, ${plural(report.skipped, "duplicate", "duplicates")} skipped, ${plural(report.errors, "error", "errors")}`;
    logActivity(actName, t.start, t.end, report.stopped ? "Stopped by you: " + sum : sum, !report.stopped && report.errors === 0);
    showReport(report, params.mode);
  } catch (err) {
    logActivity(actName, t0, Date.now(), "Failed: " + err.message, false);
    showToast(errText(err), "err");
  } finally {
    mergeJobId = null;
    mergeStopRequested = false;
    stopBtn.hidden = true;
    wrap.hidden = true;
    btn.disabled = false;
    $(el.dry).disabled = false;
  }
}

async function stopMerge() {
  if (!mergeJobId || mergeStopRequested) return;
  mergeStopRequested = true;
  $("#btnMergeStop").disabled = true;
  $("#btnSortStop").disabled = true;
  try {
    const res = await fetch("/api/action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "merge-stop", jobId: mergeJobId }),
    });
    const data = await res.json();
    if (!res.ok || !data.stopping) showToast("The run is already finishing.", "warn");
  } catch (err) {
    showToast(errText(err), "err");
  }
}

// ------------------------------------------------------------------ sort by type

const SORT_FOLDERS = [
  { cat: "video", label: "Video" },
  { cat: "audio", label: "Music" },
  { cat: "document", label: "Documents" },
  { cat: "image", label: "Images" },
  { cat: "archive", label: "Archives" },
  { cat: "other", label: "Other" },
];

function renderSortPanel() {
  const el = $("#sortSources");
  if (!el) return;
  el.innerHTML = state.folders.length
    ? state.folders.map((f) => `<span class="src-chip">${esc(f)}</span>`).join("")
    : `<span class="muted">No folders yet. Add folders in step 1.</span>`;
  // Counts come from the last scan, so the user can see what was found.
  const counts = {};
  for (const f of state.files) counts[f.category] = (counts[f.category] || 0) + 1;
  $("#sortCounts").textContent = state.files.length
    ? "Scanned: " + SORT_FOLDERS.map((s) => `${s.label} ${fmtCount(counts[s.cat] || 0)}`).join(", ")
    : "";
  $("#btnSort").disabled = !state.folders.length;
}

async function runSort() {
  const target = $("#sortTarget").value.trim();
  if (!state.folders.length) { showToast("Add source folders in step 1 first.", "warn"); return; }
  if (!target) { showToast("Choose a target folder.", "warn"); return; }
  const types = {};
  for (const s of SORT_FOLDERS) types[s.cat] = !!state.sortTypes[s.cat];
  if (!Object.values(types).some(Boolean)) { showToast("Tick at least one file type.", "warn"); return; }
  const modeInput = document.querySelector('input[name="sortMode"]:checked');
  const mode = modeInput ? modeInput.value : "move";
  state.sortTarget = target;
  savePrefs();
  const params = { byType: true, sources: state.folders, target, mode, includeSubfolders: state.includeSubfolders, types, excludeDirs: state.excludeDirs, excludeFiles: state.excludeFiles };
  await planOrRun(params, $("#sortDryRun").checked);
}

function showReport(report, mode) {
  if (report.dryRun) {
    $("#reportTitle").textContent = report.byType ? "Dry run: sort plan (nothing changed)" : "Dry run: merge plan (nothing changed)";
  } else if (report.stopped) {
    $("#reportTitle").textContent = report.byType ? "Sort stopped" : "Merge stopped";
  } else {
    $("#reportTitle").textContent = report.byType ? "Sort finished" : "Merge finished";
  }
  const verb = mode === "copy" ? "copied" : "moved";
  const verbBase = mode === "copy" ? "copy" : "move";
  const dry = !!report.dryRun;
  const catCounts = report.byType && report.byCategory
    ? `<div class="rep-notes">${SORT_FOLDERS.map((s) => { const n = report.byCategory[s.cat] || 0; return `${esc(s.label)}: ${fmtCount(n)} ${n === 1 ? "file" : "files"}`; }).join(" &middot; ")}</div>`
    : "";
  $("#reportBody").innerHTML = `
    <div class="rep-stats">
      <div class="rep-stat"><div class="v">${fmtCount(report.merged)}</div><div class="l">${dry ? "Files to " + verbBase : "Files " + verb}</div></div>
      <div class="rep-stat"><div class="v">${fmtCount(report.skipped)}</div><div class="l">${dry ? "Duplicates to skip" : "Duplicates skipped"}</div></div>
      <div class="rep-stat"><div class="v">${fmtCount(report.errors)}</div><div class="l">Errors</div></div>
      <div class="rep-stat"><div class="v">${esc(fmtSize(report.bytes))}</div><div class="l">${dry ? "Data to " + verbBase : "Data " + verb}</div></div>
    </div>
    ${catCounts}
    ${report.dryRun ? `<p class="hint"><b>This was a dry run. No files moved or copied. No folders were made. No logs were written.</b> This is the plan a real run will follow.</p>` : ""}
    ${report.stopped && !report.dryRun ? `<p class="hint"><b>Stopped by you before all files were done.</b> Files already ${verb} stay at their new path. The log lists what was done; a part-copied file was removed.</p>` : ""}
    ${report.notes && report.notes.length ? `<div class="rep-notes">${report.notes.map(esc).join("<br>")}</div>` : ""}
    ${report.startedAt ? `<div class="rep-log">Started: ${esc(fmtTime(Date.parse(report.startedAt)))}<br>Finished: ${esc(fmtTime(report.finishedAt ? Date.parse(report.finishedAt) : Date.now()))}<br>Time: ${esc(fmtDur(report.elapsedMs))}</div>` : ""}
    <h3 style="font-size:14px;margin:16px 0 4px">${report.dryRun ? "Planned folders" : "Folders used"}</h3>
    ${folderPlanTable(report)}
    <div class="rep-log">Target folder: ${esc(report.target)}${report.dryRun ? "" : `<br>Log file: ${esc(report.logPath)}`}</div>
    ${report.details && report.details.length ? `
      <div class="table-scroll" style="max-height:250px">
        <table class="data">
          <thead><tr><th>Action</th><th>From</th><th>To</th><th>Note</th></tr></thead>
          <tbody>${report.details.map((d) => `<tr>
            <td>${esc(d.action)}</td>
            <td class="path" title="${esc(d.from)}">${esc(d.from)}</td>
            <td class="path" title="${esc(d.to)}">${esc(d.to || "\u2014")}</td>
            <td>${esc(d.note || "")}</td>
          </tr>`).join("")}</tbody>
        </table>
      </div>` : ""}`;
  $("#reportScanAgain").hidden = mode !== "move" || !!report.dryRun;
  $("#reportDlg").showModal();
}

// ------------------------------------------------------------------ drag and drop folders + Send to

let dragDepth = 0;

function setDropOverlay(show) {
  const el = $("#dropOverlay");
  if (el) el.hidden = !show;
}

/** Add folder paths to step 1. Returns the paths that were new. */
function addFolderPaths(paths, quiet) {
  const added = [];
  for (const p of paths) {
    if (p && !state.folders.includes(p)) { state.folders.push(p); added.push(p); }
  }
  if (added.length) {
    savePrefs();
    renderFolders();
    renderMergeSources();
    renderSortPanel();
    if (!quiet) showToast(`Added ${added.length} folder${added.length === 1 ? "" : "s"}: ${added.join(", ")}`, "ok");
  }
  return added;
}

// dirs: [{ name, direct }]. direct is a full path and is only given by some browsers.
// A normal browser gives only the folder name, so the app server looks for that
// name on this PC (home folder, folders next to the current ones, other drives).
async function addDroppedItems(dirs, filesDropped) {
  const direct = [];
  const names = [];
  for (const d of dirs) {
    if (d.direct) direct.push(d.direct);
    else if (d.name && !names.includes(d.name)) names.push(d.name);
  }
  let added = addFolderPaths(direct, true);
  let problem = "";
  if (names.length) {
    try {
      const res = await fetch("/api/resolve-folders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ names, folders: state.folders }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not find the dropped folder");
      const okPaths = [];
      for (const r of data.results || []) {
        if (r.status === "ok" && r.path) okPaths.push(r.path);
        else if (r.status === "many") { problem = `Found ${r.matches.length} folders named "${r.name}". Use + Add folder to pick the right one.`; showToast(problem, "warn"); }
        else { problem = `Could not find the folder "${r.name}" on this PC. Use + Add folder to pick it.`; showToast(problem, "warn"); }
      }
      added = added.concat(addFolderPaths(okPaths, true));
    } catch (err) {
      showToast(errText(err), "err");
      return;
    }
  }
  if (added.length) showToast(`Added ${added.length} folder${added.length === 1 ? "" : "s"}: ${added.join(", ")}`, "ok");
  else if (!problem) {
    if (dirs.length && !direct.length) showToast("That folder is already in the list.", "warn");
    else if (filesDropped && !dirs.length) showToast("Drop folders, not files. Use + Add folder to pick a folder.", "warn");
    else if (!dirs.length) showToast("No folder found in the drop. Use + Add folder to pick a folder.", "warn");
  }
}

function bindDropTarget() {
  const hasFiles = (e) => !!(e.dataTransfer && Array.from(e.dataTransfer.types || []).includes("Files"));
  window.addEventListener("dragenter", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth++;
    setDropOverlay(true);
  });
  window.addEventListener("dragover", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  });
  window.addEventListener("dragleave", (e) => {
    if (!hasFiles(e)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) setDropOverlay(false);
  });
  window.addEventListener("drop", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    setDropOverlay(false);
    const dirs = [];
    let filesDropped = 0;
    for (const it of Array.from(e.dataTransfer.items || [])) {
      if (it.kind !== "file") continue;
      let entry = null;
      try { entry = it.webkitGetAsEntry ? it.webkitGetAsEntry() : null; } catch { /* ignore */ }
      let direct = null;
      try {
        const f = it.getAsFile ? it.getAsFile() : null;
        if (f && typeof f.path === "string" && /^([A-Za-z]:[\\/]|\/)/.test(f.path)) direct = f.path;
      } catch { /* ignore */ }
      if (entry && entry.isDirectory) dirs.push({ name: entry.name, direct });
      else if (entry && entry.isFile) filesDropped++;
      else if (direct) dirs.push({ name: direct.split(/[\\/]/).filter(Boolean).pop() || "", direct });
      else filesDropped++;
    }
    addDroppedItems(dirs, filesDropped);
  });
}

// Folders from the command line or from the "Send to" shortcut (given once by the server).
async function loadStartFolders() {
  try {
    const res = await fetch("/api/start-folders");
    if (!res.ok) return;
    const data = await res.json();
    if (data && Array.isArray(data.folders) && data.folders.length) addFolderPaths(data.folders);
  } catch { /* ignore */ }
}

// ------------------------------------------------------------------ quarantine manager

let quarantineFiles = [];
let quarantineChecked = new Set();
let quarantinePending = null;

function openQuarantineManager() {
  const input = $("#quarantinePath");
  if (!input.value.trim()) input.value = defaultQuarantineDir() || state.quarantineDir || "";
  $("#quarantineDlg").showModal();
  loadQuarantineList();
}

async function loadQuarantineList() {
  const folder = $("#quarantinePath").value.trim();
  const wrap = $("#quarantineTableWrap");
  const info = $("#quarantineInfo");
  quarantineFiles = [];
  quarantineChecked = new Set();
  updateQuarantineButtons();
  if (!folder) {
    info.textContent = "";
    wrap.innerHTML = `<div class="dir-empty">Choose a quarantine folder first.</div>`;
    return;
  }
  info.textContent = "Reading folder...";
  wrap.innerHTML = "";
  try {
    const res = await fetch("/api/action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "quarantine-list", folder }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Could not read the folder");
    quarantineFiles = Array.isArray(data.files) ? data.files : [];
    renderQuarantineList(data);
  } catch (err) {
    info.textContent = "";
    wrap.innerHTML = `<div class="dir-empty">${esc(errText(err))}</div>`;
  }
}

function renderQuarantineList(data) {
  const wrap = $("#quarantineTableWrap");
  const info = $("#quarantineInfo");
  const files = quarantineFiles;
  if (data.error) {
    info.textContent = "";
    wrap.innerHTML = `<div class="dir-empty">${esc(data.error)}</div>`;
    updateQuarantineButtons();
    return;
  }
  if (!data.exists) {
    info.textContent = "";
    wrap.innerHTML = `<div class="dir-empty">This folder does not exist yet. Files you move to quarantine go here.</div>`;
    updateQuarantineButtons();
    return;
  }
  const total = files.reduce((a, f) => a + f.size, 0);
  info.textContent = files.length ? `${plural(files.length, "file", "files")} in quarantine (${fmtSize(total)}), newest first.` : "No files in this quarantine folder.";
  if (!files.length) {
    wrap.innerHTML = `<div class="dir-empty">The quarantine folder is empty.</div>`;
    updateQuarantineButtons();
    return;
  }
  wrap.innerHTML = `<table class="data">
    <thead><tr><th class="radio-cell"><input type="checkbox" id="chkAllQuarantine" title="Select all files"></th><th>File name</th><th>Size</th><th>In quarantine since</th><th>Old path (restore to)</th></tr></thead>
    <tbody>${files.map((f) => {
      let oldPath;
      if (!f.orig) oldPath = `<span class="muted">No old path in the app log (cannot restore)</span>`;
      else if (f.origExists) oldPath = `${esc(f.orig)} <span class="muted">(a file is there now: cannot restore)</span>`;
      else oldPath = esc(f.orig);
      return `<tr>
        <td class="radio-cell"><input type="checkbox" class="q-check" data-qp="${esc(f.path)}"></td>
        <td>${esc(f.name)}</td>
        <td class="num">${esc(fmtSize(f.size))}</td>
        <td>${esc(fmtTime(f.modified))}</td>
        <td class="path">${oldPath}</td>
      </tr>`;
    }).join("")}</tbody></table>`;
  updateQuarantineButtons();
}

function updateQuarantineButtons() {
  const n = quarantineChecked.size;
  const restore = $("#btnQuarantineRestore");
  const del = $("#btnQuarantineDelete");
  restore.disabled = n === 0;
  del.disabled = n === 0;
  restore.textContent = n ? `Restore selected (${n})` : "Restore selected";
  del.textContent = n ? `Delete selected permanently (${n})` : "Delete selected permanently";
}

function openQuarantineConfirm(mode) {
  const files = quarantineFiles.filter((f) => quarantineChecked.has(f.path));
  if (!files.length) { showToast("Tick at least one file first.", "warn"); return; }
  const total = files.reduce((a, f) => a + f.size, 0);
  const go = $("#quarantineConfirmGo");
  if (mode === "restore") {
    const can = files.filter((f) => f.orig && !f.origExists);
    if (!can.length) { showToast("None of the ticked files can be restored: the old path has a file, or the app log has no old path.", "warn"); return; }
    quarantinePending = { mode, paths: files.map((f) => f.path) };
    $("#quarantineConfirmTitle").textContent = "Restore files from quarantine?";
    $("#quarantineConfirmBody").innerHTML = `
      <p style="margin-top:0"><b>Nothing has changed yet.</b> ${plural(can.length, "file", "files")} (${esc(fmtSize(can.reduce((a, f) => a + f.size, 0)))}) go back to the folders they came from. Old folders that no longer exist are made again.</p>
      <div class="table-scroll" style="max-height:240px"><table class="data">
        <thead><tr><th>File</th><th>Size</th><th>Restore to (old path)</th><th>Note</th></tr></thead>
        <tbody>${files.map((f) => `<tr>
          <td>${esc(f.name)}</td>
          <td class="num">${esc(fmtSize(f.size))}</td>
          <td class="path">${f.orig ? esc(f.orig) : "\u2014"}</td>
          <td>${!f.orig ? "No old path in the app log: skipped" : f.origExists ? "A file is there now: skipped" : "Will be restored"}</td>
        </tr>`).join("")}</tbody>
      </table></div>`;
    go.textContent = `Restore ${fmtCount(can.length)} ${can.length === 1 ? "file" : "files"}`;
    go.className = "btn primary";
  } else {
    quarantinePending = { mode, paths: files.map((f) => f.path) };
    $("#quarantineConfirmTitle").textContent = "Delete quarantined files permanently?";
    $("#quarantineConfirmBody").innerHTML = `
      <p style="margin-top:0">You picked <b>Delete permanently</b> for ${plural(files.length, "file", "files")} (${esc(fmtSize(total))}).</p>
      <p class="hint">These files are deleted for good. They do not go to the Recycle Bin. This cannot be undone.</p>
      <div class="table-scroll" style="max-height:240px"><table class="data">
        <thead><tr><th>File</th><th>Size</th><th>Old path</th></tr></thead>
        <tbody>${files.map((f) => `<tr>
          <td>${esc(f.name)}</td>
          <td class="num">${esc(fmtSize(f.size))}</td>
          <td class="path">${f.orig ? esc(f.orig) : "\u2014"}</td>
        </tr>`).join("")}</tbody>
      </table></div>`;
    go.textContent = `Delete ${fmtCount(files.length)} permanently`;
    go.className = "btn danger";
  }
  $("#quarantineConfirmDlg").showModal();
}

async function runQuarantineConfirm() {
  if (!quarantinePending) return;
  const { mode, paths } = quarantinePending;
  const folder = $("#quarantinePath").value.trim();
  const go = $("#quarantineConfirmGo");
  const t0 = Date.now();
  go.disabled = true;
  try {
    const res = await fetch("/api/action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: mode === "restore" ? "quarantine-restore" : "quarantine-empty", folder, paths }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Action failed");
    const t = serverTimes(data, t0);
    quarantinePending = null;
    $("#quarantineConfirmDlg").close();
    if (mode === "restore") {
      logActivity("Restore from quarantine", t.start, t.end, `${plural(data.restored, "file", "files")} restored, ${fmtCount(data.skipped)} skipped, ${fmtCount(data.failed)} failed (${fmtSize(data.bytes)})`, data.failed === 0 && data.skipped === 0);
      if (data.restored && !data.skipped && !data.failed) showToast(`Restored ${fmtCount(data.restored)} file${data.restored === 1 ? "" : "s"} to old folders.`, "ok");
      else if (data.restored) showToast(`Restored ${fmtCount(data.restored)} file${data.restored === 1 ? "" : "s"}. ${fmtCount(data.skipped + data.failed)} could not be restored: ${(data.results.find((r) => !r.ok) || {}).note || ""}`, "warn");
      else showToast(`No file was restored: ${(data.results.find((r) => !r.ok) || {}).note || ""}`, "err");
    } else {
      logActivity("Delete from quarantine", t.start, t.end, `${plural(data.deleted, "file", "files")} deleted permanently (${fmtSize(data.bytes)})${data.failed ? ", " + data.failed + " failed" : ""}`, data.failed === 0);
      if (data.deleted) showToast(`Deleted ${fmtCount(data.deleted)} file${data.deleted === 1 ? "" : "s"} from quarantine (${fmtSize(data.bytes)}).`, "ok");
      if (data.failed) showToast(`${data.failed} file(s) could not be deleted: ${(data.results.find((r) => !r.ok) || {}).error || ""}`, "err");
    }
    await loadQuarantineList();
  } catch (err) {
    logActivity(mode === "restore" ? "Restore from quarantine" : "Delete from quarantine", t0, Date.now(), "Failed: " + err.message, false);
    showToast(errText(err), "err");
  } finally {
    go.disabled = false;
  }
}

// ------------------------------------------------------------------ undo

let undoBusy = false;

async function openUndo() {
  const btn = $("#btnUndo");
  btn.disabled = true;
  try {
    const res = await fetch("/api/action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "undo-preview" }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Could not read the app log");
    showUndoPlan(data.plan);
  } catch (err) {
    showToast(errText(err), "err");
  } finally {
    btn.disabled = false;
  }
}

function showUndoPlan(plan) {
  const go = $("#undoGo");
  if (!plan || !plan.found) {
    $("#undoTitle").textContent = "Undo last action";
    $("#undoBody").innerHTML = `<p class="hint" style="margin-top:0">${esc((plan && plan.message) || "Nothing to undo.")}</p>
      <p class="hint">Undo works for quarantine, merge with Move, and Sort by type with Move. Copy-mode merge/sort and permanent delete cannot be undone.</p>`;
    go.hidden = true;
    $("#undoDlg").showModal();
    return;
  }
  $("#undoTitle").textContent = "Undo: " + plan.kindLabel;
  const when = plan.time ? new Date(plan.time).toLocaleString() : "";
  const rows = plan.items.map((it) => `<tr>
    <td class="path">${esc(it.from)}</td>
    <td class="path">${esc(it.current)}</td>
    <td class="num">${esc(fmtSize(it.size))}</td>
    <td>${esc(it.note)}</td>
  </tr>`).join("");
  $("#undoBody").innerHTML = `
    <p class="hint" style="margin-top:0"><b>Nothing has changed yet.</b> Check the list, then click <b>Restore files</b>. Files move back to their old folders. Old folders that no longer exist are made again.</p>
    <div class="rep-stats">
      <div class="rep-stat"><div class="v">${fmtCount(plan.restoreCount)}</div><div class="l">Files to restore</div></div>
      <div class="rep-stat"><div class="v">${fmtCount(plan.skippedCount)}</div><div class="l">Skip (conflict or missing)</div></div>
      <div class="rep-stat"><div class="v">${esc(fmtSize(plan.bytes))}</div><div class="l">Data to restore</div></div>
    </div>
    <div class="rep-log">Last action: ${esc(plan.kindLabel)}${when ? `<br>Time: ${esc(when)}` : ""}</div>
    ${plan.items.length ? `<div class="table-scroll" style="max-height:260px">
      <table class="data">
        <thead><tr><th>Restore to (old path)</th><th>File is now at</th><th>Size</th><th>Note</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>` : ""}`;
  go.hidden = plan.restoreCount === 0;
  go.disabled = plan.restoreCount === 0;
  go.textContent = `Restore ${fmtCount(plan.restoreCount)} ${plan.restoreCount === 1 ? "file" : "files"}`;
  $("#undoDlg").showModal();
}

async function runUndo() {
  if (undoBusy) return;
  undoBusy = true;
  const go = $("#undoGo");
  const t0 = Date.now();
  go.disabled = true;
  try {
    const res = await fetch("/api/action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "undo" }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Undo failed");
    const t = serverTimes(data, t0);
    logActivity("Undo last action", t.start, t.end, `${plural(data.restored, "file", "files")} restored, ${fmtCount(data.skipped)} skipped, ${fmtCount(data.failed)} failed`, data.failed === 0);
    $("#undoDlg").close();
    showUndoReport(data);
  } catch (err) {
    logActivity("Undo last action", t0, Date.now(), "Failed: " + err.message, false);
    showToast(errText(err), "err");
  } finally {
    undoBusy = false;
    go.disabled = false;
  }
}

function showUndoReport(result) {
  $("#reportTitle").textContent = "Undo finished";
  $("#reportBody").innerHTML = `
    <div class="rep-stats">
      <div class="rep-stat"><div class="v">${fmtCount(result.restored)}</div><div class="l">Files restored</div></div>
      <div class="rep-stat"><div class="v">${fmtCount(result.skipped)}</div><div class="l">Skipped</div></div>
      <div class="rep-stat"><div class="v">${fmtCount(result.failed)}</div><div class="l">Failed</div></div>
      <div class="rep-stat"><div class="v">${esc(fmtSize(result.bytes))}</div><div class="l">Data restored</div></div>
    </div>
    <div class="rep-log">Action undone: ${esc(result.kindLabel)}${result.startedAt ? `<br>Started: ${esc(fmtTime(Date.parse(result.startedAt)))}<br>Finished: ${esc(fmtTime(Date.parse(result.finishedAt)))}<br>Time: ${esc(fmtDur(result.elapsedMs))}` : ""}</div>
    ${result.results && result.results.length ? `<div class="table-scroll" style="max-height:260px">
      <table class="data">
        <thead><tr><th>Result</th><th>Restored to</th><th>Moved from</th><th>Note</th></tr></thead>
        <tbody>${result.results.map((r) => `<tr>
          <td>${r.ok ? "Restored" : (r.status === "failed" ? "Failed" : "Skipped")}</td>
          <td class="path">${esc(r.from)}</td>
          <td class="path">${esc(r.current)}</td>
          <td>${esc(r.note || "")}</td>
        </tr>`).join("")}</tbody>
      </table>
    </div>` : ""}`;
  $("#reportScanAgain").hidden = !state.folders.length;
  $("#reportDlg").showModal();
}

// ------------------------------------------------------------------ recent scans

const MAX_RECENT = 8;

function recentKey(e) {
  return e.folders.map((f) => f.toLowerCase()).join("\n") + "|" + (e.includeSubfolders ? "1" : "0");
}

function addRecentScan() {
  const ls = state.lastScan || {};
  const entry = { folders: state.folders.slice(), includeSubfolders: state.includeSubfolders, at: ls.finishedAt || Date.now(), startedAt: ls.startedAt || 0, elapsedMs: ls.elapsedMs || 0 };
  const key = recentKey(entry);
  state.recentScans = [entry, ...state.recentScans.filter((e) => recentKey(e) !== key)].slice(0, MAX_RECENT);
  savePrefs();
  renderRecent();
}

function folderBaseName(p) {
  const s = String(p).replace(/[\\/]+$/, "");
  const parts = s.split(/[\\/]/);
  return parts[parts.length - 1] || s;
}

function fmtAgo(t) {
  if (!t) return "";
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return m + " min ago";
  const h = Math.round(m / 60);
  if (h < 24) return h + " h ago";
  const d = Math.round(h / 24);
  if (d < 30) return d + (d === 1 ? " day ago" : " days ago");
  return new Date(t).toLocaleDateString();
}

function renderRecent() {
  const row = $("#recentRow");
  const list = $("#recentList");
  if (!row || !list) return;
  const items = state.recentScans || [];
  row.hidden = !items.length;
  // Short label: the folder name. If two recent scans would look the same,
  // add the parent folder (or the full path) so you can tell them apart.
  const folderLabel = (e, withParent) => {
    const one = (p) => {
      if (!withParent) return folderBaseName(p);
      const parts = String(p).replace(/[\\/]+$/, "").split(/[\\/]/);
      return parts.length >= 2 ? parts.slice(-2).join("/") : p;
    };
    return e.folders.length === 1 ? one(e.folders[0]) : `${e.folders.length} folders: ${e.folders.map(one).join(", ")}`;
  };
  const baseLabels = items.map((e) => folderLabel(e, false));
  const finalLabels = items.map((e, i) => {
    if (baseLabels.filter((x) => x === baseLabels[i]).length === 1) return baseLabels[i];
    const withParent = items.map((x, j) => (baseLabels[j] === baseLabels[i] ? folderLabel(x, true) : "")).filter(Boolean);
    return withParent.filter((x) => x === withParent[0]).length === 1 ? folderLabel(e, true) : e.folders.join(", ");
  });
  list.innerHTML = items.map((e, i) => {
    const label = finalLabels[i];
    const title = e.folders.join("\n") + `\n\nLast scan: ${new Date(e.at).toLocaleString()}` + (e.elapsedMs ? ` (took ${fmtDur(e.elapsedMs)})` : "") + (e.startedAt ? `\nStarted: ${fmtTime(e.startedAt)}` : "");
    return `<button type="button" class="recent-chip" data-recent="${i}" title="${esc(title)}"><span class="rp">${esc(label)}</span><span class="rt">${esc(fmtAgo(e.at))}</span></button>`;
  }).join("");
}

function useRecentScan(i) {
  const e = state.recentScans[i];
  if (!e) return;
  state.folders = e.folders.slice();
  state.includeSubfolders = e.includeSubfolders !== false;
  $("#chkSubfolders").checked = state.includeSubfolders;
  savePrefs();
  renderFolders();
  renderMergeSources();
  renderSortPanel();
  startScan();
}

// ------------------------------------------------------------------ keep rule per file type

const TYPE_RULE_ROWS = [
  { cat: "video", label: "Video" },
  { cat: "audio", label: "Music" },
  { cat: "document", label: "Documents" },
  { cat: "image", label: "Images" },
  { cat: "archive", label: "Archives" },
  { cat: "other", label: "Other" },
];

function renderTypeRulesButton() {
  const btn = $("#btnTypeRules");
  if (!btn) return;
  const n = TYPE_RULE_ROWS.filter((r) => KEEP_RULES.includes(state.keepRules[r.cat])).length;
  btn.textContent = n ? `Per-type rules (${n})...` : "Per-type rules...";
}

function openTypeRulesDialog() {
  $("#typeRulesMain").textContent = KEEP_RULE_LABEL[state.keepRule] || state.keepRule;
  $("#typeRulesBody").innerHTML = TYPE_RULE_ROWS.map((r) => {
    const cur = KEEP_RULES.includes(state.keepRules[r.cat]) ? state.keepRules[r.cat] : "";
    return `<tr>
      <td class="t">${CAT_ICON[r.cat] || CAT_ICON.other} ${esc(r.label)}</td>
      <td>
        <select class="input select" data-type-rule="${r.cat}" title="Keep rule for ${esc(r.label)}">
          <option value="" ${cur === "" ? "selected" : ""}>Same as main rule</option>
          ${KEEP_RULES.map((k) => `<option value="${k}" ${cur === k ? "selected" : ""}>${esc(KEEP_RULE_LABEL[k].charAt(0).toUpperCase() + KEEP_RULE_LABEL[k].slice(1))}</option>`).join("")}
        </select>
      </td>
    </tr>`;
  }).join("");
  $("#typeRulesDlg").showModal();
}

function saveTypeRules() {
  for (const r of TYPE_RULE_ROWS) {
    const sel = $(`#typeRulesBody select[data-type-rule="${r.cat}"]`);
    const v = sel ? sel.value : "";
    state.keepRules[r.cat] = KEEP_RULES.includes(v) ? v : "";
  }
  savePrefs();
  computeKeepers(true);
  renderTypeRulesButton();
  renderGroupList();
  renderGroupDetail();
  $("#typeRulesDlg").close();
  const set = TYPE_RULE_ROWS.filter((r) => state.keepRules[r.cat]).map((r) => `${r.label}: ${KEEP_RULE_LABEL[state.keepRules[r.cat]]}`);
  showToast(set.length ? `Per-type rules saved. ${set.join(" \u00b7 ")}.` : "Per-type rules cleared. Every type uses the main rule.", "ok");
}

// ------------------------------------------------------------------ exclusions

function cleanPatternList(text) {
  const seen = new Set();
  const out = [];
  for (const line of String(text || "").split(/\r?\n/)) {
    const s = line.trim();
    if (!s || seen.has(s.toLowerCase())) continue;
    seen.add(s.toLowerCase());
    out.push(s);
  }
  return out;
}

function renderExcludeSummary() {
  const el = $("#excludeSummary");
  if (!el) return;
  const d = state.excludeDirs.length;
  const f = state.excludeFiles.length;
  if (!d && !f) {
    el.textContent = "No folder or file names skipped yet.";
    return;
  }
  const parts = [];
  if (d) parts.push(`${d} folder name${d === 1 ? "" : "s"}: ${state.excludeDirs.join(", ")}`);
  if (f) parts.push(`${f} file name${f === 1 ? "" : "s"}: ${state.excludeFiles.join(", ")}`);
  el.textContent = parts.join(" \u00b7 ");
}

function openExclusions() {
  $("#excludeDirsInput").value = state.excludeDirs.join("\n");
  $("#excludeFilesInput").value = state.excludeFiles.join("\n");
  $("#excludeDlg").showModal();
}

function saveExclusions() {
  state.excludeDirs = cleanPatternList($("#excludeDirsInput").value);
  state.excludeFiles = cleanPatternList($("#excludeFilesInput").value);
  savePrefs();
  renderExcludeSummary();
  $("#excludeDlg").close();
  showToast(`Exclusions saved: ${state.excludeDirs.length} folder name${state.excludeDirs.length === 1 ? "" : "s"}, ${state.excludeFiles.length} file name${state.excludeFiles.length === 1 ? "" : "s"}. Scan again to apply them.`, "ok");
}

// ------------------------------------------------------------------ export report

function exportFormat() {
  const r = document.querySelector('input[name="exportFormat"]:checked');
  return r ? r.value : "html";
}

function updateExportHint() {
  const el = $("#exportHint");
  if (!el) return;
  const fmt = exportFormat();
  const name = $("#exportName").value.trim() || "duplicate-report";
  const folder = $("#exportFolder").value.trim();
  const sep = sepOf(folder || "/");
  el.textContent = folder
    ? `The report is saved as: ${folder.replace(/[\\/]+$/, "")}${sep}${name}.${fmt === "csv" ? "csv" : "html"}`
    : "Choose a folder for the report.";
}

function openExportDialog() {
  if (!state.files.length) { showToast("Scan first, then export a report.", "warn"); return; }
  if (!$("#exportFolder").value.trim()) $("#exportFolder").value = state.exportFolder || state.folders[0] || "";
  updateExportHint();
  $("#exportDlg").showModal();
}

async function runExport() {
  const format = exportFormat();
  const folder = $("#exportFolder").value.trim();
  if (!folder) { showToast("Choose a folder for the report.", "warn"); return; }
  const include = { summary: $("#expSummary").checked, groups: $("#expGroups").checked, near: $("#expNear").checked, files: $("#expFiles").checked };
  if (!Object.values(include).some(Boolean)) { showToast("Tick at least one part to include.", "warn"); return; }
  const s = computeSummary();
  state.exportFolder = folder;
  state.exportName = $("#exportName").value.trim();
  savePrefs();
  const t0 = Date.now();
  const payload = {
    action: "export-report",
    format,
    folder,
    name: state.exportName,
    include,
    summary: {
      files: s.files, groups: s.groups, nearGroups: s.nearGroups, extraCopies: s.extraCopies, wastedBytes: s.wastedBytes, folders: state.folders, includeSubfolders: state.includeSubfolders,
      scanStartedAt: state.lastScan ? fmtTime(state.lastScan.startedAt) : "",
      scanFinishedAt: state.lastScan ? fmtTime(state.lastScan.finishedAt) : "",
      scanTime: state.lastScan ? fmtDur(state.lastScan.elapsedMs) : "",
    },
    files: state.files,
    groups: state.groups.map((g) => ({ id: g.id, size: g.size, category: g.category, paths: g.paths, keeper: state.keepers.get(g.id) || g.paths[0] })),
    nearGroups: state.nearGroups.map((g) => ({ id: g.id, category: g.category, duration: g.duration, durationSec: g.durationSec, paths: g.paths, keeper: state.nearKeepers.get(g.id) || g.paths[0] })),
  };
  const btn = $("#exportGo");
  btn.disabled = true;
  try {
    const res = await fetch("/api/action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Could not save the report");
    const t = serverTimes(data, t0);
    logActivity("Export report", t.start, t.end, `Saved ${data.format === "csv" ? "CSV" : "HTML"} report: ${data.path}`, true);
    $("#exportDlg").close();
    showExportResult(data, t);
  } catch (err) {
    logActivity("Export report", t0, Date.now(), "Failed: " + err.message, false);
    showToast(errText(err), "err");
  } finally {
    btn.disabled = false;
  }
}

function showExportResult(data, t) {
  $("#reportTitle").textContent = "Report saved";
  $("#reportBody").innerHTML = `
    <div class="rep-log"><b>File:</b> ${esc(data.path)}<br><b>Size:</b> ${esc(fmtSize(data.bytes))}<br><b>Format:</b> ${data.format === "csv" ? "CSV" : "HTML"}${t ? `<br><b>Started:</b> ${esc(fmtTime(t.start))}<br><b>Finished:</b> ${esc(fmtTime(t.end))}<br><b>Time:</b> ${esc(fmtDur(t.end - t.start))}` : ""}</div>
    <p class="hint">${data.format === "html"
      ? "Double-click the file to open it in your browser. To share the report, send this one .html file."
      : "Open the file in Excel or another spreadsheet app. The Section column groups rows: Summary, Duplicate group, Near-identical group and All files."}</p>`;
  $("#reportScanAgain").hidden = true;
  $("#reportDlg").showModal();
}

// ------------------------------------------------------------------ events

function bindEvents() {
  // Dialog close buttons
  $$("[data-close]").forEach((b) => b.addEventListener("click", () => document.getElementById(b.dataset.close).close()));

  // Help
  $("#btnHelp").addEventListener("click", () => $("#helpDlg").showModal());

  // Recent scans and Scan again
  $("#recentList").addEventListener("click", (e) => {
    const chip = e.target.closest("[data-recent]");
    if (chip) useRecentScan(Number(chip.dataset.recent));
  });
  $("#btnClearRecent").addEventListener("click", () => {
    state.recentScans = [];
    savePrefs();
    renderRecent();
    showToast("Recent scans cleared.", "ok");
  });
  $("#btnScanAgain").addEventListener("click", startScan);

  // Live duplicates during a scan
  $("#btnLiveScan").addEventListener("click", openLiveScan);
  $("#liveScanDlg .x").addEventListener("click", () => {
    if (state.scanning) state.liveDismissed = true;
    closeLiveScan();
  });
  $("#liveScanDlg").addEventListener("close", () => {
    if (state.liveClosingSelf) { state.liveClosingSelf = false; return; }
    if (state.scanning) state.liveDismissed = true;
  });
  $("#liveScanStop").addEventListener("click", () => {
    $("#liveScanStop").disabled = true;
    $("#liveScanInfo").textContent = "Stopping...";
    stopScan();
  });
  $("#liveScanDone").addEventListener("click", () => {
    closeLiveScan();
    if (state.scanning) return;
    if (state.checked.size) {
      switchTab("files");
      renderAll();
      showToast(`${plural(state.checked.size, "file", "files")} selected in the All files tab. Use the remove buttons there to remove them.`, "ok");
    }
  });
  $("#liveScanBody").addEventListener("change", (e) => {
    const cb = e.target.closest("[data-live-check]");
    if (!cb) return;
    if (cb.checked) state.checked.add(cb.dataset.liveCheck);
    else state.checked.delete(cb.dataset.liveCheck);
    const sel = state.checked.size;
    $("#liveScanInfo").textContent = sel ? `${plural(sel, "file", "files")} ticked` : "";
  });

  // Click a column header in All files or in a duplicate group table to sort by that column.
  document.addEventListener("click", (e) => {
    const th = e.target.closest("th[data-sort]");
    if (!th || e.target.closest("input, button, a")) return;
    const key = th.dataset.sort;
    if (th.closest("#groupDetail")) {
      toggleColumnSort(state.groupSort, key);
      renderGroupDetail();
    } else if (th.closest("#filesTableWrap")) {
      toggleColumnSort(state.filesSort, key);
      renderFilesTable();
    }
  });

  // Right-click a column header (live window or results tables) to add or hide columns.
  document.addEventListener("contextmenu", (e) => {
    const th = e.target.closest("th");
    const table = th && th.closest("table.data");
    if (!table) { closeColumnMenu(); return; }
    const scope = table.closest("#liveScanDlg") ? "live" : table.closest("#results") ? "main" : null;
    if (!scope) return;
    e.preventDefault();
    openColumnMenu(e.clientX, e.clientY, scope, th);
  });
  $("#colMenu").addEventListener("change", (e) => {
    const cb = e.target.closest("[data-col-toggle]");
    if (!cb || !colMenuScope) return;
    const scope = colMenuScope;
    const map = scope === "live" ? state.liveColumns : state.columns;
    const key = cb.dataset.colToggle;
    if (!cb.checked && Object.values(map).filter(Boolean).length <= 1) {
      cb.checked = true;
      showToast("Keep at least one column.", "warn");
      return;
    }
    map[key] = cb.checked;
    savePrefs();
    if (scope === "live") renderLiveScan();
    else {
      // Rebuild the whole results view: the group tables are drawn again too.
      renderAll();
    }
  });
  document.addEventListener("click", (e) => {
    if (!e.target.closest("#colMenu")) closeColumnMenu();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeColumnMenu();
  });

  // Time log
  $("#btnTimelog").addEventListener("click", openTimelog);
  $("#btnClearTimelog").addEventListener("click", () => {
    state.activityLog = [];
    savePrefs();
    renderActivity();
    showToast("Time log cleared.", "ok");
  });

  // Exclusions
  $("#btnExclusions").addEventListener("click", openExclusions);
  $("#excludeSave").addEventListener("click", saveExclusions);

  // Export report
  $("#btnExport").addEventListener("click", openExportDialog);
  $$('input[name="exportFormat"]').forEach((r) => r.addEventListener("change", updateExportHint));
  $("#exportName").addEventListener("input", updateExportHint);
  $("#exportFolder").addEventListener("input", updateExportHint);
  $("#btnBrowseExport").addEventListener("click", () => {
    openBrowser("Choose folder for the report", $("#exportFolder").value.trim() || state.folders[0] || "", (p) => {
      $("#exportFolder").value = p;
      updateExportHint();
    });
  });
  $("#exportGo").addEventListener("click", runExport);

  // Folders
  $("#btnAddFolder").addEventListener("click", () => {
    openBrowser("Add folder to scan", "", (p) => {
      if (!state.folders.includes(p)) state.folders.push(p);
      renderFolders();
      renderMergeSources();
      savePrefs();
    });
  });
  $("#folderList").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-remove-folder]");
    if (!btn) return;
    state.folders.splice(Number(btn.dataset.removeFolder), 1);
    renderFolders();
    renderMergeSources();
    savePrefs();
  });
  $("#chkSubfolders").addEventListener("change", (e) => {
    state.includeSubfolders = e.target.checked;
    savePrefs();
  });
  $("#typeChips").addEventListener("change", (e) => {
    const cb = e.target.closest("input[data-cat]");
    if (!cb) return;
    state.types[cb.dataset.cat] = cb.checked;
    savePrefs();
  });

  // Scan
  $("#btnScan").addEventListener("click", startScan);
  $("#btnStop").addEventListener("click", stopScan);

  // Quarantine manager
  $("#btnQuarantine").addEventListener("click", openQuarantineManager);
  $("#btnQuarantineList").addEventListener("click", loadQuarantineList);
  $("#btnQuarantineBrowse").addEventListener("click", () => {
    openBrowser("Choose quarantine folder", $("#quarantinePath").value.trim(), (p) => {
      $("#quarantinePath").value = p;
      loadQuarantineList();
    });
  });
  $("#btnQuarantineRestore").addEventListener("click", () => openQuarantineConfirm("restore"));
  $("#btnQuarantineDelete").addEventListener("click", () => openQuarantineConfirm("delete"));
  $("#quarantineConfirmGo").addEventListener("click", runQuarantineConfirm);
  $("#quarantineConfirmDlg").addEventListener("close", () => { quarantinePending = null; });
  $("#quarantineTableWrap").addEventListener("change", (e) => {
    const t = e.target;
    if (t.id === "chkAllQuarantine") {
      quarantineChecked = new Set(t.checked ? quarantineFiles.map((f) => f.path) : []);
      $$(".q-check", $("#quarantineTableWrap")).forEach((cb) => { cb.checked = t.checked; });
    } else if (t.classList.contains("q-check")) {
      if (t.checked) quarantineChecked.add(t.dataset.qp);
      else quarantineChecked.delete(t.dataset.qp);
      const all = $("#chkAllQuarantine");
      if (all) {
        all.checked = quarantineFiles.length > 0 && quarantineChecked.size === quarantineFiles.length;
        all.indeterminate = quarantineChecked.size > 0 && quarantineChecked.size < quarantineFiles.length;
      }
    }
    updateQuarantineButtons();
  });

  // Undo
  $("#btnUndo").addEventListener("click", openUndo);
  $("#undoGo").addEventListener("click", runUndo);

  // Empty folders
  $("#btnEmptyDirs").addEventListener("click", checkEmptyDirs);
  $("#btnOpenMerge").addEventListener("click", () => {
    if (!state.folders.length) { showToast("Add at least one folder first.", "warn"); return; }
    $("#results").hidden = false;
    switchTab("merge");
    $("#panel-merge").scrollIntoView({ block: "start", behavior: "smooth" });
  });
  $("#emptyGo").addEventListener("click", removeEmptyFolders);

  // Tabs
  $$(".tab").forEach((t) => t.addEventListener("click", () => switchTab(t.dataset.tab)));

  // Groups
  $("#groupSearch").addEventListener("input", renderGroupList);
  $("#groupList").addEventListener("click", (e) => {
    const item = e.target.closest("[data-group]");
    if (!item) return;
    state.selectedGroupId = item.dataset.group;
    renderGroupList();
    renderGroupDetail();
  });

  // Near-identical
  $("#nearSearch").addEventListener("input", renderNearList);
  $("#nearList").addEventListener("click", (e) => {
    const item = e.target.closest("[data-near]");
    if (!item) return;
    state.selectedNearId = item.dataset.near;
    renderNearList();
    renderNearDetail();
  });
  $("#keepRule").addEventListener("change", (e) => {
    state.keepRule = e.target.value;
    savePrefs();
    computeKeepers(true);
    renderGroupList();
    renderGroupDetail();
    renderTypeRulesButton();
    showToast("Main rule: " + (KEEP_RULE_LABEL[state.keepRule] || state.keepRule) + ". It applies to every type that has no rule of its own.", "ok");
  });
  $("#btnTypeRules").addEventListener("click", openTypeRulesDialog);
  $("#btnRemoveAllExtras").addEventListener("click", openRemoveAllExtras);
  $("#typeRulesSave").addEventListener("click", saveTypeRules);

  // All files table
  $("#fileSearch").addEventListener("input", renderFilesTable);
  $("#fileTypeFilter").addEventListener("change", renderFilesTable);
  $("#fileResFilter").addEventListener("change", renderFilesTable);
  $("#fileSizeFilter").addEventListener("change", renderFilesTable);
  $("#filesTableWrap").addEventListener("change", (e) => {
    const t = e.target;
    if (t.id === "chkAllFiles") {
      for (const id of visibleFileIds) {
        if (t.checked) state.checked.add(id);
        else state.checked.delete(id);
      }
      renderFilesTable();
      return;
    }
    if (t.classList.contains("file-check")) {
      if (t.checked) state.checked.add(t.dataset.id);
      else state.checked.delete(t.dataset.id);
      const row = t.closest("tr");
      if (row) row.classList.toggle("kept", t.checked);
      const all = $("#chkAllFiles");
      if (all) {
        const visibleChecked = visibleFileIds.filter((id) => state.checked.has(id)).length;
        all.checked = visibleFileIds.length > 0 && visibleChecked === visibleFileIds.length;
        all.indeterminate = visibleChecked > 0 && visibleChecked < visibleFileIds.length;
      }
      updateFileButtons();
    }
  });
  $("#filesTableWrap").addEventListener("click", (e) => {
    if (e.target.closest("input,button,a")) return;
    const row = e.target.closest("tr[data-id]");
    if (!row) return;
    const id = row.dataset.id;
    if (state.checked.has(id)) state.checked.delete(id);
    else state.checked.add(id);
    const cb = $(".file-check", row);
    if (cb) cb.checked = state.checked.has(id);
    row.classList.toggle("kept", state.checked.has(id));
    updateFileButtons();
  });
  $("#btnCompareFiles").addEventListener("click", () => {
    const files = [...state.checked].map((id) => state.fileMap.get(id)).filter(Boolean);
    if (files.length < 2) { showToast("Pick at least 2 files to compare.", "warn"); return; }
    if (files.length > 4) { showToast("Pick 2 to 4 files to compare.", "warn"); return; }
    openCompare(files);
  });
  $("#btnQuarantineFiles").addEventListener("click", () => removePaths([...state.checked], "quarantine"));
  $("#btnDeleteFiles").addEventListener("click", () => removePaths([...state.checked], "delete"));
  $("#btnFileCols").addEventListener("click", openColumnsDialog);
  $("#columnsBody").addEventListener("change", (e) => {
    const cb = e.target.closest("input[data-col]");
    if (!cb) return;
    if (!cb.checked && COLUMNS.filter((c) => state.columns[c.key]).length === 1) {
      cb.checked = true;
      showToast("Keep at least one column on.", "warn");
      return;
    }
    state.columns[cb.dataset.col] = cb.checked;
    savePrefs();
    renderGroupDetail();
    renderFilesTable();
  });

  // Merge
  $("#btnBrowseMerge").addEventListener("click", () => {
    openBrowser("Choose target folder", $("#mergeTarget").value.trim() || state.mergeTarget || "", (p) => {
      $("#mergeTarget").value = p;
      state.mergeTarget = p;
      savePrefs();
    });
  });
  $("#mergeTarget").addEventListener("change", (e) => {
    state.mergeTarget = e.target.value.trim();
    savePrefs();
  });
  $("#btnMerge").addEventListener("click", runMerge);
  $("#btnMergeStop").addEventListener("click", stopMerge);

  // Sort by type
  $("#btnBrowseSort").addEventListener("click", () => {
    openBrowser("Choose target folder", $("#sortTarget").value.trim() || state.sortTarget || "", (p) => {
      $("#sortTarget").value = p;
      state.sortTarget = p;
      savePrefs();
    });
  });
  $("#sortTarget").addEventListener("change", (e) => {
    state.sortTarget = e.target.value.trim();
    savePrefs();
  });
  $("#sortTypes").addEventListener("change", (e) => {
    const cb = e.target.closest("input[data-cat]");
    if (!cb) return;
    state.sortTypes[cb.dataset.cat] = cb.checked;
    savePrefs();
  });
  $("#btnSort").addEventListener("click", runSort);
  $("#btnSortStop").addEventListener("click", stopMerge);
  $("#planGo").addEventListener("click", confirmPlan);
  $("#planDlg").addEventListener("close", () => { pendingPlan = null; });
  $("#reportScanAgain").addEventListener("click", () => {
    $("#reportDlg").close();
    switchTab("groups");
    startScan();
  });

  // Confirm dialog
  $("#confirmBody").addEventListener("change", (e) => {
    if (e.target.name === "removeMode") syncConfirmMode();
  });
  $("#confirmBody").addEventListener("click", (e) => {
    if (e.target.id === "qDirBrowse") {
      openBrowser("Choose quarantine folder", $("#qDirInput").value.trim(), (p) => {
        const inp = $("#qDirInput");
        if (inp) inp.value = p;
      });
    }
  });
  $("#confirmGo").addEventListener("click", runRemove);
  $("#confirmDeleteGo").addEventListener("click", async () => {
    $("#confirmDeleteDlg").close();
    await performRemove("delete", "");
  });

  // Browser dialog
  $("#browserPlaces").addEventListener("click", (e) => {
    const b = e.target.closest("[data-goto]");
    if (b) browseTo(b.dataset.goto);
  });
  $("#browserDirs").addEventListener("click", (e) => {
    const row = e.target.closest("[data-goto]");
    if (row) browseTo(row.dataset.goto);
  });
  $("#browserUp").addEventListener("click", (e) => {
    const parent = e.currentTarget.dataset.parent;
    if (parent) browseTo(parent);
  });
  $("#browserGo").addEventListener("click", () => browseTo($("#browserPath").value.trim()));
  $("#browserPath").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); browseTo($("#browserPath").value.trim()); }
  });
  $("#browserPick").addEventListener("click", () => {
    const dir = browserCwd;
    const cb = browserPick;
    browserPick = null;
    $("#browserDlg").close();
    if (dir && cb) cb(dir);
  });
  $("#browserDlg").addEventListener("close", () => { browserPick = null; });
}

// Does this app run on Windows, where files can go to the Recycle Bin?
async function loadPlatformInfo() {
  try {
    const r = await fetch("/api/ping");
    const data = await r.json();
    state.recycleBin = !!data.recycleBin;
  } catch { /* keep the Recycle Bin option off */ }
}

function init() {
  loadPrefs();
  loadPlatformInfo();
  loadSavedScan();
  $("#chkSubfolders").checked = state.includeSubfolders;
  $$("#typeChips input[data-cat]").forEach((cb) => { cb.checked = !!state.types[cb.dataset.cat]; });
  $("#keepRule").value = state.keepRule;
  renderTypeRulesButton();
  $("#mergeTarget").value = state.mergeTarget;
  $("#sortTarget").value = state.sortTarget;
  $("#exportFolder").value = state.exportFolder;
  $("#exportName").value = state.exportName;
  $$("#sortTypes input[data-cat]").forEach((cb) => { cb.checked = !!state.sortTypes[cb.dataset.cat]; });
  bindEvents();
  bindDropTarget();
  renderFolders();
  renderRecent();
  renderExcludeSummary();
  renderMergeSources();
  renderSortPanel();
  loadStartFolders();
}

init();
