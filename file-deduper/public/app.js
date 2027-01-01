"use strict";

// Retry safe read requests when the app server cannot be reached for a short
// time. Changes (remove, delete, quarantine, merge, sort, scan) never repeat.
(function installServerRetry() {
  if (typeof window === "undefined" || typeof window.fetch !== "function") return;
  const nativeFetch = window.fetch.bind(window);
  const delays = [400, 800, 1600, 3000];
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const shouldRetry = (input, init) => {
    const method = String((init && init.method) || (input && input.method) || "GET").toUpperCase();
    if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") return false;
    const url = typeof input === "string" ? input : (input && input.url) || "";
    return !/\/api\/window(?:$|[?#])/.test(url);
  };
  window.fetch = async function (input, init) {
    const opts = init || {};
    if (!shouldRetry(input, opts)) return nativeFetch(input, opts);
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await nativeFetch(input, opts);
        if (attempt > 0) window.dispatchEvent(new Event("dupfinder-server-up"));
        return res;
      } catch (err) {
        const aborted = (err && err.name === "AbortError") || (opts.signal && opts.signal.aborted);
        if (aborted || !err || err.name !== "TypeError" || attempt >= delays.length) throw err;
        await sleep(delays[attempt]);
      }
    }
  };
})();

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
// Time of day with seconds, for example 10:31:05.
const fmtClock = (ms) => (ms ? new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "\u2014");
// Running timer: 0:12, 12:05 or 1:02:03.
const fmtHms = (ms) => {
  const total = Math.max(0, Math.floor((ms || 0) / 1000));
  const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
};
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
  { key: "ext", label: "File extension" },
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
const DEFAULT_COLUMNS = { name: true, ext: true, size: true, type: true, length: true, quality: true, resolution: false, codec: false, bitrate: false, created: true, modified: true, path: true };
// Columns of the live duplicates window (during a scan), in display order.
const LIVE_COLUMNS = ["name", "ext", "type", "path", "size", "length", "quality", "resolution", "codec", "bitrate", "created", "modified"];
const LIVE_COLUMN_LABEL = { name: "File name", ext: "Extension", type: "File type", path: "File path", size: "Size", length: "Length", quality: "Quality", resolution: "Resolution", codec: "Codec", bitrate: "Bitrate", created: "Date created", modified: "Date modified" };
const DEFAULT_LIVE_COLUMNS = { name: true, ext: true, type: true, path: true, size: true, length: true, quality: true, resolution: true, codec: true, bitrate: true, created: false, modified: false };
const KEEP_RULE_LABEL = { "newest-largest": "keep the newest file, then the largest", newest: "keep the newest file", oldest: "keep the oldest file", shortest: "keep the copy with the shortest path", "prefer-folder": "keep the copy in the chosen folder", "prefer-drive": "keep the copy on the chosen drive" };
const KEEP_RULES = ["newest-largest", "newest", "oldest", "shortest", "prefer-folder", "prefer-drive"];

const state = {
  folders: [],
  includeSubfolders: true,
  // Scan size limit: "" = all sizes, or a key of SIZE_FILTERS (gt1g, gt500m, ...).
  scanSize: "",
  // Scan extension limit: text like ".jpg, .mp4". Empty = all extensions.
  scanExt: "",
  types: { video: true, audio: true, document: true, image: true, archive: true, other: true },
  files: [],
  fileMap: new Map(),
  groups: [],
  // Group lookup by id, so a scan event does not search the whole group list.
  groupById: new Map(),
  keepers: new Map(),
  nearGroups: [],
  nearKeepers: new Map(),
  // Files that look damaged: [{ id, path, name, folder, size, sizeText, type, reason }].
  corruptFiles: [],
  corruptChecked: new Set(),
  selectedNearId: null,
  keepRule: "newest-largest",
  // Target for the two chosen rules: a folder path and a drive (for example "D:").
  keepFolder: "",
  keepDrive: "",
  // Drives on this computer, from the app server (filled by loadPlatformInfo).
  systemDrives: [],
  // Per-type keep rule. Empty string = use the main keepRule.
  keepRules: { video: "", audio: "", document: "", image: "", archive: "", other: "" },
  // Sort files tool method: "type", "ext", "date" or "size".
  sortBy: "type",
  // Safety: stop a removal that would remove every copy of a group.
  keepOneCopy: true,
  // "dark" (default) or "light".
  theme: "dark",
  // Folder for "Move to another folder" in the remove window.
  moveDir: "",
  // Keep choices picked by hand, by group id: { [groupId]: filePath }. Saved in prefs.
  manualKeepers: {},
  manualNearKeepers: {},
  // 0 byte files from the last scan, and files/folders the scan could not read.
  emptyFiles: [],
  unreadable: [],
  // Sort of the duplicate and near-identical group lists (not saved).
  listSort: { key: "", dir: -1 },
  // Sort of the duplicate group blocks in the live results window (not saved).
  liveListSort: { key: "", dir: -1 },
  columns: { ...DEFAULT_COLUMNS },
  liveColumns: { ...DEFAULT_LIVE_COLUMNS },
  // Column widths in pixels, set by dragging a column edge. Empty = fit to content.
  columnWidths: {},
  liveWidths: {},
  // Column order set by drag and drop. Empty or missing = the default order.
  columnOrder: [],
  // Quarantine auto-clean rule. 0 = off.
  quarantineOlderDays: 0,
  quarantineMaxMb: 0,
  // Column sort of the results tables (not saved). key = column key or null, dir = 1 or -1.
  filesSort: { key: null, dir: 1 },
  groupSort: { key: null, dir: 1 },
  selectedGroupId: null,
  // Groups the user collapsed in the live results window or dialog (group ids).
  collapsedGroups: new Set(),
  checked: new Set(),
  // Files removed while a scan is running. New scan events must not add them again.
  removedIds: new Set(),
  scanning: false,
  abort: null,
  // Time the current or last scan finished (ms). Null while scanning.
  scanFinishedAt: null,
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
  // Saved scan profiles: [{ name, folders: [...], includeSubfolders, types, excludeDirs, excludeFiles, keepRule, keepRules }], newest first.
  profiles: [],
  // Recent finished scans: [{ folders: [...], includeSubfolders, at, startedAt, elapsedMs }], newest first.
  recentScans: [],
  // Scheduled scans: [{ id, name, everyMin, enabled, folders, includeSubfolders, types, excludeDirs, excludeFiles, createdAt, lastRunAt, lastRunId }].
  schedules: [],
  // Summaries of scheduled runs, newest first (from the app server).
  scheduleRuns: [],
  scheduledRunning: false,
  // Background mode: the server keeps running with no window (from /api/settings).
  bgSchedules: false,
  bgBackground: false,
  // Time log: start and finish time of each process, newest first.
  activityLog: [],
  lastScan: null,
  // Live scan window state (not saved).
  liveDismissed: false,
  liveClosingSelf: false,
  // Why the last scan ended when it has no full result: "" | "stopped" | "error".
  liveOutcome: "",
  liveError: "",
};

let visibleFileIds = [];
let pendingRemove = null;
let pendingPlan = null;
let browserPick = null;
let browserCwd = "";
let browserMode = "folder";
let browserPickExt = ".json";
let browserPickedFile = "";

// ------------------------------------------------------------------ prefs

// All settings as one object. It goes to the browser storage and to the app
// server, so settings stay after a port change or cleared browser data.
function prefsObject() {
  return {
    folders: state.folders,
    includeSubfolders: state.includeSubfolders,
    scanSize: state.scanSize,
    scanExt: state.scanExt,
    types: state.types,
    keepRule: state.keepRule,
    keepFolder: state.keepFolder,
    keepDrive: state.keepDrive,
    keepRules: state.keepRules,
    columns: state.columns,
    liveColumns: state.liveColumns,
    columnWidths: state.columnWidths,
    liveWidths: state.liveWidths,
    columnOrder: state.columnOrder,
    quarantineOlderDays: state.quarantineOlderDays,
    quarantineMaxMb: state.quarantineMaxMb,
    removeMode: state.removeMode,
    quarantineDir: state.quarantineDir,
    mergeTarget: state.mergeTarget,
    sortTarget: state.sortTarget,
    sortBy: state.sortBy,
    sortTypes: state.sortTypes,
    keepOneCopy: state.keepOneCopy,
    theme: state.theme,
    moveDir: state.moveDir,
    manualKeepers: state.manualKeepers,
    manualNearKeepers: state.manualNearKeepers,
    exportFolder: state.exportFolder,
    exportName: state.exportName,
    excludeDirs: state.excludeDirs,
    excludeFiles: state.excludeFiles,
    profiles: state.profiles.slice(0, 20),
    recentScans: state.recentScans.slice(0, 8),
    schedules: state.schedules.slice(0, 20),
    activityLog: state.activityLog.slice(0, 50),
  };
}

let prefsLoaded = false;
let prefsTimer = null;

function savePrefs() {
  const prefs = prefsObject();
  try { localStorage.setItem("dupfinder-prefs", JSON.stringify(prefs)); } catch { /* ignore */ }
  syncSchedulesToServer();
  if (prefsLoaded) postPrefs(prefs);
}

// Save settings on the app server a short time after the last change.
function postPrefs(prefs) {
  clearTimeout(prefsTimer);
  prefsTimer = setTimeout(() => {
    try {
      fetch("/api/prefs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ prefs }) }).catch(() => {});
    } catch { /* offline */ }
  }, 300);
}

function syncSchedulesToServer() {
  try {
    fetch("/api/schedules", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ schedules: state.schedules.slice(0, 20) }) }).catch(() => {});
  } catch { /* offline */ }
}

function loadPrefs() {
  try {
    const raw = localStorage.getItem("dupfinder-prefs");
    if (!raw) return;
    applyPrefs(JSON.parse(raw));
  } catch { /* ignore */ }
}

// Check a settings object from a file or the server and put it into the state.
function applyPrefs(p) {
  if (!p || typeof p !== "object") return;
  try {
    if (Array.isArray(p.folders)) state.folders = p.folders.filter((f) => typeof f === "string");
    if (typeof p.includeSubfolders === "boolean") state.includeSubfolders = p.includeSubfolders;
    if (typeof p.scanSize === "string" && (p.scanSize === "" || Object.prototype.hasOwnProperty.call(SIZE_FILTERS, p.scanSize))) state.scanSize = p.scanSize;
    if (typeof p.scanExt === "string") state.scanExt = p.scanExt.slice(0, 500);
    if (p.types && typeof p.types === "object") Object.assign(state.types, p.types);
    if (KEEP_RULES.includes(p.keepRule)) state.keepRule = p.keepRule;
    if (typeof p.keepFolder === "string") state.keepFolder = p.keepFolder.slice(0, 1000);
    if (typeof p.keepDrive === "string") state.keepDrive = normalizeDrive(p.keepDrive);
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
    const readWidths = (obj) => {
      const out = {};
      if (obj && typeof obj === "object") {
        for (const [k, v] of Object.entries(obj)) {
          const n = Number(v);
          if (k.length <= 30 && Number.isFinite(n) && n >= 40 && n <= 2000) out[k] = Math.round(n);
        }
      }
      return out;
    };
    state.columnWidths = readWidths(p.columnWidths);
    state.liveWidths = readWidths(p.liveWidths);
    if (Array.isArray(p.columnOrder)) state.columnOrder = p.columnOrder.filter((k) => COLUMNS.some((c) => c.key === k));
    if (Number.isFinite(Number(p.quarantineOlderDays))) state.quarantineOlderDays = Math.max(0, Math.round(Number(p.quarantineOlderDays)) || 0);
    if (Number.isFinite(Number(p.quarantineMaxMb))) state.quarantineMaxMb = Math.max(0, Math.round(Number(p.quarantineMaxMb)) || 0);
    if (["quarantine", "recycle", "delete"].includes(p.removeMode)) state.removeMode = p.removeMode;
    if (typeof p.quarantineDir === "string") state.quarantineDir = p.quarantineDir;
    if (typeof p.mergeTarget === "string") state.mergeTarget = p.mergeTarget;
    if (typeof p.sortTarget === "string") state.sortTarget = p.sortTarget;
    if (p.sortTypes && typeof p.sortTypes === "object") Object.assign(state.sortTypes, p.sortTypes);
    if (["type", "ext", "date", "size"].includes(p.sortBy)) state.sortBy = p.sortBy;
    if (typeof p.keepOneCopy === "boolean") state.keepOneCopy = p.keepOneCopy;
    if (p.theme === "light" || p.theme === "dark") state.theme = p.theme;
    if (typeof p.moveDir === "string") state.moveDir = p.moveDir.slice(0, 1000);
    const readKeepers = (obj) => {
      const out = {};
      if (obj && typeof obj === "object") {
        for (const [k, v] of Object.entries(obj)) {
          if (typeof k === "string" && k.length <= 200 && typeof v === "string" && v.length <= 1000) out[k] = v;
        }
      }
      return out;
    };
    state.manualKeepers = readKeepers(p.manualKeepers);
    state.manualNearKeepers = readKeepers(p.manualNearKeepers);
    if (typeof p.exportFolder === "string") state.exportFolder = p.exportFolder;
    if (typeof p.exportName === "string") state.exportName = p.exportName;
    if (Array.isArray(p.excludeDirs)) state.excludeDirs = p.excludeDirs.filter((x) => typeof x === "string");
    if (Array.isArray(p.excludeFiles)) state.excludeFiles = p.excludeFiles.filter((x) => typeof x === "string");
    if (Array.isArray(p.profiles)) {
      state.profiles = p.profiles
        .filter((e) => e && typeof e.name === "string" && e.name.trim() && Array.isArray(e.folders) && e.folders.every((f) => typeof f === "string"))
        .map((e) => ({
          name: e.name.trim().slice(0, 60),
          folders: e.folders.slice(),
          includeSubfolders: e.includeSubfolders !== false,
          types: normalizeTypes(e.types),
          excludeDirs: Array.isArray(e.excludeDirs) ? e.excludeDirs.filter((x) => typeof x === "string") : [],
          excludeFiles: Array.isArray(e.excludeFiles) ? e.excludeFiles.filter((x) => typeof x === "string") : [],
          keepRule: KEEP_RULES.includes(e.keepRule) ? e.keepRule : "newest-largest",
          keepFolder: typeof e.keepFolder === "string" ? e.keepFolder.slice(0, 1000) : "",
          keepDrive: typeof e.keepDrive === "string" ? normalizeDrive(e.keepDrive) : "",
          keepRules: normalizeKeepRules(e.keepRules),
        }))
        .slice(0, 20);
    }
    if (Array.isArray(p.recentScans)) {
      state.recentScans = p.recentScans
        .filter((e) => e && Array.isArray(e.folders) && e.folders.length && e.folders.every((f) => typeof f === "string"))
        .map((e) => ({ folders: e.folders.slice(), includeSubfolders: e.includeSubfolders !== false, at: Number(e.at) || 0, startedAt: Number(e.startedAt) || 0, elapsedMs: Number(e.elapsedMs) || 0 }))
        .slice(0, 8);
    }
    if (Array.isArray(p.schedules)) {
      state.schedules = p.schedules
        .filter((e) => e && typeof e.id === "string" && typeof e.name === "string" && e.name.trim() && Array.isArray(e.folders))
        .map((e) => ({
          id: e.id.slice(0, 80),
          name: e.name.trim().slice(0, 60),
          everyMin: SCHEDULE_EVERY.includes(Number(e.everyMin)) ? Number(e.everyMin) : 1440,
          enabled: e.enabled !== false,
          folders: e.folders.filter((f) => typeof f === "string"),
          includeSubfolders: e.includeSubfolders !== false,
          types: normalizeTypes(e.types),
          excludeDirs: Array.isArray(e.excludeDirs) ? e.excludeDirs.filter((x) => typeof x === "string") : [],
          excludeFiles: Array.isArray(e.excludeFiles) ? e.excludeFiles.filter((x) => typeof x === "string") : [],
          createdAt: Number(e.createdAt) || 0,
          lastRunAt: Number(e.lastRunAt) || 0,
          lastRunId: typeof e.lastRunId === "string" ? e.lastRunId : "",
        }))
        .slice(0, 20);
    }
    if (Array.isArray(p.activityLog)) {
      state.activityLog = p.activityLog
        .filter((e) => e && typeof e.name === "string")
        .map((e) => ({ name: e.name, start: Number(e.start) || 0, end: Number(e.end) || 0, result: typeof e.result === "string" ? e.result : "", ok: e.ok !== false }))
        .slice(0, 50);
    }
  } catch { /* ignore */ }
}

// Put the settings in the state into the page controls.
function applyPrefsToUi() {
  applyTheme();
  if ($("#chkKeepOne")) $("#chkKeepOne").checked = state.keepOneCopy !== false;
  if ($("#chkSubfolders")) $("#chkSubfolders").checked = state.includeSubfolders;
  if ($("#scanSize")) $("#scanSize").value = state.scanSize || "";
  if ($("#scanExt")) $("#scanExt").value = state.scanExt || "";
  $$("#typeChips input[data-cat]").forEach((cb) => { cb.checked = !!state.types[cb.dataset.cat]; });
  if ($("#keepRule")) $("#keepRule").value = state.keepRule;
  renderKeepTarget();
  renderTypeRulesButton();
  if ($("#mergeTarget")) $("#mergeTarget").value = state.mergeTarget;
  if ($("#sortTarget")) $("#sortTarget").value = state.sortTarget;
  if ($("#exportFolder")) $("#exportFolder").value = state.exportFolder;
  if ($("#exportName")) $("#exportName").value = state.exportName;
  if ($("#sortBy")) $("#sortBy").value = state.sortBy || "type";
  $$("#sortTypes input[data-cat]").forEach((cb) => { cb.checked = !!state.sortTypes[cb.dataset.cat]; });
  if ($("#quarantineOlderDays")) $("#quarantineOlderDays").value = state.quarantineOlderDays || "";
  if ($("#quarantineMaxMb")) $("#quarantineMaxMb").value = state.quarantineMaxMb || "";
  renderFolders();
  renderProfiles();
  renderRecent();
  renderSchedules();
  renderExcludeSummary();
  renderMergeSources();
  renderSortPanel();
  syncGroupSortControls();
  syncLiveSortControls();
  updateKeepTargetHint();
}

// Read settings from the app server. When the server has none, move the settings
// that are in this browser to the server once.
async function loadServerPrefs() {
  let hadLocal = false;
  try { hadLocal = !!localStorage.getItem("dupfinder-prefs"); } catch { /* ignore */ }
  let serverPrefs = null;
  try {
    const res = await fetch("/api/prefs", { cache: "no-store" });
    const data = await res.json();
    if (res.ok && data && data.prefs && typeof data.prefs === "object" && Object.keys(data.prefs).length) serverPrefs = data.prefs;
  } catch { /* keep the settings already loaded */ }
  if (serverPrefs) {
    applyPrefs(serverPrefs);
    applyPrefsToUi();
    try { localStorage.setItem("dupfinder-prefs", JSON.stringify(prefsObject())); } catch { /* ignore */ }
    try { localStorage.setItem("dupfinder-theme", state.theme === "light" ? "light" : "dark"); } catch { /* ignore */ }
    prefsLoaded = true;
    return;
  }
  prefsLoaded = true;
  if (hadLocal) postPrefs(prefsObject());
}

// File type checkboxes of a profile: every type starts off, only true values stay on.
function normalizeTypes(t) {
  const out = {};
  for (const key of Object.keys(state.types)) out[key] = !!(t && t[key] === true);
  return out;
}

// Per-type keep rules of a profile: empty string means "use the main keep rule".
function normalizeKeepRules(r) {
  const out = {};
  for (const cat of Object.keys(state.keepRules)) out[cat] = r && KEEP_RULES.includes(r[cat]) ? r[cat] : "";
  return out;
}

// ------------------------------------------------------------------ toast + progress

let toastTimer = null;
let toastClickHandler = null;
function showToast(message, kind = "", opts = {}) {
  const el = $("#toast");
  const onClick = opts && typeof opts.onClick === "function" ? opts.onClick : null;
  toastClickHandler = onClick;
  el.textContent = message;
  el.className = "toast " + kind + (onClick ? " clickable" : "");
  el.hidden = false;
  el.setAttribute("role", onClick ? "button" : "status");
  if (onClick) {
    el.setAttribute("tabindex", "0");
    el.title = opts.title || "Click to open";
    el.onclick = () => {
      if (!toastClickHandler) return;
      const fn = toastClickHandler;
      toastClickHandler = null;
      el.hidden = true;
      clearTimeout(toastTimer);
      try { fn(); } catch { /* ignore */ }
    };
    el.onkeydown = (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      if (el.onclick) el.onclick();
    };
  } else {
    el.removeAttribute("tabindex");
    el.removeAttribute("title");
    el.onclick = null;
    el.onkeydown = null;
  }
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, onClick ? 12000 : kind === "err" ? 6500 : 4200);
}

// Browsers use the words "Failed to fetch" when the app server cannot be reached.
// Give a message that says what to do instead.
function errText(err) {
  const msg = (err && err.message) || String(err || "");
  if (/failed to fetch|networkerror|load failed|network request failed/i.test(msg)) {
    return "Cannot reach the app. Open Duplicate File Finder again, or check that its black window is open, then try again. Your settings are safe.";
  }
  return msg;
}

function setProgress(pct, text) {
  const p = Math.max(0, Math.min(100, pct));
  $("#progressWrap").hidden = false;
  $("#progressBar").style.width = p + "%";
  $("#progressPct").textContent = Math.round(p) + "%";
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

// ------------------------------------------------------------------ self-check

const SELF_CHECK_LABEL = { ok: "OK", warn: "Note", fail: "Problem" };

function renderSelfCheck(checks) {
  const body = $("#selfCheckBody");
  const bad = checks.filter((c) => c.state === "fail").length;
  const notes = checks.filter((c) => c.state === "warn").length;
  const head = bad
    ? `<b>${plural(bad, "problem", "problems")} found.</b> Read the Problem lines below, then start the app again.`
    : esc(notes ? "No problems found. Read the Note lines for more information." : "All checks passed.");
  body.innerHTML = `
    <p class="hint" style="margin-top:0">Checks that the app works on this computer. ${head}</p>
    <div class="table-scroll" style="max-height:340px">
      <table class="data self-check">
        <thead><tr><th>Result</th><th>Check</th><th>Details</th></tr></thead>
        <tbody>${checks.map((c) => `<tr>
          <td><span class="check-tag ${esc(c.state)}">${esc(SELF_CHECK_LABEL[c.state] || c.state)}</span></td>
          <td><b>${esc(c.name)}</b></td>
          <td>${esc(c.detail)}</td>
        </tr>`).join("")}</tbody>
      </table>
    </div>`;
}

async function loadSelfCheck() {
  const body = $("#selfCheckBody");
  body.innerHTML = `<p class="hint" style="margin-top:0">Checking the app on this computer...</p>`;
  try {
    const res = await fetch("/api/action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "self-check" }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || "Self-check failed");
    renderSelfCheck(data.checks || []);
  } catch (err) {
    body.innerHTML = `<p class="hint" style="margin-top:0">Cannot run the self-check: ${esc(errText(err))}</p>`;
  }
}

function openSelfCheck() {
  $("#shortcutStatus").textContent = "";
  $("#selfCheckDlg").showModal();
  loadSelfCheck();
}

// Rebuild the Desktop and Send to shortcuts so they point at this .exe (Windows).
async function repairShortcuts() {
  const btn = $("#btnRepairShortcuts");
  const status = $("#shortcutStatus");
  const old = btn.textContent;
  const t0 = Date.now();
  btn.disabled = true;
  btn.textContent = "Repairing...";
  status.textContent = "";
  try {
    const res = await fetch("/api/action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "repair-shortcuts" }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || "Could not repair shortcuts");
    const results = data.results || [];
    const okNames = results.filter((r) => r.ok).map((r) => r.name);
    const bad = results.filter((r) => !r.ok);
    const t = serverTimes(data, t0);
    if (bad.length) {
      const msg = `Repaired ${plural(data.repaired || 0, "shortcut", "shortcuts")}. ${bad[0].name} failed: ${bad[0].error}`;
      status.textContent = msg;
      logActivity("Repair shortcuts", t.start, t.end, msg, false);
      showToast(`Shortcuts: ${plural(bad.length, "shortcut", "shortcuts")} failed.`, "warn");
    } else {
      const msg = `${okNames.join(" and ")} now point to ${data.exePath}`;
      status.textContent = msg + ".";
      logActivity("Repair shortcuts", t.start, t.end, `Repaired: ${okNames.join(", ")}`, true);
      showToast("Shortcuts repaired.", "ok");
    }
  } catch (err) {
    logActivity("Repair shortcuts", t0, Date.now(), "Failed: " + err.message, false);
    showToast(errText(err), "err");
  } finally {
    btn.disabled = false;
    btn.textContent = old;
  }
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
    const r = await fetch("/api/browse" + (p ? "?path=" + encodeURIComponent(p) : "") + (browserMode === "file" ? (p ? "&" : "?") + "file=1&ext=" + encodeURIComponent(browserPickExt) : ""));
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
  const files = data.files || [];
  const pickFile = browserMode === "file";
  const pick = $("#browserPick");
  pick.textContent = pickFile ? "Use this file" : "Use this folder";
  pick.disabled = pickFile && !browserPickedFile;
  let html = "";
  if (pickFile) {
    html += files.length
      ? files.map((f) => `<div class="dir-row${f.path === browserPickedFile ? " picked" : ""}" data-pick-file="${esc(f.path)}"><span class="ic">\u{1F4C4}</span><span>${esc(f.name)}</span><span class="muted" style="margin-left:auto">${esc(fmtSize(f.size))}</span></div>`).join("")
      : `<div class="dir-empty">No files of this kind in this folder.</div>`;
    html += dirs.length
      ? `<div class="dir-sep">Subfolders</div>` + dirs.map((d) => `<div class="dir-row" data-goto="${esc(d.path)}"><span class="ic">\u{1F4C1}</span><span>${esc(d.name)}</span></div>`).join("")
      : "";
  } else {
    html = dirs.length
      ? dirs.map((d) => `<div class="dir-row" data-goto="${esc(d.path)}"><span class="ic">\u{1F4C1}</span><span>${esc(d.name)}</span></div>`).join("")
      : `<div class="dir-empty">No subfolders here. Click <b>Use this folder</b> to pick this folder.</div>`;
  }
  $("#browserDirs").innerHTML = html;
}

// mode "folder" (default): pick a folder. mode "file": pick a file of kind pickExt.
function openBrowser(title, initialPath, onPick, mode = "folder", pickExt = ".json") {
  browserPick = onPick;
  browserMode = mode === "file" ? "file" : "folder";
  browserPickExt = pickExt;
  browserPickedFile = "";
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
  return { files: state.files.length, groups: state.groups.length, nearGroups: state.nearGroups.length, corruptFiles: state.corruptFiles.length, extraCopies, wastedBytes };
}

function visibleColumns() {
  const order = Array.isArray(state.columnOrder) ? state.columnOrder : [];
  const rank = new Map(order.map((k, i) => [k, i]));
  const def = new Map(COLUMNS.map((c, i) => [c.key, i]));
  return COLUMNS.filter((c) => state.columns[c.key]).sort((a, b) => {
    const ra = rank.has(a.key) ? rank.get(a.key) : 1000 + def.get(a.key);
    const rb = rank.has(b.key) ? rank.get(b.key) : 1000 + def.get(b.key);
    return ra - rb;
  });
}

/** Move one column in front of another and keep the full order. */
function moveColumnOrder(fromKey, toKey) {
  if (!fromKey || !toKey || fromKey === toKey) return;
  const keys = COLUMNS.map((c) => c.key);
  const order = [...new Set([...(state.columnOrder || []).filter((k) => keys.includes(k)), ...keys])];
  const from = order.indexOf(fromKey);
  const to = order.indexOf(toKey);
  if (from < 0 || to < 0) return;
  order.splice(from, 1);
  order.splice(order.indexOf(toKey), 0, fromKey);
  state.columnOrder = order;
}

// ------------------------------------------------------------------ column widths

// Default widths (pixels) used once the user drags a column edge.
const DEFAULT_COL_WIDTHS = { name: 220, size: 90, type: 90, length: 90, quality: 80, resolution: 140, codec: 140, bitrate: 90, created: 160, modified: 160, path: 280, __check: 46, __keep: 46, __tick: 46, __remove: 64 };
const MIN_COL_WIDTH = 44;

function widthsFor(scope) {
  return scope === "live" ? state.liveWidths : state.columnWidths;
}

function hasColWidths(scope) {
  return Object.keys(widthsFor(scope) || {}).length > 0;
}

function colWidthPx(scope, key) {
  const m = widthsFor(scope);
  const w = Number(m && m[key]);
  return Math.round(Number.isFinite(w) && w >= MIN_COL_WIDTH ? w : (DEFAULT_COL_WIDTHS[key] || 120));
}

function thWidthAttr(scope, key) {
  return hasColWidths(scope) ? ` style="width:${colWidthPx(scope, key)}px"` : "";
}

function tableWidthAttr(scope, keys) {
  if (!hasColWidths(scope)) return "";
  const total = keys.reduce((s, k) => s + colWidthPx(scope, k), 0);
  return ` style="table-layout:fixed;width:${total}px"`;
}

function colResizer(key) {
  return `<span class="col-resizer" data-resize-col="${esc(key)}" title="Drag to change the column width. Double-click to reset all column widths."></span>`;
}

// Apply the saved widths to every table of one scope in the main document, without a full redraw.
function applyCurrentWidths(scope) {
  const tables = scope === "live"
    ? $$("table.live-table", $("#liveScanBody"))
    : [$("#filesTableWrap table.data"), $("#groupDetail table.data")].filter(Boolean);
  const fixed = hasColWidths(scope);
  for (const t of tables) {
    let total = 0;
    for (const h of t.querySelectorAll("thead th[data-col-key]")) {
      const k = h.dataset.colKey;
      const w = colWidthPx(scope, k);
      if (fixed) h.style.width = w + "px";
      else h.style.width = "";
      total += w;
    }
    t.style.tableLayout = fixed ? "fixed" : "";
    t.style.width = fixed ? total + "px" : "";
  }
}

function resetColumnWidths(scope) {
  if (scope === "live") state.liveWidths = {};
  else state.columnWidths = {};
  savePrefs();
  if (scope === "live") {
    renderLiveScan();
    applyCurrentWidths("live");
  } else {
    renderGroupDetail();
    renderFilesTable();
  }
}

// Drag the right edge of a column header to change its width.
let colDrag = null;
function startColumnDrag(handle, e) {
  const th = handle.closest("th");
  const table = th && th.closest("table.data");
  if (!table) return false;
  const scope = table.closest("#liveScanDlg, #liveScanBody") ? "live" : "main";
  const key = handle.dataset.resizeCol;
  if (!key) return false;
  const store = widthsFor(scope);
  const tableKeys = [];
  const ths = [];
  for (const h of table.querySelectorAll("thead th[data-col-key]")) {
    const k = h.dataset.colKey;
    if (!k) continue;
    const rect = h.getBoundingClientRect();
    const w = Math.round(rect && rect.width) || colWidthPx(scope, k);
    store[k] = w;
    tableKeys.push(k);
    ths.push(h);
  }
  for (const h of ths) h.style.width = colWidthPx(scope, h.dataset.colKey) + "px";
  const total = tableKeys.reduce((s, k) => s + colWidthPx(scope, k), 0);
  table.style.tableLayout = "fixed";
  table.style.width = total + "px";
  colDrag = { scope, key, table, tableKeys, ths, startX: e.clientX, startW: colWidthPx(scope, key) };
  document.body.classList.add("col-resizing");
  return true;
}

function moveColumnDrag(e) {
  if (!colDrag) return;
  const dx = e.clientX - colDrag.startX;
  const w = Math.max(MIN_COL_WIDTH, Math.round(colDrag.startW + dx));
  widthsFor(colDrag.scope)[colDrag.key] = w;
  for (const h of colDrag.ths) {
    if (h.dataset.colKey === colDrag.key) h.style.width = w + "px";
  }
  const total = colDrag.tableKeys.reduce((s, k) => s + colWidthPx(colDrag.scope, k), 0);
  colDrag.table.style.width = total + "px";
}

function endColumnDrag() {
  if (!colDrag) return;
  const scope = colDrag.scope;
  colDrag = null;
  document.body.classList.remove("col-resizing");
  savePrefs();
  applyCurrentWidths(scope);
  if (scope === "live") broadcastLiveState();
}

// File extension in lower case, without the dot. For example "mp4". Empty when there is none.
function fileExt(f) {
  const name = (f && (f.name || f.path)) || "";
  const base = name.slice(Math.max(name.lastIndexOf("\\"), name.lastIndexOf("/")) + 1);
  const i = base.lastIndexOf(".");
  return i > 0 ? base.slice(i + 1).toLowerCase() : "";
}

// Ways to sort the group lists, and the order each one starts with.
// ext: A to Z; date: newest first; size: largest first.
const GROUP_SORTS = ["ext", "date", "size"];
const GROUP_SORT_DEFAULT_DIR = { ext: 1, date: -1, size: -1 };

// Sort groups by the extension, the date modified or the size of the keeper copy.
function sortGroupArray(groups, sort, keeperOf) {
  if (!sort || !GROUP_SORTS.includes(sort.key)) return groups;
  const value = (g) => {
    const k = keeperOf(g);
    if (!k) return sort.key === "ext" ? "" : 0;
    if (sort.key === "ext") return fileExt(k);
    if (sort.key === "date") return Number(k.modified) || 0;
    return Number(k.size) || 0;
  };
  const vals = new Map(groups.map((g) => [g, value(g)]));
  return [...groups].sort((a, b) => {
    const va = vals.get(a), vb = vals.get(b);
    const d = typeof va === "number" && typeof vb === "number"
      ? va - vb
      : String(va).localeCompare(String(vb), undefined, { numeric: true, sensitivity: "base" });
    return d * sort.dir;
  });
}

function mainGroupKeeper(g) {
  const files = g.paths.map((p) => state.fileMap.get(p)).filter(Boolean);
  return state.fileMap.get(state.keepers.get(g.id)) || files[0] || null;
}

function nearGroupKeeper(g) {
  const files = g.paths.map((p) => state.fileMap.get(p)).filter(Boolean);
  return state.fileMap.get(state.nearKeepers.get(g.id)) || files[0] || null;
}

function liveGroupKeeper(g) {
  const files = g.paths.map((p) => state.fileMap.get(p)).filter(Boolean);
  if (!files.length) return null;
  const id = pickKeeper(files);
  return state.fileMap.get(id) || files.find((f) => f.id === id) || files[0];
}

function sortKeyOf(sel) {
  return sel && GROUP_SORTS.includes(sel.value) ? sel.value : "";
}

// Text, arrow and title of a small direction button (ascending / descending).
function syncSortDirButton(dir, sort, key) {
  dir.disabled = !key;
  dir.textContent = sort.dir === 1 ? "\u25B2" : "\u25BC";
  const order = sort.dir === 1 ? "Ascending" : "Descending";
  dir.title = key ? `${order}. Click to sort in the other order.` : "Choose a sort first.";
  dir.setAttribute("aria-label", key ? `${order}. Switch the group sort order.` : "Switch the group sort order");
}

// Show the current group list sort on the controls in the app window.
function syncGroupSortControls() {
  const s = state.listSort;
  const key = GROUP_SORTS.includes(s.key) ? s.key : "";
  for (const pre of ["group", "near"]) {
    const by = $("#" + pre + "SortBy"), dir = $("#" + pre + "SortDir");
    if (by) by.value = key;
    if (dir) syncSortDirButton(dir, s, key);
  }
}

function syncLiveSortControls() {
  const s = state.liveListSort;
  const key = GROUP_SORTS.includes(s.key) ? s.key : "";
  const by = $("#liveSortBy"), dir = $("#liveSortDir");
  if (by) by.value = key;
  if (dir) syncSortDirButton(dir, s, key);
}

// Value of one file for sorting by a column. Numbers compare as numbers, the rest as text.
function sortValue(colKey, f) {
  const info = f.info || {};
  switch (colKey) {
    case "name": return (f.name || "").toLowerCase();
    case "ext": return fileExt(f);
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

function sortHeaderCell(sort, colKey, label, scope = "main") {
  const active = sort.key === colKey;
  const arrow = active ? (sort.dir === 1 ? " \u25B2" : " \u25BC") : "";
  const draggable = !colKey.startsWith("__");
  const tip = "Click to sort by this column. Click again to reverse the order. Right-click to add or hide columns. Drag the header to change the column order. Drag the right edge to change the width.";
  return `<th class="sortable${active ? " sorted" : ""}" data-sort="${colKey}" data-col-key="${colKey}"${draggable ? ' draggable="true"' : ""}${active ? ` aria-sort="${sort.dir === 1 ? "ascending" : "descending"}"` : ""}${thWidthAttr(scope, colKey)} title="${tip}">${esc(label)}${arrow}${colResizer(colKey)}</th>`;
}

/** One table cell for a column and a file. */
function columnCell(colKey, f, isKeeper) {
  const info = f.info || {};
  switch (colKey) {
    case "name":
      return `<td class="name-cell">${esc(f.name)}${isKeeper ? '<span class="keep-tag">KEEP</span>' : ""}${f.hardLink ? '<span class="muted" style="margin-left:6px;font-size:11px" title="Hard link: this path points to the same file data as another path. It is not an extra copy.">hard link</span>' : ""}</td>`;
    case "size":
      return `<td class="num">${esc(f.sizeText)}</td>`;
    case "ext": {
      const ext = fileExt(f);
      return `<td>${esc(ext ? "." + ext : "\u2014")}</td>`;
    }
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

// Compare folder paths without caring about / vs \ and letter case.
function normKeepPath(p) {
  const s = String(p || "").trim().replace(/\\/g, "/");
  if (!s) return "";
  if (s === "/") return "/";
  return s.replace(/\/+$/, "").toLowerCase();
}

function normalizeDrive(v) {
  const s = String(v || "").trim();
  if (!s) return "";
  if (s === "/" || s === "\\") return "/";
  const m = s.match(/^([A-Za-z]):?[\\/]?$/);
  if (m) return m[1].toUpperCase() + ":";
  return s.slice(0, 80);
}

function driveOfPath(p) {
  const s = String(p || "");
  const m = s.match(/^([A-Za-z]):/);
  if (m) return m[1].toUpperCase() + ":";
  const u = s.replace(/\\/g, "/");
  if (u.startsWith("//")) {
    const part = u.slice(2).split("/").filter(Boolean)[0];
    return part ? "//" + part.toLowerCase() : "";
  }
  return u.startsWith("/") ? "/" : "";
}

function fileInKeepFolder(f) {
  const root = normKeepPath(state.keepFolder);
  if (!root) return false;
  const folder = normKeepPath(f.folder);
  if (root === "/") return folder.startsWith("/");
  return folder === root || folder.startsWith(root + "/");
}

function fileOnKeepDrive(f) {
  const want = normalizeDrive(state.keepDrive);
  if (!want) return false;
  return driveOfPath(f.path || f.folder) === want;
}

// Short text that shows the chosen folder or drive of a rule.
function keepTargetText(rule) {
  if (rule === "prefer-folder") return state.keepFolder.trim() ? `folder ${state.keepFolder.trim()}` : "no folder chosen yet";
  if (rule === "prefer-drive") return state.keepDrive ? `drive ${state.keepDrive}` : "no drive chosen yet";
  return "";
}

function keepRuleFullLabel(rule) {
  const base = KEEP_RULE_LABEL[rule] || rule;
  const t = keepTargetText(rule);
  return t ? `${base} (${t})` : base;
}

function pickKeeper(files) {
  const rule = ruleForCategory(files[0] && files[0].category);
  const newestFirst = (a, b) => (b.modified - a.modified) || (b.size - a.size) || (a.path.length - b.path.length) || a.path.localeCompare(b.path);
  const preferred = rule === "prefer-folder" ? fileInKeepFolder : rule === "prefer-drive" ? fileOnKeepDrive : null;
  const sorted = [...files].sort((a, b) => {
    if (preferred) {
      const pa = preferred(a) ? 0 : 1, pb = preferred(b) ? 0 : 1;
      if (pa !== pb) return pa - pb;
      return newestFirst(a, b);
    }
    if (rule === "newest-largest" || rule === "newest") return newestFirst(a, b);
    if (rule === "oldest") return (a.modified - b.modified) || (b.size - a.size) || (a.path.length - b.path.length) || a.path.localeCompare(b.path);
    return (a.path.length - b.path.length) || (b.size - a.size) || a.path.localeCompare(b.path);
  });
  return sorted[0].id;
}

// All drives that can be chosen for the "keep copy on a chosen drive" rule.
function driveChoices() {
  const set = new Set();
  for (const d of state.systemDrives || []) { const n = normalizeDrive(d); if (n) set.add(n); }
  for (const folder of state.folders) { const d = driveOfPath(folder); if (d) set.add(d); }
  for (const f of state.files) { const d = driveOfPath(f.path || f.folder); if (d) set.add(d); }
  return [...set].sort((a, b) => a.localeCompare(b));
}

// Show the folder box or drive list below the Rule box when the rule needs a target.
function updateKeepTargetHint() {
  const el = $("#keepTargetHint");
  if (!el) return;
  if (state.keepRule === "prefer-folder") {
    const folder = state.keepFolder.trim();
    el.textContent = folder
      ? `Keep the copy in ${folder} or in a subfolder. If no copy is there, keep the newest, then the largest.`
      : "Choose the folder to keep. If no copy is in that folder, keep the newest, then the largest.";
  } else if (state.keepRule === "prefer-drive") {
    el.textContent = state.keepDrive
      ? `Keep the copy on drive ${state.keepDrive}. If no copy is on that drive, keep the newest, then the largest.`
      : "Choose the drive to keep. If no copy is on that drive, keep the newest, then the largest.";
  }
}

function renderKeepTarget() {
  const row = $("#keepTargetRow");
  if (!row) return;
  const need = state.keepRule === "prefer-folder" || state.keepRule === "prefer-drive";
  row.hidden = !need;
  if (!need) return;
  const folderRow = $("#keepFolderRow"), driveSel = $("#keepDrive");
  folderRow.hidden = state.keepRule !== "prefer-folder";
  driveSel.hidden = state.keepRule !== "prefer-drive";
  const folderInput = $("#keepFolder");
  if (document.activeElement !== folderInput) folderInput.value = state.keepFolder;
  if (state.keepRule === "prefer-drive") {
    const drives = driveChoices();
    const cur = normalizeDrive(state.keepDrive);
    const opts = [""] .concat(drives);
    if (cur && !drives.includes(cur)) opts.push(cur);
    driveSel.innerHTML = opts.map((d) => `<option value="${esc(d)}" ${d === cur ? "selected" : ""}>${d ? esc(d) : "Choose a drive..."}</option>`).join("");
  }
  updateKeepTargetHint();
}

function computeKeepers(force = false) {
  for (const g of state.groups) {
    // A copy picked by hand stays the keep copy, also after a new scan or a reload.
    const manual = state.manualKeepers[g.id];
    if (manual && g.paths.includes(manual)) { state.keepers.set(g.id, manual); continue; }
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
    const manual = state.manualNearKeepers[g.id];
    if (manual && g.paths.includes(manual)) { state.nearKeepers.set(g.id, manual); continue; }
    if (!force && g.paths.includes(state.nearKeepers.get(g.id))) continue;
    const files = g.paths.map((p) => state.fileMap.get(p)).filter(Boolean);
    if (files.length) state.nearKeepers.set(g.id, pickNearKeeper(files));
  }
}

// Steps of the scan progress bar.
const SCAN_STEPS = ["Find files", "Read details", "Compare files"];

// Draw the steps above a progress bar. Done steps get a tick, the step in work
// is blue, later steps stay grey.
function renderProgressSteps(el, steps, current, allDone = false) {
  if (!el) return;
  el.innerHTML = steps.map((name, i) => {
    const done = allDone || i < current;
    const cls = done ? "done" : i === current ? "active" : "";
    const mark = done ? "&#10003;" : String(i + 1);
    return `<span class="prog-step ${cls}"><span class="num">${mark}</span>${esc(name)}</span>`;
  }).join(`<span class="prog-sep">&rsaquo;</span>`);
}

function updateProgress(ev) {
  const left = (pct) => timeLeftText(state.scanStartedAt, pct);
  const setPct = (pct) => { state.scanPct = pct; };
  const setStep = (i) => {
    if (state.scanStep === i) return;
    state.scanStep = i;
    renderProgressSteps($("#progressSteps"), SCAN_STEPS, i, false);
  };
  const show = (pct, text) => { setPct(pct); setProgress(pct, text); if ($("#liveScanDlg").open) $("#liveScanTitle").textContent = liveScanTitle(); broadcastLiveMeta(); };
  if (ev.phase === "listing") { setStep(0); show(3, withPct(3, ev.text || "Listing files...") + left(3)); return; }
  if (ev.phase === "metadata") {
    setStep(1);
    const pct = ev.total ? 3 + 32 * (ev.done / ev.total) : 15;
    show(pct, withPct(pct, ev.text || "Reading details...") + left(pct));
    return;
  }
  if (ev.phase === "hashing") {
    setStep(2);
    const frac = ev.total ? Math.max(0, Math.min(1, ev.done / ev.total)) : 1;
    const text = ev.text || "Comparing...";
    // Fast check fills 37% to 68%, full check fills 68% to 99%. The bar never goes back.
    const fast = /^Fast check/i.test(text);
    const full = /^Full check/i.test(text);
    const pct = fast ? 37 + 31 * frac : full ? 68 + 31 * frac : ev.total ? 37 + 62 * frac : 99;
    show(pct, withPct(pct, text) + left(pct));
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

// ------------------------------------------------------------------ scan clock

let scanClockTimer = null;

// Start time, running timer while scanning, and end time after the scan.
function scanClockText() {
  if (state.scanning && state.scanStartedAt) {
    return `Start ${fmtClock(state.scanStartedAt)} \u00b7 elapsed ${fmtHms(Date.now() - state.scanStartedAt)} \u00b7 end: when the scan finishes`;
  }
  const startAt = state.scanStartedAt || (state.lastScan && state.lastScan.startedAt);
  const endAt = state.scanFinishedAt || (state.lastScan && state.lastScan.finishedAt);
  if (startAt && endAt) return `Start ${fmtClock(startAt)} \u00b7 end ${fmtClock(endAt)} \u00b7 took ${fmtHms(Math.max(0, endAt - startAt))}`;
  if (startAt) return `Start ${fmtClock(startAt)}`;
  return "";
}

function updateScanClock() {
  const text = scanClockText();
  const main = $("#scanClock");
  if (main) {
    main.textContent = text;
    main.hidden = !state.scanning;
  }
  const live = $("#liveScanClock");
  if (live) live.textContent = text;
  broadcastLiveMeta();
}

function startScanClock() {
  stopScanClock();
  updateScanClock();
  scanClockTimer = setInterval(updateScanClock, 1000);
}

function stopScanClock() {
  if (scanClockTimer) { clearInterval(scanClockTimer); scanClockTimer = null; }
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
  btn.hidden = !state.groups.length;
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
  const open = !state.collapsedGroups.has(g.id);
  return `<details class="live-group" data-live-group="${esc(g.id)}"${open ? " open" : ""}>
    <summary class="live-head" title="Click to collapse or expand this group">${icon} <b>${esc(plural(files.length, "copy", "copies"))}</b> \u00b7 ${esc(files[0].sizeText)} each \u00b7 ${esc(fmtSize(files[0].size * (files.length - 1)))} can be freed</summary>
    <div class="table-scroll">
      <table class="data live-table"${tableWidthAttr("live", ["__remove", ...cols])}>
        <thead><tr><th class="radio-cell" data-col-key="__remove"${thWidthAttr("live", "__remove")}>Remove</th>${cols.map((k) => `<th data-col-key="${k}"${thWidthAttr("live", k)} title="Right-click to add or hide columns. Drag the right edge to change the width.">${esc(LIVE_COLUMN_LABEL[k])}${colResizer(k)}</th>`).join("")}</tr></thead>
        <tbody>${files.map((f) => `<tr class="${f.id === keeper ? "kept" : ""}">
          <td class="radio-cell"><input type="checkbox" data-live-check="${esc(f.id)}" ${state.checked.has(f.id) ? "checked" : ""} title="Tick to select this copy" aria-label="Tick ${esc(f.name)}"></td>
          ${cols.map((k) => liveCell(k, f, f.id === keeper)).join("")}
        </tr>`).join("")}</tbody>
      </table>
    </div>
  </details>`;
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
  ).join("") + `<div class="col-menu-sep"></div><button type="button" class="col-menu-reset" data-col-reset="1">Reset column widths</button>`;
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
  const corruptCount = (state.corruptFiles || []).length;
  const corruptPart = corruptCount ? ` · ${plural(corruptCount, "corrupted file", "corrupted files")}` : "";
  if (!state.scanning && state.liveOutcome === "error") return "Scan failed: " + (state.liveError || "Unknown error") + corruptPart;
  if (!state.scanning && state.liveOutcome === "stopped") return "Scan stopped" + corruptPart;
  const groups = state.groups || [];
  const found = `${plural(groups.length, "duplicate group", "duplicate groups")} found so far`;
  if (state.scanning) {
    const pct = Math.round(state.scanPct || 0);
    return `Scanning ${pct}%: ${found}${corruptPart}`;
  }
  const base = groups.length ? `Scan finished: ${plural(groups.length, "duplicate group", "duplicate groups")}` : "Scan finished: no duplicates found";
  return base + corruptPart;
}

// Long lists are cut while the scan runs and after it, so a big scan cannot
// freeze the window. The scan counts and saved results stay complete.
const LIVE_RUNNING_LIMIT = 50;
const LIVE_FINISHED_LIMIT = 500;
const CORRUPT_ROWS_LIMIT = 500;
const FILE_ROWS_LIMIT = 500;
const GROUP_LIST_LIMIT = 1000;

// Corrupted files in the live window, with the same count and list as the main tab.
function corruptLiveHtml() {
  const list = state.corruptFiles || [];
  const head = `<div class="live-head"><b>Corrupted files</b> <span class="pill">${fmtCount(list.length)}</span></div>`;
  if (!list.length) {
    return `<div class="live-group live-corrupt">${head}<p class="hint" style="margin:0">${state.scanning
      ? "No corrupted files found so far."
      : "No corrupted files found. The checked files look valid."}</p></div>`;
  }
  const shown = list.slice(0, CORRUPT_ROWS_LIMIT);
  const more = list.length > shown.length
    ? `<p class="hint" style="margin:6px 0 0">Showing the first ${fmtCount(shown.length)} of ${fmtCount(list.length)} corrupted files.</p>`
    : "";
  return `<div class="live-group live-corrupt">${head}<div class="table-scroll"><table class="data"><thead><tr>
    <th>File</th><th>Size</th><th>Type</th><th>Problem</th>
  </tr></thead><tbody>${shown.map((f) => `<tr>
    <td class="path" title="${esc(f.path || "")}">${esc(f.path || f.name)}</td>
    <td class="num">${esc(f.sizeText || fmtSize(f.size || 0))}</td>
    <td>${esc(f.type || "")}</td>
    <td>${esc(f.reason || "This file looks damaged.")}</td>
  </tr>`).join("")}</tbody></table></div>${more}</div>`;
}

// Body of the live duplicates window (also sent to the separate results window).
function liveBodyHtml() {
  const scanning = state.scanning;
  const groups = state.groups || [];
  let html;
  if (!groups.length) {
    if (!scanning && state.liveOutcome === "stopped") html = `<p class="hint" style="margin-top:0">Scan stopped. The duplicate groups found before you stopped are gone. Start a new scan to look again.</p>`;
    else if (!scanning && state.liveOutcome === "error") html = `<p class="hint" style="margin-top:0">Scan failed: ${esc(state.liveError || "Unknown error")}</p>`;
    else html = `<p class="hint" style="margin-top:0">${scanning
      ? "Looking for duplicates... Groups appear here as soon as they are found."
      : "No duplicate files found. Every scanned file has different content."}</p>`;
  } else {
    const failNote = !scanning && state.liveOutcome === "error"
      ? `<p class="hint" style="margin-top:0"><b>Scan failed:</b> ${esc(state.liveError || "Unknown error")}. The groups below were found before the failure.</p>`
      : "";
    // The ticked files come from state.checked, so a new group can be drawn at once.
    const sorted = sortGroupArray(groups, state.liveListSort, liveGroupKeeper);
    const cap = scanning ? LIVE_RUNNING_LIMIT : LIVE_FINISHED_LIMIT;
    const shown = sorted.length > cap ? sorted.slice(0, cap) : sorted;
    const moreNote = sorted.length > shown.length
      ? `<p class="hint" style="margin-top:0">Showing the first ${fmtCount(shown.length)} of ${fmtCount(sorted.length)} duplicate groups. ${scanning ? "More groups show here when the scan ends." : "Use the search box in the Duplicates tab to find the others."}</p>`
      : "";
    html = `${failNote}${moreNote}<p class="hint" style="margin-top:0">Duplicate groups appear here as soon as the scan finds them. Tick the copies you want to remove. The ticked files stay selected in the <b>All files</b> tab when the scan ends. Nothing is removed until you confirm. <b>Click a group header</b> to collapse or expand that group. <b>Right-click a column header</b> in the app window to add or hide columns.</p>${shown.map(liveGroupHtml).join("")}`;
  }
  return html + corruptLiveHtml();
}

// Show the duplicate groups found so far. Groups come from the scan stream.
function renderLiveScan() {
  const body = $("#liveScanBody");
  if (!body) return;
  const scanning = state.scanning;
  $("#liveScanTitle").textContent = liveScanTitle();
  $("#liveScanStop").hidden = !scanning;
  $("#liveScanStop").disabled = false;
  $("#liveScanInfo").textContent = liveInfoText();
  const liveClock = $("#liveScanClock");
  if (liveClock) liveClock.textContent = scanClockText();
  syncLiveSortControls();
  body.innerHTML = liveBodyHtml();
  broadcastLiveState();
}

// ------------------------------------------------------------------ separate results window

let resultsWin = null;
let liveChannel = null;
let liveUsingWindow = false;

function liveInfoText() {
  const sel = state.checked.size;
  return sel ? `${plural(sel, "file", "files")} ticked` : "";
}

// The app window and the results window talk over a BroadcastChannel.
function ensureLiveChannel() {
  if (liveChannel || typeof BroadcastChannel === "undefined") return liveChannel;
  liveChannel = new BroadcastChannel("dupfinder-live");
  liveChannel.onmessage = (e) => {
    const msg = e.data || {};
    if (msg.type === "ready") {
      broadcastLiveState();
    } else if (msg.type === "tick") {
      if (!state.fileMap.has(msg.id)) return;
      if (msg.checked) state.checked.add(msg.id);
      else state.checked.delete(msg.id);
      if ($("#liveScanDlg").open) renderLiveScan();
      else {
        broadcastLiveChecks();
        broadcastLiveMeta();
      }
      updateFileButtons();
      if (!$("#panel-files").hidden) renderFilesTable();
    } else if (msg.type === "stop") {
      stopScan();
    } else if (msg.type === "done") {
      afterLiveWindowClosed();
    } else if (msg.type === "toggle-group") {
      if (typeof msg.id !== "string" || !msg.id) return;
      if (msg.open) state.collapsedGroups.delete(msg.id);
      else state.collapsedGroups.add(msg.id);
      if ($("#liveScanDlg").open) renderLiveScan();
      else broadcastLiveState();
    } else if (msg.type === "live-sort") {
      // Sort choice from the separate results window.
      if (msg.flip) {
        if (!state.liveListSort.key) return;
        state.liveListSort.dir = -state.liveListSort.dir;
      } else {
        const key = GROUP_SORTS.includes(msg.key) ? msg.key : "";
        state.liveListSort = { key, dir: key ? GROUP_SORT_DEFAULT_DIR[key] : -1 };
      }
      if ($("#liveScanDlg").open) renderLiveScan();
      else broadcastLiveState();
    } else if (msg.type === "colwidths") {
      const out = {};
      if (msg.widths && typeof msg.widths === "object") {
        for (const [k, v] of Object.entries(msg.widths)) {
          const n = Number(v);
          if (typeof k === "string" && k.length <= 30 && Number.isFinite(n) && n >= MIN_COL_WIDTH && n <= 2000) out[k] = Math.round(n);
        }
      }
      state.liveWidths = out;
      savePrefs();
      renderLiveScan();
      applyCurrentWidths("live");
    } else if (msg.type === "widths-reset") {
      resetColumnWidths("live");
      showToast("Column widths reset for the results window.", "ok");
    }
  };
  return liveChannel;
}

function broadcastLiveState() {
  if (!liveChannel || !resultsWin || resultsWin.closed) return;
  try {
    liveChannel.postMessage({
      type: "state",
      title: liveScanTitle(),
      info: liveInfoText(),
      clock: scanClockText(),
      scanning: !!state.scanning,
      groups: state.groups.length,
      listSort: state.liveListSort,
      checked: [...state.checked],
      html: liveBodyHtml(),
    });
  } catch { /* the window is closing */ }
}

function broadcastLiveMeta() {
  if (!liveChannel || !resultsWin || resultsWin.closed) return;
  try {
    liveChannel.postMessage({ type: "meta", title: liveScanTitle(), info: liveInfoText(), clock: scanClockText(), scanning: !!state.scanning, listSort: state.liveListSort });
  } catch { /* the window is closing */ }
}

function broadcastLiveChecks() {
  if (!liveChannel || !resultsWin || resultsWin.closed) return;
  try { liveChannel.postMessage({ type: "checks", checked: [...state.checked] }); } catch { /* the window is closing */ }
}

// Open the results in its own browser window. It stays open after the scan ends.
// Returns null when the browser blocks the window; the app then uses the dialog.
function openResultsWindow() {
  ensureLiveChannel();
  try {
    if (resultsWin && !resultsWin.closed) {
      resultsWin.focus();
      return resultsWin;
    }
    const w = window.open("results.html", "dupfinder-results", "popup=yes,width=1000,height=800,resizable=yes,scrollbars=yes");
    if (!w) return null;
    resultsWin = w;
    w.focus();
    return w;
  } catch {
    return null;
  }
}

function afterLiveWindowClosed() {
  if (state.scanning) return;
  if (state.checked.size) {
    switchTab("files");
    renderAll();
    showToast(`${plural(state.checked.size, "file", "files")} selected in the All files tab. Use the remove buttons there to remove them.`, "ok");
  }
}

// While a scan runs, many events arrive each second. Draw the live list at most
// every LIVE_DRAW_MS, so the window stays quick when many groups are found.
const LIVE_DRAW_MS = 800;
let liveDrawTimer = null;

function scheduleLive() {
  if (liveDrawTimer) return;
  liveDrawTimer = setTimeout(() => { liveDrawTimer = null; syncLive(); }, LIVE_DRAW_MS);
}

function cancelScheduledLive() {
  if (liveDrawTimer) { clearTimeout(liveDrawTimer); liveDrawTimer = null; }
}

function syncLive() {
  if (liveUsingWindow && resultsWin && resultsWin.closed) {
    resultsWin = null;
    liveUsingWindow = false;
    if (state.scanning) state.liveDismissed = true;
  }
  if (liveUsingWindow && resultsWin) {
    if ($("#liveScanDlg").open) renderLiveScan();
    else broadcastLiveState();
    return;
  }
  if (!$("#liveScanDlg").open && !state.liveDismissed) openLiveScan();
  else renderLiveScan();
}

function openLiveScan() {
  state.liveDismissed = false;
  const w = openResultsWindow();
  if (w) {
    liveUsingWindow = true;
    broadcastLiveState();
    return;
  }
  renderLiveScan();
  $("#liveScanDlg").showModal();
}

function handleScanEvent(ev, ui) {
  switch (ev.type) {
    case "warning": ui.warnings.push(ev.message); break;
    case "error": ui.error = ev.message; break;
    case "file":
      if (state.removedIds.has(ev.file.id)) break;
      state.files.push(ev.file);
      state.fileMap.set(ev.file.id, ev.file);
      // The count is cosmetic while the scan runs: draw it now and then, not for every file.
      if (state.files.length === 1 || state.files.length % 25 === 0) $("#tabFileCount").textContent = fmtCount(state.files.length);
      break;
    case "group": {
      // A group can be sent again with the same id when another copy joins it.
      // Files removed during the scan are left out.
      const paths = (ev.group.paths || []).filter((p) => !state.removedIds.has(p));
      const existing = state.groupById.get(ev.group.id);
      if (paths.length < 2) {
        if (existing) {
          state.groups.splice(state.groups.indexOf(existing), 1);
          state.groupById.delete(ev.group.id);
        }
        updateLiveButton();
        scheduleLive();
        break;
      }
      const group = paths.length === ev.group.paths.length ? ev.group : { ...ev.group, paths };
      if (existing) {
        existing.size = group.size;
        existing.category = group.category;
        existing.paths = group.paths;
      } else {
        state.groups.push(group);
        state.groupById.set(group.id, group);
      }
      updateLiveButton();
      scheduleLive();
      break;
    }
    case "near-group": {
      const paths = (ev.group.paths || []).filter((p) => !state.removedIds.has(p));
      if (paths.length >= 2) state.nearGroups.push(paths.length === ev.group.paths.length ? ev.group : { ...ev.group, paths });
      break;
    }
    case "corrupt":
      if (ev.file && !state.corruptFiles.some((x) => x.path === ev.file.path)) {
        const f = { ...ev.file, id: ev.file.id || ev.file.path };
        state.corruptFiles.push(f);
        if (!state.fileMap.has(f.id)) state.fileMap.set(f.id, f);
        $("#tabCorruptCount").textContent = fmtCount(state.corruptFiles.length);
        scheduleLive();
      }
      break;
    case "progress": updateProgress(ev); break;
    case "done":
      ui.summary = ev.summary;
      state.emptyFiles = Array.isArray(ev.summary.emptyList) ? ev.summary.emptyList : [];
      state.unreadable = Array.isArray(ev.summary.unreadableItems) ? ev.summary.unreadableItems : [];
      $("#tabFileCount").textContent = fmtCount(state.files.length);
      // Same order as the results list: most wasted space first.
      state.groups.sort((a, b) => b.size * (b.paths.length - 1) - a.size * (a.paths.length - 1));
      cancelScheduledLive();
      renderLiveScan();
      break;
  }
}

// Start a scan. Warn first when a folder is a whole drive, a network folder or
// a Windows system folder.
async function startScan(opts = {}) {
  if (state.scanning) return;
  if (!state.folders.length) { showToast("Add at least one folder first.", "warn"); return; }
  if (!Object.values(state.types).some(Boolean)) { showToast("Turn on at least one file type.", "warn"); return; }
  const force = !!(opts && opts.force === true);
  if (!force) {
    const risky = riskyScanFolders(state.folders);
    if (risky.length) { openScanWarn(risky); return; }
  }
  return runScanNow();
}

async function runScanNow() {
  if (state.scanning) return;

  const t0 = Date.now();
  state.scanning = true;
  state.liveOutcome = "";
  state.liveError = "";
  state.abort = new AbortController();
  cancelScheduledLive();
  state.files = [];
  state.fileMap = new Map();
  state.groups = [];
  state.groupById = new Map();
  state.emptyFiles = [];
  state.unreadable = [];
  state.keepers = new Map();
  state.nearGroups = [];
  state.nearKeepers = new Map();
  state.corruptFiles = [];
  state.corruptChecked = new Set();
  state.selectedNearId = null;
  state.checked = new Set();
  state.removedIds = new Set();
  state.selectedGroupId = null;
  closeLiveScan();
  state.liveDismissed = false;
  $("#btnLiveScan").hidden = true;
  $("#results").hidden = true;
  $("#btnScan").disabled = true;
  $("#btnStop").hidden = false;
  state.scanStartedAt = t0;
  state.scanFinishedAt = null;
  state.scanPct = 1;
  state.scanStep = 0;
  renderProgressSteps($("#progressSteps"), SCAN_STEPS, 0, false);
  setProgress(1, "1% \u00b7 Starting scan...");
  startScanClock();
  $("#tabFileCount").textContent = "0";
  $("#tabGroupCount").textContent = "0";
  $("#tabNearCount").textContent = "0";
  $("#btnExport").disabled = true;

  // Open the separate results window now, while the click still counts as a user action.
  // If the browser blocks it, the app uses the window inside the app page instead.
  liveUsingWindow = false;
  if (openResultsWindow()) liveUsingWindow = true;
  broadcastLiveState();

  const ui = { summary: null, error: null, warnings: [], stopped: false };
  try {
    const res = await fetch("/api/scan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ folders: state.folders, includeSubfolders: state.includeSubfolders, sizeFilter: state.scanSize, extensions: state.scanExt, types: state.types, excludeDirs: state.excludeDirs, excludeFiles: state.excludeFiles }),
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
    cancelScheduledLive();
    stopScanClock();
    state.scanFinishedAt = Date.now();
    $("#btnScan").disabled = false;
    $("#btnStop").hidden = true;
    $("#progressWrap").hidden = true;
  }

  const tEnd = Date.now();
  state.scanFinishedAt = tEnd;
  updateScanClock();
  updateLiveButton();
  if (ui.error && !ui.summary) {
    state.liveOutcome = "error";
    state.liveError = ui.error;
    closeLiveScan();
    renderLiveScan();
    logActivity("Scan", t0, tEnd, "Failed: " + ui.error, false);
    showToast(ui.error, "err");
    return;
  }
  if (ui.stopped || !ui.summary) {
    state.liveOutcome = ui.stopped ? "stopped" : "error";
    state.liveError = ui.stopped ? "" : "The scan ended without a result.";
    closeLiveScan();
    state.files = [];
    state.fileMap = new Map();
    state.groups = [];
    state.groupById = new Map();
    state.checked = new Set();
    renderLiveScan();
    updateFileButtons();
    logActivity("Scan", t0, tEnd, ui.stopped ? "Stopped by you" : "Failed", !ui.stopped);
    showToast(ui.stopped ? "Scan stopped." : "Scan failed.", "warn");
    return;
  }
  if (ui.warnings.length) showToast(ui.warnings[0], "warn");
  state.summary = ui.summary;
  const scanStart = Date.parse(ui.summary.startedAt) || t0;
  const scanEnd = Date.parse(ui.summary.finishedAt) || tEnd;
  state.lastScan = { startedAt: scanStart, finishedAt: scanEnd, elapsedMs: ui.summary.elapsedMs || (scanEnd - scanStart) };
  state.scanStartedAt = scanStart;
  state.scanFinishedAt = scanEnd;
  updateScanClock();
  computeKeepers(true);
  computeNearKeepers(true);
  state.selectedGroupId = state.groups.length ? state.groups[0].id : null;
  state.selectedNearId = state.nearGroups.length ? state.nearGroups[0].id : null;
  // Update the live window to its finished state. A separate results window stays open.
  renderLiveScan();
  $("#results").hidden = false;
  showLastScan(false);
  addRecentScan();
  switchTab("groups");
  renderAll();
  const nearText = state.nearGroups.length ? `, ${plural(state.nearGroups.length, "near-identical group", "near-identical groups")}` : "";
  const corruptText = state.corruptFiles.length ? `, ${plural(state.corruptFiles.length, "corrupted file", "corrupted files")}` : "";
  const cacheText = state.summary.hashCacheHits ? `, ${plural(state.summary.hashCacheHits, "hash", "hashes")} reused from cache` : "";
  const hardLinksSkipped = Number(state.summary.hardLinksSkipped) || 0;
  const hardLinkText = hardLinksSkipped ? `, ${plural(hardLinksSkipped, "hard-link copy", "hard-link copies")} skipped (same file on disk)` : "";
  logActivity("Scan", scanStart, scanEnd, `${plural(state.summary.files, "file", "files")}, ${plural(state.groups.length, "duplicate group", "duplicate groups")}${nearText}${corruptText}${cacheText}${hardLinkText}`, true);
  const hardLinkNote = hardLinksSkipped ? ` ${plural(hardLinksSkipped, "hard-link copy is", "hard-link copies are")} the same file on disk and ${hardLinksSkipped === 1 ? "is" : "are"} not listed as extra copies.` : "";
  if (state.groups.length || state.nearGroups.length || state.corruptFiles.length) showToast(`Scan finished: ${fmtCount(state.summary.files)} files, ${fmtCount(state.groups.length)} duplicate groups${nearText}${corruptText}.${hardLinkNote}`, state.corruptFiles.length ? "warn" : "ok");
  else showToast(`Scan finished: ${fmtCount(state.summary.files)} files, no duplicates or corrupted files found.${hardLinkNote}`, "ok");
}

function stopScan() {
  if (state.abort) state.abort.abort();
}

// Line above the results: when the last scan finished and how long it took.
function showLastScan(restored) {
  const ls = state.lastScan;
  const lastEl = $("#lastScanText");
  if (!lastEl || !ls) return;
  lastEl.textContent = `Last scan: start ${fmtClock(ls.startedAt)} \u00b7 end ${fmtClock(ls.finishedAt)} \u00b7 took ${fmtDur(ls.elapsedMs)}${restored ? " \u00b7 saved result" : ""}`;
  const cacheNote = state.summary && state.summary.hashCacheHits ? `\nHashes reused from cache: ${fmtCount(state.summary.hashCacheHits)}` : "";
  const hardLinkNote = state.summary && state.summary.hardLinksSkipped ? `\nHard-link copies skipped: ${fmtCount(state.summary.hardLinksSkipped)} (the same file on disk, not listed as extra copies)` : "";
  lastEl.title = `Started: ${fmtTime(ls.startedAt)}\nFinished: ${fmtTime(ls.finishedAt)}\nTime: ${fmtDur(ls.elapsedMs)}${restored ? "\nThis result was saved by the last scan and loaded again." : ""}${cacheNote}${hardLinkNote}`;
  showScanChange();
}

// Line under the last-scan line: new groups, groups gone and the change in the
// space you can free, compared with the saved scan before this one.
function showScanChange() {
  const el = $("#scanChangeText");
  if (!el) return;
  const ch = state.summary && state.summary.changes;
  if (!ch || typeof ch !== "object") {
    el.hidden = true;
    el.textContent = "";
    el.title = "";
    return;
  }
  const ng = Number(ch.newGroups) || 0;
  const gg = Number(ch.goneGroups) || 0;
  const delta = Number(ch.wastedDelta) || 0;
  const prevAt = ch.prevFinishedAt ? Date.parse(ch.prevFinishedAt) || 0 : 0;
  const when = prevAt ? ` at ${fmtClock(prevAt)}` : "";
  const sign = delta < 0 ? "\u2212" : delta > 0 ? "+" : "";
  const space = delta === 0 ? "no change in the space you can free" : `space you can free ${sign}${fmtSize(Math.abs(delta))}`;
  if (!ng && !gg && !delta) {
    el.textContent = `Since the last scan${when}: no change.`;
  } else {
    el.textContent = `Since the last scan${when}: ${plural(ng, "new duplicate group", "new duplicate groups")}, ${plural(gg, "duplicate group", "duplicate groups")} gone, ${space}.`;
  }
  el.title = `Compared with the saved scan before this one${prevAt ? " (finished " + fmtTime(prevAt) + ")" : ""}.\nNew duplicate groups: ${fmtCount(ng)}\nDuplicate groups gone: ${fmtCount(gg)}\nSpace extra copies take before: ${fmtSize(Number(ch.prevWastedBytes) || 0)}\nChange in the space you can free: ${sign}${fmtSize(Math.abs(delta))}`;
  el.hidden = false;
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
  state.groupById = new Map(state.groups.map((g) => [g.id, g]));
  state.nearGroups = (Array.isArray(saved.nearGroups) ? saved.nearGroups : [])
    .map((g) => ({ ...g, paths: (g.paths || []).filter((p) => state.fileMap.has(p)) }))
    .filter((g) => g.paths.length > 1);
  setCorruptFiles(Array.isArray(saved.corruptFiles)
    ? saved.corruptFiles.filter((x) => x && x.path)
    : files.filter((f) => f.corrupt).map((f) => ({ id: f.id, path: f.path, name: f.name, folder: f.folder, size: f.size, sizeText: f.sizeText, type: f.type, ext: f.ext, reason: f.corrupt })));
  state.corruptChecked = new Set();
  state.keepers = new Map();
  state.nearKeepers = new Map();
  computeKeepers(true);
  computeNearKeepers(true);
  state.selectedGroupId = state.groups.length ? state.groups[0].id : null;
  state.selectedNearId = state.nearGroups.length ? state.nearGroups[0].id : null;
  state.checked = new Set();
  const s = saved.summary || {};
  state.summary = s;
  state.emptyFiles = Array.isArray(saved.emptyFiles) ? saved.emptyFiles : (Array.isArray(s.emptyList) ? s.emptyList : []);
  state.unreadable = Array.isArray(saved.unreadable) ? saved.unreadable : (Array.isArray(s.unreadableItems) ? s.unreadableItems : []);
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
  const notes = [];
  const bad = state.unreadable || [];
  if (bad.length) {
    notes.push(`<b>${fmtCount(bad.length)} file${bad.length === 1 ? "" : "s"} or folder${bad.length === 1 ? "" : "s"} could not be read and ${bad.length === 1 ? "was" : "were"} skipped:</b> ${bad.slice(0, 6).map((x) => esc(x.path)).join(", ")}${bad.length > 6 ? `, and ${bad.length - 6} more` : ""}`);
  }
  if (state.emptyFiles && state.emptyFiles.length) {
    notes.push(`<b>${fmtCount(state.emptyFiles.length)} empty file${state.emptyFiles.length === 1 ? "" : "s"} (0 bytes) ${state.emptyFiles.length === 1 ? "was" : "were"} skipped by the scan.</b> Click <b>Empty files...</b> in the Duplicates tab to see them.`);
  }
  const onlineOnly = Number(state.summary && state.summary.onlineOnly) || 0;
  if (onlineOnly) {
    notes.push(`<b>${plural(onlineOnly, "online-only file", "online-only files")} ${onlineOnly === 1 ? "was" : "were"} skipped:</b> Windows has not downloaded them to this computer yet. Turn on <b>Always keep on this device</b> in OneDrive to scan them.`);
  }
  const cfBtn = $("#btnCompareFolders");
  const fbBtn = $("#btnFolderBreakdown");
  if (fbBtn) {
    fbBtn.disabled = !state.groups.length;
    fbBtn.title = state.groups.length ? "See the folders with the most extra copies" : "Run a scan first. Then see the folders with the most extra copies.";
  }
  if (cfBtn) {
    cfBtn.disabled = !state.files.length;
    cfBtn.title = state.files.length ? "Compare the scanned files of two folders, for example two backups" : "Run a scan first. Then compare two folders.";
  }
  $("#summary").innerHTML = `
    <div class="tile"><div class="v">${fmtCount(s.files)}</div><div class="l">Files scanned</div></div>
    <div class="tile ${s.groups ? "warn" : "good"}"><div class="v">${fmtCount(s.groups)}</div><div class="l">Duplicate groups</div></div>
    <div class="tile ${s.nearGroups ? "warn" : "good"}"><div class="v">${fmtCount(s.nearGroups)}</div><div class="l">Near-identical groups</div></div>
    <div class="tile ${s.corruptFiles ? "warn" : "good"}"><div class="v">${fmtCount(s.corruptFiles)}</div><div class="l">Corrupted files</div></div>
    <div class="tile ${s.extraCopies ? "warn" : "good"}"><div class="v">${fmtCount(s.extraCopies)}</div><div class="l">Extra copies you can remove</div></div>
    <div class="tile ${s.wastedBytes ? "warn" : "good"}"><div class="v">${fmtSize(s.wastedBytes)}</div><div class="l">Space you can free</div></div>
    ${notes.map((n) => `<div class="rep-notes summary-note">${n}</div>`).join("")}`;
}

function renderTabsCounts() {
  $("#tabGroupCount").textContent = fmtCount(state.groups.length);
  $("#tabNearCount").textContent = fmtCount(state.nearGroups.length);
  $("#tabFileCount").textContent = fmtCount(state.files.length);
  if ($("#tabCorruptCount")) $("#tabCorruptCount").textContent = fmtCount(state.corruptFiles.length);
  $("#btnExport").disabled = !state.files.length;
}

// Keyboard use in lists and tables.
// One row or item is in the Tab order. Up and Down arrows move the focus,
// Space ticks the row (or opens the group), and Tab moves to the next field.
function setRovingTabIndex(container, selector, isActive) {
  if (!container) return;
  const items = $$(selector, container);
  const active = items.find(isActive) || items[0];
  for (const el of items) el.tabIndex = el === active ? 0 : -1;
}

function initRowKeys(wrap) {
  if (!wrap) return;
  $$("tbody tr", wrap).forEach((r, i) => {
    r.tabIndex = i === 0 ? 0 : -1;
    for (const box of $$('input[type="checkbox"]', r)) box.tabIndex = -1;
  });
}

function setupRowKeys(wrapSel) {
  const wrap = $(wrapSel);
  if (!wrap) return;
  wrap.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    const row = e.target && e.target.closest ? e.target.closest("tbody tr") : null;
    if (!row || !wrap.contains(row)) return;
    const rows = $$("tbody tr", row.closest("table"));
    const i = rows.indexOf(row);
    if (e.key === " " || e.key === "Spacebar") {
      // Space on the row ticks or unticks its box. A focused box keeps its own Space key.
      if (e.target !== row) return;
      const box = $('input[type="checkbox"]', row);
      if (!box) return;
      e.preventDefault();
      const idKey = row.dataset.id || "";
      const boxVal = box.value || box.dataset.id || box.dataset.qp || box.dataset.rp || "";
      const cls = box.className;
      box.click();
      // Lists that are drawn again after a tick: put the focus back on the same row.
      if (!row.isConnected) {
        const again = $$("tbody tr", wrap).find((r) => {
          if (idKey && r.dataset.id === idKey) return true;
          const b = $('input[type="checkbox"]', r);
          return !!b && b.className === cls && (b.value || b.dataset.id || b.dataset.qp || b.dataset.rp || "") === boxVal;
        });
        if (again) {
          for (const r of $$("tbody tr", wrap)) r.tabIndex = -1;
          again.tabIndex = 0;
          again.focus();
        }
      }
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const nxt = rows[i + (e.key === "ArrowDown" ? 1 : -1)];
    if (!nxt) return;
    e.preventDefault();
    for (const r of rows) r.tabIndex = r === nxt ? 0 : -1;
    nxt.focus();
  });
  wrap.addEventListener("focusin", (e) => {
    const row = e.target && e.target.closest ? e.target.closest("tbody tr") : null;
    if (!row || !wrap.contains(row)) return;
    for (const r of $$("tbody tr", row.closest("table"))) r.tabIndex = r === row ? 0 : -1;
  });
}

function renderGroupList() {
  const list = $("#groupList");
  if (!state.groups.length) {
    list.innerHTML = `<div class="group-empty">\u2705 No duplicate files found.<br>Every scanned file has different content.</div>`;
    return;
  }
  const q = $("#groupSearch").value.trim().toLowerCase();
  const fq = ($("#groupFolderFilter") ? $("#groupFolderFilter").value : "").trim().toLowerCase();
  const groupSizeKey = $("#groupSizeFilter") ? $("#groupSizeFilter").value : "";
  const groupSizeOk = SIZE_FILTERS[groupSizeKey] || null;
  const crossOnly = $("#chkCrossFolder") ? $("#chkCrossFolder").checked : false;
  const groups = state.groups.filter((g) => {
    if (groupSizeOk && !groupSizeOk(Number(g.size) || 0)) return false;
    const files = g.paths.map((p) => state.fileMap.get(p)).filter(Boolean);
    if (q && !files.some((f) => (f.name || "").toLowerCase().includes(q))) return false;
    if (fq && !files.some((f) => (f.folder || f.path || "").toLowerCase().includes(fq))) return false;
    if (crossOnly) {
      const folders = new Set(files.map((f) => folderPathOf(f).toLowerCase()));
      if (folders.size < 2) return false;
    }
    return true;
  });
  if (!groups.length) {
    list.innerHTML = `<div class="group-empty">No duplicate group matches your search.</div>`;
    return;
  }
  const sorted = sortGroupArray(groups, state.listSort, mainGroupKeeper);
  const shown = sorted.length > GROUP_LIST_LIMIT ? sorted.slice(0, GROUP_LIST_LIMIT) : sorted;
  list.innerHTML = shown.map((g) => {
    const files = g.paths.map((p) => state.fileMap.get(p)).filter(Boolean);
    if (!files.length) return "";
    const keeper = state.fileMap.get(state.keepers.get(g.id)) || files[0];
    const extra = files.length - 1;
    const icon = CAT_ICON[g.category] || CAT_ICON.other;
    return `<div class="group-item ${g.id === state.selectedGroupId ? "active" : ""}" data-group="${esc(g.id)}" tabindex="0" role="button">
      <div class="group-icon">${icon}</div>
      <div style="min-width:0;flex:1">
        <div class="t" title="${esc(keeper.name)}">${esc(keeper.name)}</div>
        <div class="m">${files.length} copies \u00b7 ${esc(keeper.sizeText)} each</div>
        <div class="free">${esc(fmtSize(keeper.size * extra))} can be freed</div>
      </div>
    </div>`;
  }).join("") + (sorted.length > shown.length
    ? `<div class="hint" style="padding:8px 10px">Showing the first ${fmtCount(shown.length)} of ${fmtCount(sorted.length)} groups. Use the search box to find others.</div>`
    : "");
  setRovingTabIndex(list, "[data-group]", (el) => el.dataset.group === state.selectedGroupId);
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
  const ticked = sorted.filter((f) => state.checked.has(f.id));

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
      <table class="data"${tableWidthAttr("main", ["__keep", "__tick", ...cols.map((c) => c.key)])}>
        <thead>
          <tr>
            <th class="radio-cell" data-col-key="__keep"${thWidthAttr("main", "__keep")} title="Pick the copy to keep">Keep</th>
            <th class="tick-cell" data-col-key="__tick"${thWidthAttr("main", "__tick")} title="Tick copies to remove or delete. You can tick any copy, also the one marked KEEP."><input type="checkbox" id="chkAllGroup" title="Tick every copy in this group" aria-label="Tick every copy in this group"></th>
            ${cols.map((c) => sortHeaderCell(gsort, c.key, c.label, "main")).join("")}
          </tr>
        </thead>
        <tbody>
          ${sorted.map((f) => `
            <tr class="${f.id === keeperPath ? "kept" : ""} ${state.checked.has(f.id) ? "ticked" : ""}">
              <td class="radio-cell"><input type="radio" name="keepRadio" value="${esc(f.id)}" ${f.id === keeperPath ? "checked" : ""} title="Keep this copy"></td>
              <td class="tick-cell"><input type="checkbox" class="group-tick" value="${esc(f.id)}" ${state.checked.has(f.id) ? "checked" : ""} title="Tick this copy to remove or delete it" aria-label="Tick ${esc(f.name)}"></td>
              ${cols.map((c) => columnCell(c.key, f, f.id === keeperPath)).join("")}
            </tr>`).join("")}
        </tbody>
      </table>
    </div>
    <div class="gd-actions">
      <button class="btn danger" id="btnRemoveOthers" ${extra ? "" : "disabled"}>Remove ${extra} other cop${extra === 1 ? "y" : "ies"} (${esc(fmtSize(bytes))})</button>
      <button class="btn danger-outline" id="btnDeleteOthers" ${extra ? "" : "disabled"}>Delete ${extra} other cop${extra === 1 ? "y" : "ies"} permanently</button>
      <button class="btn danger-outline" id="btnRemoveTicked" ${ticked.length ? "" : "hidden"}>Remove ticked</button>
      <button class="btn danger" id="btnDeleteTicked" ${ticked.length ? "" : "hidden"}>Delete ticked permanently</button>
      <button class="btn outline" id="btnCompareGroup">Compare copies side by side</button>
      <button class="btn outline" id="btnGroupCols">Columns...</button>
    </div>
    <p class="hint">Click a radio button in the <b>Keep</b> column to choose the copy to keep. Click the boxes in the <b>Delete</b> column to tick any copy, also the one marked KEEP, or all copies in the group. Then click <b>Delete ticked permanently</b> or <b>Remove ticked</b> to move them to the quarantine folder, send them to the Recycle Bin (Windows) or delete them. You confirm before anything changes. Scroll sideways if the table is wider than the window.</p>`;

  el.dataset.keeper = keeperPath;
  el.dataset.group = g.id;
  initRowKeys(el);

  const tickBoxes = $$(".group-tick", el);
  const allBox = $("#chkAllGroup", el);
  const refreshTicked = () => {
    const chosen = tickBoxes.filter((cb) => cb.checked).map((cb) => cb.value);
    for (const cb of tickBoxes) {
      const row = cb.closest("tr");
      if (row) row.classList.toggle("ticked", cb.checked);
    }
    if (allBox) {
      allBox.checked = chosen.length > 0 && chosen.length === tickBoxes.length;
      allBox.indeterminate = chosen.length > 0 && chosen.length < tickBoxes.length;
    }
    const n = chosen.length;
    const chosenFiles = chosen.map((id) => state.fileMap.get(id)).filter(Boolean);
    const chosenBytes = chosenFiles.reduce((a, f) => a + f.size, 0);
    const bRemove = $("#btnRemoveTicked", el);
    const bDelete = $("#btnDeleteTicked", el);
    if (bRemove) {
      bRemove.hidden = !n;
      bRemove.textContent = n ? `Remove ticked (${n}, ${fmtSize(chosenBytes)})...` : "Remove ticked";
    }
    if (bDelete) {
      bDelete.hidden = !n;
      bDelete.textContent = n ? `Delete ticked permanently (${n}, ${fmtSize(chosenBytes)})` : "Delete ticked permanently";
    }
    updateFileButtons();
  };
  refreshTicked();

  for (const cb of tickBoxes) {
    cb.addEventListener("change", () => {
      if (cb.checked) state.checked.add(cb.value);
      else state.checked.delete(cb.value);
      refreshTicked();
    });
  }
  if (allBox) {
    allBox.addEventListener("change", () => {
      for (const cb of tickBoxes) {
        cb.checked = allBox.checked;
        if (cb.checked) state.checked.add(cb.value);
        else state.checked.delete(cb.value);
      }
      refreshTicked();
    });
  }

  $("#btnRemoveOthers", el).addEventListener("click", () => {
    removePaths(sorted.filter((f) => f.id !== keeperPath).map((f) => f.id), state.removeMode);
  });
  $("#btnDeleteOthers", el).addEventListener("click", () => {
    const ids = sorted.filter((f) => f.id !== keeperPath).map((f) => f.id);
    removePaths(ids, "delete", {
      title: `Delete ${extra} other cop${extra === 1 ? "y" : "ies"} permanently?`,
      note: `This deletes the extra copies of this group for good. The copy marked <b>KEEP</b> stays. Total: <b>${esc(fmtSize(bytes))}</b>. Nothing changes until you click <b>Delete permanently</b> and confirm one more time.`,
    });
  });
  $("#btnRemoveTicked", el).addEventListener("click", () => {
    const ids = tickBoxes.filter((cb) => cb.checked).map((cb) => cb.value);
    if (!ids.length) return;
    removePaths(ids, state.removeMode, {
      title: `Remove ${plural(ids.length, "ticked copy", "ticked copies")}?`,
      note: `This removes the copies you ticked in the Delete column. Check if the copy marked <b>KEEP</b> is one of them. Nothing changes until you confirm below.`,
    });
  });
  $("#btnDeleteTicked", el).addEventListener("click", () => {
    const ids = tickBoxes.filter((cb) => cb.checked).map((cb) => cb.value);
    if (!ids.length) return;
    const tickedFiles = ids.map((id) => state.fileMap.get(id)).filter(Boolean);
    const tot = tickedFiles.reduce((a, f) => a + f.size, 0);
    removePaths(ids, "delete", {
      title: `Delete ${plural(ids.length, "ticked copy", "ticked copies")} permanently?`,
      note: `This deletes the copies you ticked in the Delete column for good. It can include the copy marked <b>KEEP</b>, or every copy in the group. Total: <b>${esc(fmtSize(tot))}</b>. Nothing changes until you click <b>Delete permanently</b> and confirm one more time.`,
    });
  });
  $("#btnCompareGroup", el).addEventListener("click", () => openCompare(sorted));
  $("#btnGroupCols", el).addEventListener("click", openColumnsDialog);
  $$('input[name="keepRadio"]', el).forEach((r) => r.addEventListener("change", () => {
    if (!r.checked) return;
    state.keepers.set(g.id, r.value);
    state.manualKeepers[g.id] = r.value;
    savePrefs();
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
  list.innerHTML = sortGroupArray(groups, state.listSort, nearGroupKeeper).map((g) => {
    const files = g.paths.map((p) => state.fileMap.get(p)).filter(Boolean);
    if (!files.length) return "";
    const keeper = state.fileMap.get(state.nearKeepers.get(g.id)) || files[0];
    const icon = CAT_ICON[g.category] || CAT_ICON.other;
    const resList = [...new Set(files.map((f) => f.resolution).filter((r) => r && r !== "\u2014"))];
    const qualityText = resList.length > 1 ? resList.join(" / ") : `${files.length} versions`;
    return `<div class="group-item ${g.id === state.selectedNearId ? "active" : ""}" data-near="${esc(g.id)}" tabindex="0" role="button">
      <div class="group-icon">${icon}</div>
      <div style="min-width:0;flex:1">
        <div class="t" title="${esc(keeper.name)}">${esc(keeper.name)}</div>
        <div class="m">${g.kind === "image" ? `${files.length} similar images \u00b7 ${esc(g.duration || "")} pixels` : `${files.length} versions \u00b7 ${esc(g.duration)} long`}</div>
        <div class="free">${esc(qualityText)}</div>
      </div>
    </div>`;
  }).join("");
  setRovingTabIndex(list, "[data-near]", (el) => el.dataset.near === state.selectedNearId);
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
    state.manualNearKeepers[g.id] = r.value;
    savePrefs();
    renderNearList();
    renderNearDetail();
  }));
}

// ------------------------------------------------------------------ render: all files table

// Size choices for the All files tab. Each one is a simple limit on the file size.
const SIZE_FILTERS = {
  gt1g: (size) => size > 1024 * 1024 * 1024, // over 1 GB
  lt1g: (size) => size < 1024 * 1024 * 1024, // under 1 GB
  gt500m: (size) => size > 500 * 1024 * 1024, // over 500 MB
  lt500m: (size) => size < 500 * 1024 * 1024, // under 500 MB
  gt100m: (size) => size > 100 * 1024 * 1024, // over 100 MB
  lt100m: (size) => size < 100 * 1024 * 1024, // under 100 MB
  gt50m: (size) => size > 50 * 1024 * 1024, // over 50 MB
  lt50m: (size) => size < 50 * 1024 * 1024, // under 50 MB
  gt10m: (size) => size > 10 * 1024 * 1024, // over 10 MB
  lt10m: (size) => size < 10 * 1024 * 1024, // under 10 MB
  gt1m: (size) => size > 1024 * 1024, // over 1 MB
  lt1m: (size) => size < 1024 * 1024, // under 1 MB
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
  // Draw at most FILE_ROWS_LIMIT rows, so a scan with very many files stays quick.
  const shownRows = rows.length > FILE_ROWS_LIMIT ? rows.slice(0, FILE_ROWS_LIMIT) : rows;
  visibleFileIds = shownRows.map((f) => f.id);
  const moreRows = rows.length > shownRows.length ? ` Only the first ${fmtCount(shownRows.length)} are listed. Search, filter or sort to see others.` : "";
  $("#filesHint").textContent = `${fmtCount(shownRows.length)} of ${fmtCount(state.files.length)} files shown. Tick files to compare them, or to remove them.${moreRows}`;

  const cols = visibleColumns();
  wrap.innerHTML = `<table class="data"${tableWidthAttr("main", ["__check", ...cols.map((c) => c.key)])}>
    <thead>
      <tr>
        <th class="radio-cell" data-col-key="__check"${thWidthAttr("main", "__check")}><input type="checkbox" id="chkAllFiles" title="Select all shown files" aria-label="Select all shown files"></th>
        ${cols.map((c) => sortHeaderCell(fsort, c.key, c.label, "main")).join("")}
      </tr>
    </thead>
    <tbody>
      ${shownRows.map((f) => `
        <tr data-id="${esc(f.id)}" class="${state.checked.has(f.id) ? "kept" : ""}">
          <td class="radio-cell"><input type="checkbox" class="file-check" data-id="${esc(f.id)}" ${state.checked.has(f.id) ? "checked" : ""} aria-label="Tick ${esc(f.name)}"></td>
          ${cols.map((c) => columnCell(c.key, f, false)).join("")}
        </tr>`).join("")}
    </tbody>
  </table>`;

  initRowKeys(wrap);
  const all = $("#chkAllFiles", wrap);
  if (all) {
    const checkedVisible = shownRows.filter((f) => state.checked.has(f.id)).length;
    all.checked = shownRows.length > 0 && checkedVisible === shownRows.length;
    all.indeterminate = checkedVisible > 0 && checkedVisible < shownRows.length;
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

function corruptFileId(f) {
  return f.id || f.path;
}

function setCorruptFiles(files) {
  state.corruptFiles = (Array.isArray(files) ? files : [])
    .filter((f) => f && f.path)
    .map((f) => ({ ...f, id: f.id || f.path }));
  for (const f of state.corruptFiles) {
    if (!state.fileMap.has(f.id)) state.fileMap.set(f.id, f);
  }
  const ids = new Set(state.corruptFiles.map(corruptFileId));
  state.corruptChecked = new Set([...state.corruptChecked].filter((id) => ids.has(id)));
}

function updateCorruptButtons() {
  const n = state.corruptChecked.size;
  const q = $("#btnCorruptQuarantine"), r = $("#btnCorruptRecycle"), d = $("#btnCorruptDelete");
  if (q) { q.disabled = n === 0; q.textContent = n ? `Move to quarantine (${n})` : "Move selected to quarantine"; }
  if (r) {
    r.disabled = n === 0 || !state.recycleBin;
    r.textContent = n ? `Send to Recycle Bin (${n})` : "Send selected to Recycle Bin";
    r.title = state.recycleBin ? "" : "Send to the Recycle Bin works on Windows only.";
  }
  if (d) { d.disabled = n === 0; d.textContent = n ? `Delete permanently (${n})` : "Delete selected"; }
}

function renderCorruptList() {
  const wrap = $("#corruptWrap");
  if (!wrap) return;
  const list = state.corruptFiles || [];
  if (!list.length) {
    wrap.innerHTML = `<div class="group-empty">\u2705 No corrupted files found.<br>The checked files look valid.</div>`;
    updateCorruptButtons();
    return;
  }
  const shown = list.slice(0, CORRUPT_ROWS_LIMIT);
  const ids = shown.map(corruptFileId);
  const checked = ids.filter((id) => state.corruptChecked.has(id)).length;
  wrap.innerHTML = `<div class="table-scroll"><table class="data"><thead><tr>
    <th class="radio-cell"><input type="checkbox" id="chkAllCorrupt" title="Select all corrupted files" aria-label="Select all corrupted files"></th>
    <th>File</th><th>Size</th><th>Type</th><th>Problem</th>
  </tr></thead><tbody>${shown.map((f) => {
    const id = corruptFileId(f);
    const on = state.corruptChecked.has(id);
    return `<tr data-id="${esc(id)}" class="${on ? "kept" : ""}">
      <td class="radio-cell"><input type="checkbox" class="corrupt-check" data-id="${esc(id)}" ${on ? "checked" : ""} aria-label="Tick ${esc(f.name || f.path || id)}"></td>
      <td class="path" title="${esc(f.path || "")}">${esc(f.path || f.name)}</td>
      <td class="num">${esc(f.sizeText || fmtSize(f.size || 0))}</td>
      <td>${esc(f.type || "")}</td>
      <td>${esc(f.reason || "This file looks damaged.")}</td>
    </tr>`;
  }).join("")}</tbody></table></div>${list.length > shown.length ? `<p class="hint">Showing the first ${fmtCount(shown.length)} of ${fmtCount(list.length)} corrupted files.</p>` : ""}`;
  initRowKeys(wrap);
  const all = $("#chkAllCorrupt", wrap);
  if (all) {
    all.checked = checked > 0 && checked === ids.length;
    all.indeterminate = checked > 0 && checked < ids.length;
  }
  updateCorruptButtons();
}

function removeCorruptSelected(preferredMode) {
  const ids = [...state.corruptChecked];
  if (!ids.length) { showToast("Tick at least one corrupted file first.", "warn"); return; }
  const files = ids.map((id) => state.fileMap.get(id)).filter(Boolean);
  if (!files.length) { showToast("Nothing to remove.", "warn"); return; }
  removePaths(files.map((f) => f.id), preferredMode, {
    title: `Remove ${plural(files.length, "corrupted file", "corrupted files")}?`,
    note: "This removes the ticked corrupted files. Nothing changes until you confirm below.",
  });
}

function renderAll() {
  renderSummary();
  renderTabsCounts();
  renderGroupList();
  renderGroupDetail();
  renderNearList();
  renderNearDetail();
  renderFilesTable();
  renderCorruptList();
  renderMergeSources();
  renderSortPanel();
  renderKeepTarget();
  updateRemoveAllButton();
}

function switchTab(name) {
  $$(".tab").forEach((t) => {
    const on = t.dataset.tab === name;
    t.classList.toggle("active", on);
    t.setAttribute("aria-selected", on ? "true" : "false");
    t.tabIndex = on ? 0 : -1;
  });
  document.getElementById("panel-groups").hidden = name !== "groups";
  document.getElementById("panel-near").hidden = name !== "near";
  document.getElementById("panel-files").hidden = name !== "files";
  document.getElementById("panel-corrupt").hidden = name !== "corrupt";
  document.getElementById("panel-merge").hidden = name !== "merge";
  document.getElementById("panel-sort").hidden = name !== "sort";
  if (name === "merge") renderMergeSources();
  if (name === "sort") renderSortPanel();
  if (name === "near") { renderNearList(); renderNearDetail(); }
  if (name === "corrupt") renderCorruptList();
}

let corruptScanning = false;

/** Check the folders in step 1 for corrupted files, without a duplicate scan. */
async function runCorruptScan() {
  if (corruptScanning) return;
  if (!state.folders.length) { showToast("Add at least one folder first.", "warn"); return; }
  if (!Object.values(state.types).some(Boolean)) { showToast("Turn on at least one file type.", "warn"); return; }
  corruptScanning = true;
  const btns = $$(".btn-corrupt-scan");
  btns.forEach((b) => { b.disabled = true; });
  const t0 = Date.now();
  showToast("Checking files for damage...", "");
  try {
    const res = await fetch("/api/corrupt-scan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ folders: state.folders, includeSubfolders: state.includeSubfolders, sizeFilter: state.scanSize, extensions: state.scanExt, types: state.types, excludeDirs: state.excludeDirs, excludeFiles: state.excludeFiles }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || "The check failed.");
    const t = serverTimes(data, t0);
    setCorruptFiles(data.corrupt);
    state.corruptChecked = new Set();
    $("#results").hidden = false;
    renderAll();
    switchTab("corrupt");
    broadcastLiveState();
    const msg = `${plural(data.scanned, "file", "files")} checked, ${plural(state.corruptFiles.length, "corrupted file", "corrupted files")} found`;
    logActivity("Check for corrupted files", t.start, t.end, msg, true);
    showToast(msg + ".", state.corruptFiles.length ? "warn" : "ok");
  } catch (err) {
    logActivity("Check for corrupted files", t0, Date.now(), "Failed: " + errText(err), false);
    showToast(errText(err), "err");
  } finally {
    corruptScanning = false;
    btns.forEach((b) => { b.disabled = false; });
  }
}

// ------------------------------------------------------------------ compare

// ------------------------------------------------------------------ duplicate folders and empty files

// Folders holding files with the same names and the same content (identical bytes).
// Uses the last scan: every file of such a folder must be in a duplicate group.
function findDuplicateFolders() {
  const hashOf = new Map();
  for (const g of state.groups) for (const p of g.paths) hashOf.set(p, g.id);
  const byFolder = new Map();
  for (const f of state.files) {
    if (!f.folder) continue;
    if (!byFolder.has(f.folder)) byFolder.set(f.folder, []);
    byFolder.get(f.folder).push({ f, hash: hashOf.get(f.path) || null });
  }
  const byKey = new Map();
  for (const [folder, list] of byFolder) {
    // A folder with a file that has no copy anywhere cannot match another folder.
    if (!list.length || list.some((x) => !x.hash)) continue;
    const key = list.map((x) => x.f.name + "\u0000" + x.hash).sort().join("\n");
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push({ folder, list: list.map((x) => x.f) });
  }
  const out = [];
  for (const folders of byKey.values()) {
    if (folders.length < 2) continue;
    folders.sort((a, b) => a.folder.localeCompare(b.folder));
    const bytes = folders[0].list.reduce((a, f) => a + f.size, 0);
    out.push({ id: "df-" + out.length, files: folders[0].list.length, bytes, folders });
  }
  out.sort((a, b) => b.bytes - a.bytes || b.files - a.files);
  return out;
}

let dupFolderGroups = [];
const dupFolderKeep = new Map();

function renderDupFolders() {
  const body = $("#dupFoldersBody");
  if (!dupFolderGroups.length) {
    body.innerHTML = `<p class="hint" style="margin-top:0">No duplicate folders found. Two folders count as duplicates when they hold files with the same names and the same content (identical bytes).</p>`;
    return;
  }
  body.innerHTML = `<p class="hint" style="margin-top:0">These folders hold files with the same names and the same content (identical bytes). Pick the folder to keep in each group, then remove the other folders. Nothing is removed until you confirm.</p>`
    + dupFolderGroups.map((g) => {
      const keep = dupFolderKeep.get(g.id) || g.folders[0].folder;
      return `<div class="cf-group" data-dup-group="${esc(g.id)}">
        <div class="cf-group-head">Same ${plural(g.files, "file", "files")} \u00b7 ${esc(fmtSize(g.bytes))} in each folder</div>
        ${g.folders.map((x) => `<label class="cf-item" style="cursor:pointer"><span class="p" title="${esc(x.folder)}">${esc(x.folder)}</span><span class="s"><input type="radio" name="dupKeep_${esc(g.id)}" value="${esc(x.folder)}" ${x.folder === keep ? "checked" : ""} aria-label="Keep ${esc(x.folder)}"> Keep</span></label>`).join("")}
        <div class="row wrap" style="margin:8px 0 10px 11px"><button type="button" class="btn danger-outline small" data-remove-dup="${esc(g.id)}">Remove the other folders (${g.folders.length - 1})...</button></div>
      </div>`;
    }).join("");
}

function openDupFolders() {
  if (!state.files.length) { showToast("Scan your folders first. Duplicate folders are found from the last scan.", "warn"); return; }
  dupFolderGroups = findDuplicateFolders();
  dupFolderKeep.clear();
  if (!dupFolderGroups.length) { showToast("No duplicate folders found in the last scan.", "ok"); return; }
  renderDupFolders();
  $("#dupFoldersDlg").showModal();
}

function openEmptyFiles() {
  const list = state.emptyFiles || [];
  if (!list.length) { showToast("No empty files (0 bytes) found in the last scan.", "ok"); return; }
  // Make sure each empty file can be used by the remove windows (they read state.fileMap).
  for (const f of list) {
    if (!state.fileMap.has(f.path)) {
      state.fileMap.set(f.path, { id: f.path, path: f.path, name: f.name, folder: f.folder, size: 0, sizeText: "0 B", type: "File", category: "other", modified: f.modified || 0, created: 0 });
    }
  }
  $("#emptyFilesBody").innerHTML = `
    <p class="hint" style="margin-top:0">These files have 0 bytes. The scan skips them, so they are not in the duplicate groups. Tick the files to remove, then click <b>Remove ticked...</b>. Nothing is removed until you confirm.</p>
    <label class="check"><input type="checkbox" id="chkAllEmpty"> Select all</label>
    <div class="cf-list tall" style="max-height:320px">
      ${list.map((f) => `<label class="cf-item" style="cursor:pointer"><span class="p" title="${esc(f.path)}">${esc(f.path)}</span><span class="s"><input type="checkbox" class="empty-tick" value="${esc(f.path)}" aria-label="Tick ${esc(f.name)}"></span></label>`).join("")}
    </div>
    <div class="cf-total">${plural(list.length, "empty file", "empty files")}</div>`;
  $("#emptyFilesDlg").showModal();
}

// ------------------------------------------------------------------ compare two folders

// Path of a file inside a folder, with / between the parts. "" when the file
// is not inside the folder.
function relPathUnder(root, p) {
  const r = String(root || "").replace(/[\\/]+$/, "").replace(/\\/g, "/").toLowerCase();
  const f = String(p || "").replace(/\\/g, "/");
  const key = f.toLowerCase();
  if (!r) return "";
  if (key === r) return "";
  if (!key.startsWith(r + "/")) return "";
  return f.slice(r.length + 1);
}

// Compare the files of two folders by their path inside each folder.
// groupIdOf(path) returns the exact-duplicate group id, or "".
function compareFolderSets(filesA, filesB, groupIdOf, rootA = "", rootB = "") {
  const gid = typeof groupIdOf === "function" ? groupIdOf : () => "";
  const relOf = (f, root) => {
    if (f && typeof f.rel === "string") return f.rel.replace(/\\/g, "/").replace(/^\/+/, "");
    if (root) return relPathUnder(root, f && f.path);
    const base = String((f && f.folder) || "").replace(/[\\/]+$/, "");
    const p = String((f && f.path) || "");
    const k = p.toLowerCase();
    if (base && k.startsWith(base.toLowerCase() + "/")) return p.slice(base.length + 1).replace(/\\/g, "/");
    return String((f && f.name) || p).replace(/\\/g, "/");
  };
  const mapA = new Map(), mapB = new Map();
  for (const f of filesA || []) {
    const rel = relOf(f, rootA);
    if (rel) mapA.set(rel.toLowerCase(), { f, rel });
  }
  for (const f of filesB || []) {
    const rel = relOf(f, rootB);
    if (rel) mapB.set(rel.toLowerCase(), { f, rel });
  }
  const rows = [];
  const counts = { a: (filesA || []).length, b: (filesB || []).length, same: 0, different: 0, missingB: 0, onlyB: 0 };
  for (const [key, x] of mapA) {
    const y = mapB.get(key);
    if (!y) { rows.push({ rel: x.rel, status: "missing-b", a: x.f, b: null }); counts.missingB++; continue; }
    const ga = String(gid(x.f.path) || "");
    const gb = String(gid(y.f.path) || "");
    const same = !!ga && ga === gb;
    rows.push({ rel: x.rel, status: same ? "same" : "different", a: x.f, b: y.f });
    if (same) counts.same++; else counts.different++;
  }
  for (const [key, y] of mapB) {
    if (mapA.has(key)) continue;
    rows.push({ rel: y.rel, status: "only-b", a: null, b: y.f });
    counts.onlyB++;
  }
  const order = { "missing-b": 0, different: 1, "only-b": 2, same: 3 };
  rows.sort((a, b) => (order[a.status] - order[b.status]) || a.rel.localeCompare(b.rel));
  return { rows, counts };
}

let lastFolderCompare = null;

// ------------------------------------------------------------------ folder breakdown

// Folders with the most extra copies, from the last scan. In every duplicate
// group, all copies except the copy to keep count as extra copies.
// groups: duplicate groups, fileMap: path -> file, keepers: group id -> file id of the copy to keep.
// Returns rows sorted by the space you can free, largest first:
// [{ folder, groups, copies, bytes }] and the totals.
function folderBreakdown(groups, fileMap, keepers) {
  const byFolder = new Map();
  let groupCount = 0;
  for (const g of groups || []) {
    const files = (g.paths || []).map((p) => fileMap.get(p)).filter(Boolean);
    if (files.length < 2) continue;
    const keeperId = (keepers && keepers.get(g.id)) || files[0].id;
    let extras = 0;
    for (const f of files) {
      if (f.id === keeperId) continue;
      const folder = folderPathOf(f) || f.folder || "";
      const key = folder.toLowerCase();
      let row = byFolder.get(key);
      if (!row) { row = { folder, groups: 0, copies: 0, bytes: 0, _ids: new Set() }; byFolder.set(key, row); }
      row.copies++;
      row.bytes += Number(f.size) || 0;
      row._ids.add(g.id);
      extras++;
    }
    if (extras) groupCount++;
  }
  const rows = [...byFolder.values()].map((r) => ({ folder: r.folder, groups: r._ids.size, copies: r.copies, bytes: r.bytes }));
  rows.sort((a, b) => (b.bytes - a.bytes) || (b.copies - a.copies) || a.folder.localeCompare(b.folder));
  const totals = { folders: rows.length, groups: groupCount, copies: rows.reduce((n, r) => n + r.copies, 0), bytes: rows.reduce((n, r) => n + r.bytes, 0) };
  return { rows, totals };
}

function openFolderBreakdown() {
  if (!state.groups.length) { showToast("No duplicate groups found. Scan your folders first.", "warn"); return; }
  const { rows, totals } = folderBreakdown(state.groups, state.fileMap, state.keepers);
  const cap = 100;
  const shown = rows.slice(0, cap);
  let html = `<p class="hint" style="margin-top:0">Extra copies are all copies except the copy to keep, per your keep rules. The folders are sorted by the space you can free, largest first. This list comes from the last scan and changes nothing on disk.</p>`;
  if (!rows.length) {
    html += `<p class="hint">No extra copies to show.</p>`;
  } else {
    html += `<div class="rep-stats">
        <div class="rep-stat"><div class="v">${fmtCount(totals.folders)}</div><div class="l">Folders</div></div>
        <div class="rep-stat"><div class="v">${fmtCount(totals.groups)}</div><div class="l">Duplicate groups</div></div>
        <div class="rep-stat"><div class="v">${fmtCount(totals.copies)}</div><div class="l">Extra copies</div></div>
        <div class="rep-stat"><div class="v">${esc(fmtSize(totals.bytes))}</div><div class="l">Space you can free</div></div>
      </div>
      <div class="table-scroll" style="max-height:400px"><table class="data">
        <thead><tr><th>Folder</th><th>Duplicate groups</th><th>Extra copies</th><th>Space you can free</th></tr></thead>
        <tbody>${shown.map((r) => `<tr><td class="path" title="${esc(r.folder)}">${esc(r.folder)}</td><td class="num">${fmtCount(r.groups)}</td><td class="num">${fmtCount(r.copies)}</td><td class="num">${esc(fmtSize(r.bytes))}</td></tr>`).join("")}</tbody>
      </table></div>`;
    if (rows.length > cap) html += `<p class="hint">Showing the first ${fmtCount(cap)} of ${fmtCount(rows.length)} folders, sorted by space you can free.</p>`;
  }
  $("#folderBreakdownBody").innerHTML = html;
  $("#folderBreakdownDlg").showModal();
}

function folderPathOf(f) {
  const p = String((f && f.path) || "");
  const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return i > 0 ? p.slice(0, i) : ((f && f.folder) || "");
}

function scannedTopFolders() {
  const out = [];
  const seen = new Set();
  for (const folder of state.folders || []) {
    if (!(state.files || []).some((f) => relPathUnder(folder, f.path))) continue;
    const key = String(folder).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(folder);
  }
  return out;
}

function folderCompareMap() {
  const m = new Map();
  for (const g of state.groups || []) for (const p of g.paths || []) m.set(p, g.id);
  return m;
}

function renderCompareFolders() {
  const body = $("#cmpFoldersBody");
  if (!body) return;
  const a = $("#cmpFolderA") ? $("#cmpFolderA").value : "";
  const b = $("#cmpFolderB") ? $("#cmpFolderB").value : "";
  if (!a || !b) { body.innerHTML = `<p class="hint" style="margin-top:0">Pick a folder for A and a folder for B, then click <b>Compare</b>.</p>`; return; }
  if (a.toLowerCase() === b.toLowerCase()) { body.innerHTML = `<p class="hint" style="margin-top:0">Pick two different folders.</p>`; return; }
  const filesA = state.files.filter((f) => relPathUnder(a, f.path)).map((f) => ({ ...f, rel: relPathUnder(a, f.path) }));
  const filesB = state.files.filter((f) => relPathUnder(b, f.path)).map((f) => ({ ...f, rel: relPathUnder(b, f.path) }));
  const gmap = folderCompareMap();
  const res = compareFolderSets(filesA, filesB, (p) => gmap.get(p) || "", a, b);
  lastFolderCompare = { a, b, ...res, filesA, filesB };
  const c = res.counts;
  const showSame = $("#chkCmpShowSame") && $("#chkCmpShowSame").checked;
  const labels = { same: "Same", different: "Different content", "missing-b": "Missing in B", "only-b": "Only in B" };
  const shown = res.rows.filter((r) => showSame || r.status !== "same");
  const cap = 1000;
  const list = shown.slice(0, cap);
  let html = `<div class="rep-stats">
      <div class="rep-stat"><div class="v">${fmtCount(c.a)}</div><div class="l">Files in A</div></div>
      <div class="rep-stat"><div class="v">${fmtCount(c.b)}</div><div class="l">Files in B</div></div>
      <div class="rep-stat"><div class="v">${fmtCount(c.same)}</div><div class="l">Same in both</div></div>
      <div class="rep-stat"><div class="v">${fmtCount(c.different)}</div><div class="l">Different content</div></div>
      <div class="rep-stat"><div class="v">${fmtCount(c.missingB)}</div><div class="l">Missing in B</div></div>
      <div class="rep-stat"><div class="v">${fmtCount(c.onlyB)}</div><div class="l">Only in B</div></div>
    </div>
    <p class="hint" style="margin-top:0"><b>A:</b> ${esc(a)}<br><b>B:</b> ${esc(b)}<br>Files are matched by their path inside each folder. Copies in A that are not in B are listed as Missing in B. Nothing changes on disk.</p>`;
  if (!list.length) {
    html += `<p class="hint">${res.rows.length ? "Every file is the same in both folders. Tick <b>Show files that are the same</b> to list them." : "No scanned files in these folders."}</p>`;
  } else {
    html += `<div class="table-scroll" style="max-height:360px"><table class="data"><thead><tr><th>File (path inside folder)</th><th>Status</th><th>Size in A</th><th>Size in B</th></tr></thead><tbody>`
      + list.map((r) => `<tr><td class="path">${esc(r.rel)}</td><td>${esc(labels[r.status] || r.status)}</td><td class="num">${r.a ? esc(r.a.sizeText || fmtSize(r.a.size)) : "&mdash;"}</td><td class="num">${r.b ? esc(r.b.sizeText || fmtSize(r.b.size)) : "&mdash;"}</td></tr>`).join("")
      + `</tbody></table></div>`;
    if (shown.length > cap) html += `<p class="hint">Showing the first ${fmtCount(cap)} of ${fmtCount(shown.length)} files.</p>`;
  }
  body.innerHTML = html;
}

function openCompareFolders() {
  if (!state.files.length) { showToast("Run a scan first. Then compare two folders from the scan.", "warn"); return; }
  const folders = scannedTopFolders();
  if (folders.length < 2) { showToast("Add at least two folders in step 1 and scan them, then compare them here.", "warn"); return; }
  const selA = $("#cmpFolderA"), selB = $("#cmpFolderB");
  const prevA = selA.value, prevB = selB.value;
  const opts = folders.map((f) => `<option value="${esc(f)}">${esc(f)}</option>`).join("");
  selA.innerHTML = opts;
  selB.innerHTML = opts;
  selA.value = folders.includes(prevA) ? prevA : folders[0];
  selB.value = folders.includes(prevB) && prevB !== selA.value ? prevB : (folders.find((f) => f !== selA.value) || folders[1]);
  $("#chkCmpShowSame").checked = false;
  renderCompareFolders();
  $("#compareFoldersDlg").showModal();
}

// ------------------------------------------------------------------ similar photos

let similarChecked = new Set();
let similarRun = 0;

// The fingerprint compare and the grouping are done by the server
// (/api/similar-check, lib/similar.mjs), which also saves the fingerprints.
// The page makes a fingerprint in the browser for each new or changed image.

// 64-bit difference hash of an image, as 16 hex characters.
function photoHashFromImage(img) {
  const c = document.createElement("canvas");
  c.width = 9;
  c.height = 8;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, 9, 8);
  const d = ctx.getImageData(0, 0, 9, 8).data;
  let bits = "";
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const i = (y * 9 + x) * 4;
      const j = (y * 9 + x + 1) * 4;
      const g1 = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      const g2 = 0.299 * d[j] + 0.587 * d[j + 1] + 0.114 * d[j + 2];
      bits += g1 < g2 ? "1" : "0";
    }
  }
  let hex = "";
  for (let i = 0; i < 64; i += 4) hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
  return hex;
}

function loadPhotoHash(p) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    let done = false;
    const timer = setTimeout(() => { if (!done) { done = true; img.src = ""; reject(new Error("timeout")); } }, 15000);
    img.onload = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { resolve(photoHashFromImage(img)); } catch (err) { reject(err); }
    };
    img.onerror = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      reject(new Error("load failed"));
    };
    img.src = "/api/media?path=" + encodeURIComponent(p);
  });
}

function similarDistanceText(d) {
  if (d <= 4) return "very close";
  if (d <= 8) return "close";
  return "somewhat close";
}

function updateSimilarButtons() {
  const btn = $("#btnSimilarRemove");
  if (btn) btn.disabled = similarChecked.size === 0;
}

function renderSimilarPhotos(groups, extra) {
  const body = $("#similarPhotosBody");
  if (!body) return;
  const info = extra || {};
  if (!groups.length) {
    body.innerHTML = `<p class="hint" style="margin-top:0">No similar photos found.${info.skipped ? ` ${plural(info.skipped, "image", "images")} could not be read.` : ""}</p>`;
    return;
  }
  const capGroups = 50;
  const shown = groups.slice(0, capGroups);
  let html = `<p class="hint" style="margin-top:0">Suggestions only. Similar photos can be different pictures. Check them by eye before you remove anything. Thumbnails are shown below; the largest photo in each group is marked <b>Keep</b>.</p>`
    + (info.capped ? `<p class="hint">${esc(info.capped)}</p>` : "")
    + (info.skipped ? `<p class="hint">${plural(info.skipped, "image", "images")} could not be read and were skipped.</p>` : "");
  html += shown.map((g, gi) => {
    const files = g.paths.map((p) => state.fileMap.get(p)).filter(Boolean);
    if (files.length < 2) return "";
    const keeper = files.reduce((a, b) => ((b.size || 0) > (a.size || 0) ? b : a), files[0]);
    const rows = g.paths.map((p) => {
      const f = state.fileMap.get(p);
      if (!f) return "";
      const keep = p === keeper.path;
      const tick = keep ? `<span class="sim-keep">Keep</span>` : `<input type="checkbox" data-sim-check="${esc(p)}" ${similarChecked.has(p) ? "checked" : ""} aria-label="Tick ${esc(f.name)}">`;
      return `<label class="sim-row">
        <img src="/api/media?path=${encodeURIComponent(p)}" width="64" height="64" loading="lazy" alt="${esc(f.name)}">
        <span class="sim-meta"><span class="sim-name" title="${esc(p)}">${esc(f.name)}</span><span class="sim-sub">${esc(f.sizeText || fmtSize(f.size))} \u00b7 ${esc(f.folder || "")}</span></span>
        <span class="sim-tick">${tick}</span>
      </label>`;
    }).join("");
    return `<div class="sim-group" data-sim-group="${gi}">
      <div class="sim-group-head">${plural(files.length, "similar photo", "similar photos")} \u00b7 ${esc(similarDistanceText(g.minDistance))} (${g.minDistance} of 64 bits differ)</div>
      ${rows}
    </div>`;
  }).join("");
  if (groups.length > capGroups) html += `<p class="hint">Showing the first ${capGroups} of ${plural(groups.length, "group", "groups")}. Remove some photos and scan again to see the rest.</p>`;
  body.innerHTML = html;
  updateSimilarButtons();
}

const SIMILAR_CAP = 20000;

async function postSimilarCheck(payload) {
  const res = await fetch("/api/similar-check", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  if (!res.ok || !data || data.ok === false) throw new Error((data && data.error) || "The similar-photo check failed.");
  return data;
}

async function openSimilarPhotos() {
  if (!state.files.length) { showToast("Run a scan first. Similar photos are found from the scan.", "warn"); return; }
  const images = state.files.filter((f) => f.category === "image" && (Number(f.size) || 0) > 0);
  const info = $("#similarPhotosInfo");
  if (!images.length) { if (info) info.textContent = "No image files in the last scan."; showToast("No image files in the last scan.", "warn"); return; }
  const dlg = $("#similarPhotosDlg");
  if (dlg.open) dlg.close();
  const run = ++similarRun;
  similarChecked = new Set();
  updateSimilarButtons();
  const body = $("#similarPhotosBody");
  const capped = images.length > SIMILAR_CAP ? `Only the first ${fmtCount(SIMILAR_CAP)} of ${fmtCount(images.length)} images are checked.` : "";
  const list = images.slice(0, SIMILAR_CAP);
  const gmap = folderCompareMap();
  const files = list.map((f) => ({ path: f.path, groupId: gmap.get(f.path) || "" }));
  body.innerHTML = `<p class="hint" style="margin-top:0">Checking ${fmtCount(files.length)} images...</p>`;
  $("#similarPhotosDlg").showModal();
  let result;
  try {
    // The server uses saved fingerprints for photos that did not change, and
    // says which files need a new fingerprint.
    result = await postSimilarCheck({ files });
    if (run !== similarRun) return;
    const need = Array.isArray(result.need) ? result.need : [];
    if (need.length) {
      const setStatus = (n) => {
        const p = $("#similarPhotosBody");
        if (p && run === similarRun) p.innerHTML = `<p class="hint" style="margin-top:0">Checking image ${fmtCount(n)} of ${fmtCount(need.length)}...${result.cached ? ` (${fmtCount(result.cached)} used saved fingerprints)` : ""}</p>`;
      };
      setStatus(0);
      const hashes = {}, failed = [];
      let done = 0;
      const worker = async () => {
        while (run === similarRun) {
          const i = done++;
          if (i >= need.length) return;
          const p = need[i];
          try { hashes[p] = await loadPhotoHash(p); } catch { failed.push(p); }
          if (run !== similarRun) return;
          if (i % 4 === 0 || i === need.length - 1) setStatus(Math.min(done, need.length));
        }
      };
      await Promise.all(Array.from({ length: Math.min(4, need.length) }, worker));
      if (run !== similarRun) return;
      result = await postSimilarCheck({ files, hashes, failed });
      if (run !== similarRun) return;
    }
  } catch (err) {
    if (run !== similarRun) return;
    const b = $("#similarPhotosBody");
    if (b) b.innerHTML = `<p class="hint" style="margin-top:0">${esc((err && err.message) || "The similar-photo check failed.")}</p>`;
    if (info) info.textContent = "The similar-photo check failed.";
    return;
  }
  const groups = Array.isArray(result.groups) ? result.groups : [];
  const total = groups.reduce((s, g) => s + g.paths.length - 1, 0);
  const cachedN = Number(result.cached) || 0;
  const saved = cachedN ? ` Saved fingerprints used for ${fmtCount(cachedN)} images.` : "";
  if (info) info.textContent = groups.length
    ? `${plural(groups.length, "group", "groups")} of similar photos found (${plural(total, "extra photo", "extra photos")}).${saved}`
    : `Checked ${plural(list.length, "image", "images")}: no similar photos found.${saved}`;
  renderSimilarPhotos(groups, { skipped: Number(result.skipped) || 0, capped });
}

// ------------------------------------------------------------------ scan warning

function isWindowsPlatform() {
  try {
    if (typeof navigator === "undefined") return false;
    const s = String((navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || navigator.userAgent || "");
    return /win/i.test(s);
  } catch { return false; }
}

// Folders that are a whole drive, a network folder or a Windows system folder.
function riskyScanFolders(folders, isWin = isWindowsPlatform()) {
  const out = [];
  const seen = new Set();
  for (const raw of folders || []) {
    const f = String(raw || "").trim();
    if (!f) continue;
    const key = f.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    let reason = "";
    if (/^[A-Za-z]:[\\/]?$/.test(f)) reason = "whole drive";
    else if (/^(\\\\|\/\/)/.test(f)) reason = "network folder";
    else if (!isWin && /^\/+$/.test(f)) reason = "whole computer";
    else if (isWin) {
      const n = f.replace(/[\\/]+$/, "").replace(/\//g, "\\");
      if (/^[A-Za-z]:\\Windows(\\|$)/i.test(n)) reason = "Windows system folder";
      else if (/^[A-Za-z]:\\Program Files( \(x86\))?(\\|$)/i.test(n)) reason = "Windows system folder";
    }
    if (reason) out.push({ path: f, reason });
  }
  return out;
}

let pendingScanRisky = [];

function openScanWarn(risky) {
  pendingScanRisky = risky;
  const body = $("#scanWarnBody");
  if (body) {
    body.innerHTML = `<p style="margin-top:0">These folders can hold very many files, or files that Windows needs:</p>
      <ul class="cf-list" style="display:block;padding:8px 12px 8px 28px">${risky.map((r) => `<li><b>${esc(r.reason)}:</b> <span title="${esc(r.path)}">${esc(r.path)}</span></li>`).join("")}</ul>
      <p>A scan of these folders can take a long time and can touch many files. Scan anyway?</p>`;
  }
  $("#scanWarnDlg").showModal();
}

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
  const thumbHtml = (f, idx) => {
    const src = `/api/media?path=${encodeURIComponent(f.path)}&v=${encodeURIComponent(f.modified || 0)}`;
    if (f.category === "image") {
      return `<div class="cmp-thumb"><img src="${src}" alt="Preview of ${esc(f.name)}" loading="lazy" onerror="this.parentNode.classList.add('failed'); this.remove()"><span class="ph">No preview in this browser</span></div>`;
    }
    if (f.category === "video") {
      return `<div class="cmp-thumb"><video src="${src}#t=1" muted playsinline preload="auto" controls title="Frame at about 1 second"></video><span class="ph">No video preview in this browser (unsupported format)</span></div>`;
    }
    return `<div class="cmp-thumb placeholder" id="cmpThumb-${idx}"><span class="ph">${CAT_ICON[f.category] || CAT_ICON.other}<br>No preview</span><pre class="cmp-text" id="cmpText-${idx}"></pre></div>`;
  };
  const hasMedia = files.some((f) => f.category === "image" || f.category === "video");
  const previews = `<div class="cmp-previews">
      ${files.map((f, i) => `<div class="cmp-preview">
        ${thumbHtml(f, i)}
        <div class="cmp-preview-name" title="${esc(f.name)}">${esc(f.name)}</div>
        <div class="cmp-preview-sub">${esc(f.sizeText)}${f.resolution ? ` \u00b7 ${esc(f.resolution)}` : ""}</div>
      </div>`).join("")}
    </div>
    <p class="hint" style="margin-top:6px">Preview: images show their picture. Videos show a frame at about 1 second: use the play button or the time bar to check more. A browser can show only formats it can play (for example MP4 with H.264, or WebM). Other files show the first part of a text file, or a hex look (bytes on the left, text on the right) for other files.</p>`;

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
  // Text or hex preview for files that are not pictures or videos.
  files.forEach((f, i) => {
    if (f.category === "image" || f.category === "video") return;
    const thumb = $(`#cmpThumb-${i}`), pre = $(`#cmpText-${i}`);
    if (!thumb || !pre) return;
    fetch("/api/action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "preview-text", path: f.path }),
    }).then((r) => r.json()).then((data) => {
      if (!data || !data.ok) return;
      pre.textContent = data.text + (data.truncated ? "\n..." : "");
      thumb.classList.add("has-text");
    }).catch(() => { /* keep the placeholder */ });
  });
}

// ------------------------------------------------------------------ remove (quarantine / delete)

// Duplicate groups where every copy is in the given list of paths.
function groupsLosingAllCopies(paths) {
  const ids = new Set(paths);
  return state.groups.filter((g) => g.paths.length && g.paths.every((p) => ids.has(p)));
}

let pendingLastCopy = null;
function openLastCopyWarning(files, groups, preferredMode, opts) {
  pendingLastCopy = { paths: files.map((f) => f.id), preferredMode, opts };
  $("#lastCopyBody").innerHTML = `
    <p style="margin-top:0">This would remove <b>every copy</b> of ${plural(groups.length, "this duplicate group", "these duplicate groups")}:</p>
    <div class="cf-list">${groups.slice(0, 30).map((g) => {
      const k = mainGroupKeeper(g);
      return `<div class="cf-item"><span class="p" title="${esc((k && k.name) || g.id)}">${esc((k && k.name) || g.id)}</span><span class="s">${esc((k && k.sizeText) || "")}</span></div>`;
    }).join("")}${groups.length > 30 ? `<div class="cf-item"><span class="p">and ${groups.length - 30} more</span></div>` : ""}</div>
    <p class="hint">You turned on <b>Always keep at least one copy in each group</b> in step 1. To remove every copy on purpose, turn that box off or click <b>Remove all copies anyway</b>.</p>`;
  $("#lastCopyDlg").showModal();
}

let pendingChanged = null;
function openChangedDialog(changed, mode, quarantineDir, moveDir) {
  pendingChanged = { mode, quarantineDir, moveDir };
  $("#changedBody").innerHTML = `
    <p style="margin-top:0">These files changed after the scan. Their size or date modified is different now.</p>
    <div class="cf-list">${changed.slice(0, 50).map((p) => `<div class="cf-item"><span class="p" title="${esc(p)}">${esc(p)}</span></div>`).join("")}${changed.length > 50 ? `<div class="cf-item"><span class="p">and ${changed.length - 50} more</span></div>` : ""}</div>
    <p class="hint"><b>Scan again</b> shows the new state of these files. <b>Remove anyway</b> removes them as they are now. Nothing has changed yet.</p>`;
  $("#changedDlg").showModal();
}

function removePaths(paths, preferredMode, opts = {}) {
  const files = paths.map((p) => state.fileMap.get(p)).filter(Boolean);
  if (!files.length) { showToast("Nothing to remove.", "warn"); return; }
  // Safety: do not remove every copy of a duplicate group by mistake.
  if (state.keepOneCopy && !opts.allowLastCopy) {
    const wiped = groupsLosingAllCopies(files.map((f) => f.id));
    if (wiped.length) { openLastCopyWarning(files, wiped, preferredMode, opts); return; }
  }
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
    <div class="cf-opt ${mode === "move" ? "selected" : ""}" id="optMove">
      <label class="check"><input type="radio" name="removeMode" value="move" ${mode === "move" ? "checked" : ""}> Move to another folder (you can move them back by hand)</label>
      <div class="q-dir-row" id="moveDirRow" ${mode === "move" ? "" : "hidden"}>
        <input id="moveDirInput" class="input" type="text" value="${esc(state.moveDir || "")}" placeholder="Folder to move the files into" spellcheck="false">
        <button type="button" class="btn outline small" id="moveDirBrowse">Browse...</button>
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
  const optMove = $("#optMove");
  if (optMove) optMove.classList.toggle("selected", mode === "move");
  $("#optDelete").classList.toggle("selected", mode === "delete");
  $("#qDirRow").hidden = mode !== "quarantine";
  const moveRow = $("#moveDirRow");
  if (moveRow) moveRow.hidden = mode !== "move";
  const go = $("#confirmGo");
  go.textContent = mode === "delete" ? "Delete permanently" : mode === "recycle" ? "Send to Recycle Bin" : mode === "move" ? "Move files" : "Move to quarantine";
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
  let moveDir = "";
  if (mode === "move") {
    moveDir = ($("#moveDirInput") ? $("#moveDirInput").value : "").trim();
    if (!moveDir) { showToast("Choose a folder to move the files to.", "warn"); return; }
    state.moveDir = moveDir;
    savePrefs();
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
  await performRemove(mode, quarantineDir, moveDir);
}

// Expected size and modified time of the files, from the scan. The server uses
// this to stop when a file changed after the scan, unless allowChanged is true.
function expectedFiles(paths) {
  return paths.map((id) => state.fileMap.get(id)).filter(Boolean).map((f) => ({ path: f.path, size: f.size, modified: f.modified || 0 }));
}

async function performRemove(mode, quarantineDir, moveDir = "", allowChanged = false) {
  if (!pendingRemove) return;
  const paths = pendingRemove.paths;
  state.removeMode = mode === "move" ? state.removeMode : mode;
  savePrefs();
  if (mode === "quarantine") {
    state.quarantineDir = quarantineDir;
    savePrefs();
  }

  const btn = $("#confirmGo");
  const oldText = btn.textContent;
  const t0 = Date.now();
  const actName = mode === "delete" ? "Permanent delete" : mode === "recycle" ? "Send to Recycle Bin" : mode === "move" ? "Move to folder" : "Move to quarantine";
  const action = mode === "delete" ? "delete" : mode === "recycle" ? "recycle" : mode === "move" ? "move-to-folder" : "quarantine";
  btn.disabled = true;
  btn.textContent = "Working...";
  try {
    const res = await fetch("/api/action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, paths, quarantineDir: mode === "quarantine" ? quarantineDir : "", targetDir: mode === "move" ? moveDir : "", expected: expectedFiles(paths), allowChanged: allowChanged === true }),
    });
    const data = await res.json();
    if (res.status === 409 && Array.isArray(data.changed) && data.changed.length) {
      // A file changed after the scan: nothing was removed. Ask what to do.
      openChangedDialog(data.changed, mode, quarantineDir, moveDir);
      return;
    }
    if (!res.ok) throw new Error(data.error || "Action failed");
    const okPaths = new Set((data.results || []).filter((r) => r.ok).map((r) => r.path));
    const failed = (data.results || []).filter((r) => !r.ok);
    const t = serverTimes(data, t0);
    pendingRemove = null;
    $("#confirmDlg").close();
    applyRemoved(okPaths);
    pruneSummaryCorrupt(okPaths);
    if (mode === "delete") {
      logActivity(actName, t.start, t.end, `${plural(data.deleted, "file", "files")} deleted (${fmtSize(data.bytes)})${failed.length ? ", " + failed.length + " failed" : ""}`, failed.length === 0);
      showToast(`Deleted ${fmtCount(data.deleted)} file${data.deleted === 1 ? "" : "s"} (${fmtSize(data.bytes)}).`, "ok");
    } else if (mode === "recycle") {
      logActivity(actName, t.start, t.end, `${plural(data.recycled, "file", "files")} sent to the Recycle Bin (${fmtSize(data.bytes)})${failed.length ? ", " + failed.length + " failed" : ""}`, failed.length === 0);
      showToast(`Sent ${fmtCount(data.recycled)} file${data.recycled === 1 ? "" : "s"} (${fmtSize(data.bytes)}) to the Recycle Bin. You can restore them from the Recycle Bin in Windows.`, "ok");
    } else if (mode === "move") {
      logActivity(actName, t.start, t.end, `${plural(data.moved, "file", "files")} moved to ${data.targetDir} (${fmtSize(data.bytes)})${failed.length ? ", " + failed.length + " failed" : ""}`, failed.length === 0);
      showToast(`Moved ${fmtCount(data.moved)} file${data.moved === 1 ? "" : "s"} (${fmtSize(data.bytes)}) to ${data.targetDir}`, "ok");
    } else {
      logActivity(actName, t.start, t.end, `${plural(data.moved, "file", "files")} moved to ${data.quarantineDir} (${fmtSize(data.bytes)})${failed.length ? ", " + failed.length + " failed" : ""}`, failed.length === 0);
      showToast(`Moved ${fmtCount(data.moved)} file${data.moved === 1 ? "" : "s"} (${fmtSize(data.bytes)}) to ${data.quarantineDir}`, "ok");
      await runQuarantineClean(false, data.quarantineDir);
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
  state.corruptFiles = state.corruptFiles.filter((f) => !pathsSet.has(corruptFileId(f)));
  for (const p of pathsSet) {
    state.fileMap.delete(p);
    state.checked.delete(p);
    state.corruptChecked.delete(p);
    state.removedIds.add(p);
  }
  state.groups = state.groups
    .map((g) => ({ ...g, paths: g.paths.filter((p) => !pathsSet.has(p)) }))
    .filter((g) => g.paths.length > 1);
  state.groupById = new Map(state.groups.map((g) => [g.id, g]));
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
  broadcastLiveState();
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
  const sortLabel = SORT_BY_LABEL[params.sortBy] || SORT_BY_LABEL.type;
  const planName = (isSort ? `Sort (${sortLabel})` : "Merge folders") + " dry run";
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
  $("#planTitle").textContent = report.byType ? `Confirm sort (${SORT_BY_LABEL[report.sortBy] || SORT_BY_LABEL.type})` : "Confirm merge";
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
    ? { btn: "#btnSort", stop: "#btnSortStop", wrap: "#sortProgressWrap", steps: "#sortProgressSteps", bar: "#sortProgressBar", pct: "#sortProgressPct", text: "#sortProgressText", status: "#sortStatus", dry: "#sortDryRun" }
    : { btn: "#btnMerge", stop: "#btnMergeStop", wrap: "#mergeProgressWrap", steps: "#mergeProgressSteps", bar: "#mergeProgressBar", pct: "#mergeProgressPct", text: "#mergeProgressText", status: "#mergeStatus", dry: "#mergeDryRun" };
  const steps = ["Prepare", params.mode === "copy" ? "Copy files" : "Move files"];
  const stepsEl = $(el.steps);
  const verb = params.mode === "copy" ? "Copying" : "Moving";
  const verbDone = params.mode === "copy" ? "copied" : "moved";
  const t0 = Date.now();
  const actName = `${isSort ? `Sort (${SORT_BY_LABEL[params.sortBy] || SORT_BY_LABEL.type})` : "Merge folders"} (${params.mode === "copy" ? "copy" : "move"})`;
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
  renderProgressSteps(stepsEl, steps, 0, false);
  bar.style.width = "0%";
  $(el.pct).textContent = "0%";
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
          $(el.pct).textContent = pct + "%";
          renderProgressSteps(stepsEl, steps, 1, pct >= 100);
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
    $(el.pct).textContent = "100%";
    renderProgressSteps(stepsEl, steps, steps.length, true);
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

// ------------------------------------------------------------------ sort files into folders

const SORT_FOLDERS = [
  { cat: "video", label: "Video" },
  { cat: "audio", label: "Music" },
  { cat: "document", label: "Documents" },
  { cat: "image", label: "Images" },
  { cat: "archive", label: "Archives" },
  { cat: "other", label: "Other" },
];

// Sort methods of the Sort files tool (the value is sent to the server).
const SORT_BY_LABEL = { type: "file type", ext: "file extension", date: "date modified", size: "size" };

function currentSortBy() {
  return ["type", "ext", "date", "size"].includes(state.sortBy) ? state.sortBy : "type";
}

function renderSortPanel() {
  const el = $("#sortSources");
  if (!el) return;
  el.innerHTML = state.folders.length
    ? state.folders.map((f) => `<span class="src-chip">${esc(f)}</span>`).join("")
    : `<span class="muted">No folders yet. Add folders in step 1.</span>`;
  const method = currentSortBy();
  const bySel = $("#sortBy");
  if (bySel) bySel.value = method;
  const typesField = $("#sortTypesField");
  if (typesField) typesField.hidden = method !== "type";
  // Counts come from the last scan, so the user can see what was found.
  const counts = {};
  for (const f of state.files) counts[f.category] = (counts[f.category] || 0) + 1;
  $("#sortCounts").textContent = state.files.length
    ? (method === "type"
      ? "Scanned: " + SORT_FOLDERS.map((s) => `${s.label} ${fmtCount(counts[s.cat] || 0)}`).join(", ")
      : `Scanned: ${fmtCount(state.files.length)} files`)
    : "";
  $("#btnSort").disabled = !state.folders.length;
}

async function runSort() {
  const target = $("#sortTarget").value.trim();
  if (!state.folders.length) { showToast("Add source folders in step 1 first.", "warn"); return; }
  if (!target) { showToast("Choose a target folder.", "warn"); return; }
  const method = currentSortBy();
  let types = null;
  if (method === "type") {
    types = {};
    for (const s of SORT_FOLDERS) types[s.cat] = !!state.sortTypes[s.cat];
    if (!Object.values(types).some(Boolean)) { showToast("Tick at least one file type.", "warn"); return; }
  }
  const modeInput = document.querySelector('input[name="sortMode"]:checked');
  const mode = modeInput ? modeInput.value : "move";
  state.sortTarget = target;
  savePrefs();
  const params = { byType: true, sortBy: method, sources: state.folders, target, mode, includeSubfolders: state.includeSubfolders, types, excludeDirs: state.excludeDirs, excludeFiles: state.excludeFiles };
  await planOrRun(params, $("#sortDryRun").checked);
}

let lastReportSkipped = [];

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
  const sortMethod = report.sortBy || "type";
  const catCounts = report.byType && report.byCategory && sortMethod === "type"
    ? `<div class="rep-notes">Sort by file type &middot; ${SORT_FOLDERS.map((s) => { const n = report.byCategory[s.cat] || 0; return `${esc(s.label)}: ${fmtCount(n)} ${n === 1 ? "file" : "files"}`; }).join(" &middot; ")}</div>`
    : report.byType
      ? `<div class="rep-notes">Sort by ${esc(SORT_BY_LABEL[sortMethod] || sortMethod)} &middot; ${plural((report.folders || []).length, "folder", "folders")}</div>`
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
  const skippedList = Array.isArray(report.skippedFiles) ? report.skippedFiles : [];
  lastReportSkipped = skippedList;
  if (skippedList.length) {
    const skippedHtml = `<h3 class="sum-h">Skipped duplicates</h3><p class="hint" style="margin-top:0">These files have the same content as a file that was already there. They stayed where they were.</p><div class="table-scroll" style="max-height:220px"><table class="data"><thead><tr><th>File skipped</th><th>Same content as</th><th>Size</th></tr></thead><tbody>${skippedList.map((x) => `<tr><td class="path">${esc(x.from)}</td><td class="path">${esc(x.dupOf || "")}</td><td class="num">${esc(x.sizeText || fmtSize(x.size || 0))}</td></tr>`).join("")}</tbody></table></div>`;
    $("#reportBody").insertAdjacentHTML("beforeend", skippedHtml);
  }
  $("#reportShowSkipped").hidden = !skippedList.length || !!report.dryRun;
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
  if ($("#quarantineOlderDays")) $("#quarantineOlderDays").value = state.quarantineOlderDays || "";
  if ($("#quarantineMaxMb")) $("#quarantineMaxMb").value = state.quarantineMaxMb || "";
  renderQuarantineSuggest();
  $("#quarantineDlg").showModal();
  loadQuarantineList();
}

// Suggested quarantine folders: every folder in step 1, in saved profiles and in
// recent scans, plus _quarantine. Up to 5, shown as small buttons.
function quarantineSuggestions() {
  const out = [];
  const seen = new Set();
  const add = (folder) => {
    const f = String(folder || "").trim();
    if (!f) return;
    const q = f.replace(/[\\/]+$/, "") + sepOf(f) + "_quarantine";
    const key = q.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(q);
  };
  for (const f of state.folders || []) add(f);
  for (const p of state.profiles || []) for (const f of p.folders || []) add(f);
  for (const r of state.recentScans || []) for (const f of r.folders || []) add(f);
  return out.slice(0, 5);
}

function renderQuarantineSuggest() {
  const box = $("#quarantineSuggest");
  if (!box) return;
  const cur = ($("#quarantinePath").value || "").trim().toLowerCase();
  const list = quarantineSuggestions().filter((p) => p.toLowerCase() !== cur);
  if (!list.length) { box.innerHTML = ""; box.hidden = true; return; }
  box.hidden = false;
  box.innerHTML = `<span class="muted">Suggested:</span>` + list.map((p) => {
    const parent = folderBaseName(p.slice(0, p.length - "_quarantine".length).replace(/[\\/]+$/, ""));
    return `<button type="button" class="btn outline small" data-qfolder="${esc(p)}" title="${esc(p)}" aria-label="Use quarantine folder ${esc(p)}">_quarantine <span class="muted">in ${esc(parent)}</span></button>`;
  }).join("");
}

/** Delete old or extra quarantined files, as set in the auto-clean rule. Asks first. */
async function runQuarantineClean(manual, folderArg) {
  const folder = String(folderArg || ($("#quarantinePath") ? $("#quarantinePath").value.trim() : "") || state.quarantineDir || defaultQuarantineDir() || "").trim();
  const olderDays = Math.max(0, Math.round(Number($("#quarantineOlderDays") ? $("#quarantineOlderDays").value : state.quarantineOlderDays) || 0));
  const maxMb = Math.max(0, Math.round(Number($("#quarantineMaxMb") ? $("#quarantineMaxMb").value : state.quarantineMaxMb) || 0));
  state.quarantineOlderDays = olderDays;
  state.quarantineMaxMb = maxMb;
  savePrefs();
  if (!olderDays && !maxMb) {
    if (manual) showToast("Set a number of days, a size limit in MB, or both. 0 means off.", "warn");
    return { ok: true, deleted: 0 };
  }
  if (!folder) { if (manual) showToast("Choose a quarantine folder first.", "warn"); return { ok: false }; }
  const parts = [];
  if (olderDays) parts.push(`older than ${olderDays} day${olderDays === 1 ? "" : "s"}`);
  if (maxMb) parts.push(`the oldest files over the ${maxMb} MB limit`);
  if (!window.confirm(`Delete quarantined files in ${folder} that are ${parts.join(", or ")}? This deletes them for good.`)) return { ok: false, cancelled: true };
  try {
    const res = await fetch("/api/action", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "quarantine-clean", folder, maxMb, olderDays }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || "Clean failed");
    if (data.deleted) showToast(`Cleaned ${plural(data.deleted, "quarantined file", "quarantined files")} (${fmtSize(data.bytes)}).`, "ok");
    else if (manual) showToast("Nothing to clean. The quarantine folder is inside the rule.", "ok");
    if ($("#quarantineDlg") && $("#quarantineDlg").open) await loadQuarantineList();
    return data;
  } catch (err) {
    if (manual) showToast(errText(err), "err");
    return { ok: false, error: errText(err) };
  }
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
    <thead><tr><th class="radio-cell"><input type="checkbox" id="chkAllQuarantine" title="Select all files" aria-label="Select all files in the quarantine folder"></th><th>File name</th><th>Size</th><th>In quarantine since</th><th>Old path (restore to)</th></tr></thead>
    <tbody>${files.map((f) => {
      let oldPath;
      if (!f.orig) oldPath = `<span class="muted">No old path in the app log (cannot restore)</span>`;
      else if (f.origExists) oldPath = `${esc(f.orig)} <span class="muted">(a file is there now: cannot restore)</span>`;
      else oldPath = esc(f.orig);
      return `<tr>
        <td class="radio-cell"><input type="checkbox" class="q-check" data-qp="${esc(f.path)}" aria-label="Tick ${esc(f.name)}"></td>
        <td>${esc(f.name)}</td>
        <td class="num">${esc(fmtSize(f.size))}</td>
        <td>${esc(fmtTime(f.modified))}</td>
        <td class="path">${oldPath}</td>
      </tr>`;
    }).join("")}</tbody></table>`;
  initRowKeys(wrap);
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

// ------------------------------------------------------------------ Recycle Bin list (Windows)

let recycleItems = [];
let recycleChecked = new Set();
let recycleAvailable = true;

function openRecycleBin() {
  $("#recycleDlg").showModal();
  loadRecycleList();
}

async function loadRecycleList() {
  const info = $("#recycleInfo");
  const wrap = $("#recycleTableWrap");
  recycleItems = [];
  recycleChecked = new Set();
  updateRecycleButtons();
  info.textContent = "Reading list...";
  wrap.innerHTML = "";
  try {
    const res = await fetch("/api/action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "recycle-list" }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || "Could not read the Recycle Bin list");
    recycleAvailable = data.available !== false;
    recycleItems = Array.isArray(data.items) ? data.items : [];
    renderRecycleList();
  } catch (err) {
    info.textContent = "";
    wrap.innerHTML = `<div class="dir-empty">${esc(errText(err))}</div>`;
  }
}

function renderRecycleList() {
  const info = $("#recycleInfo");
  const wrap = $("#recycleTableWrap");
  const items = recycleItems;
  updateRecycleButtons();
  if (!recycleAvailable) {
    info.textContent = "The Recycle Bin works on Windows only. This computer is not Windows.";
    wrap.innerHTML = `<div class="dir-empty">The Recycle Bin works on Windows only. This computer is not Windows.</div>`;
    return;
  }
  if (!items.length) {
    info.textContent = "No files sent to the Recycle Bin yet.";
    wrap.innerHTML = `<div class="dir-empty">No files sent to the Recycle Bin yet.</div>`;
    return;
  }
  const total = items.reduce((a, f) => a + (Number(f.size) || 0), 0);
  info.textContent = `${plural(items.length, "file", "files")} sent to the Recycle Bin (${fmtSize(total)}), newest first.`;
  wrap.innerHTML = `<table class="data">
    <thead><tr><th class="radio-cell"><input type="checkbox" id="chkAllRecycle" title="Select all files" aria-label="Select all files in the Recycle Bin list"></th><th>File name</th><th>Size</th><th>Sent to Recycle Bin</th><th>Old path (restore to)</th></tr></thead>
    <tbody>${items.map((f) => `<tr>
      <td class="radio-cell"><input type="checkbox" class="r-check" data-rp="${esc(f.path)}" aria-label="Select ${esc(f.name)}"></td>
      <td>${esc(f.name || folderBaseName(f.path))}</td>
      <td class="num">${esc(fmtSize(f.size))}</td>
      <td class="num">${esc(fmtTime(f.at))}</td>
      <td class="path">${esc(f.path)}</td>
    </tr>`).join("")}</tbody></table>`;
  initRowKeys(wrap);
  updateRecycleButtons();
}

function updateRecycleButtons() {
  const n = recycleChecked.size;
  const restore = $("#btnRecycleRestore");
  const forget = $("#btnRecycleForget");
  if (!restore || !forget) return;
  restore.disabled = n === 0 || !recycleAvailable;
  forget.disabled = n === 0;
  restore.textContent = n ? `Restore selected (${n})` : "Restore selected";
  forget.textContent = n ? `Remove from list (${n})` : "Remove from list";
}

async function runRecycleAction(kind) {
  const items = recycleItems.filter((f) => recycleChecked.has(f.path));
  if (!items.length) { showToast("Tick at least one file first.", "warn"); return; }
  const total = items.reduce((a, f) => a + (Number(f.size) || 0), 0);
  const paths = items.map((f) => f.path);
  if (kind === "restore") {
    if (!window.confirm(`Restore ${plural(items.length, "file", "files")} (${fmtSize(total)}) from the Windows Recycle Bin to their old folders? Nothing changes until you click OK.`)) return;
  } else {
    if (!window.confirm(`Remove ${plural(items.length, "file", "files")} from this list? The files stay in the Windows Recycle Bin. Nothing is deleted.`)) return;
  }
  const t0 = Date.now();
  try {
    const res = await fetch("/api/action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: kind === "restore" ? "recycle-restore" : "recycle-forget", paths }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Action failed");
    const t = serverTimes(data, t0);
    if (kind === "restore") {
      logActivity("Restore from Recycle Bin", t.start, t.end, `${plural(data.restored, "file", "files")} restored, ${fmtCount(data.failed)} failed`, data.failed === 0);
      const firstErr = (data.results || []).find((r) => !r.ok);
      if (data.restored && !data.failed) showToast(`Restored ${fmtCount(data.restored)} file${data.restored === 1 ? "" : "s"} from the Recycle Bin.`, "ok");
      else if (data.restored) showToast(`Restored ${fmtCount(data.restored)} file${data.restored === 1 ? "" : "s"}. ${fmtCount(data.failed)} could not be restored: ${(firstErr && firstErr.error) || ""}`, "warn");
      else showToast(`No file was restored: ${(firstErr && firstErr.error) || "Windows gave no answer."}`, "err");
      if (data.restored) await reloadScanFromServer();
    } else {
      logActivity("Remove from Recycle Bin list", t.start, t.end, `${plural(data.forgotten, "entry", "entries")} removed from the app list`, true);
      showToast(`Removed ${plural(data.forgotten, "entry", "entries")} from the list. The files stay in the Windows Recycle Bin.`, "ok");
    }
    await loadRecycleList();
  } catch (err) {
    logActivity(kind === "restore" ? "Restore from Recycle Bin" : "Remove from Recycle Bin list", t0, Date.now(), "Failed: " + err.message, false);
    showToast(errText(err), "err");
  }
}

// Load the saved last scan again and redraw it. Used after files come back
// (restore from the Recycle Bin or undo from the history list).
async function reloadScanFromServer() {
  if (state.scanning) return;
  if (!$("#results") || $("#results").hidden) return;
  state.files = [];
  state.fileMap = new Map();
  state.groups = [];
  state.groupById = new Map();
  state.nearGroups = [];
  state.corruptFiles = [];
  state.checked = new Set();
  state.corruptChecked = new Set();
  state.keepers = new Map();
  state.nearKeepers = new Map();
  state.selectedGroupId = null;
  state.selectedNearId = null;
  await loadSavedScan();
  broadcastLiveState();
}

// ------------------------------------------------------------------ action history

let historyItems = [];

function openHistory() {
  $("#historyDlg").showModal();
  loadHistory();
}

async function loadHistory() {
  const info = $("#historyInfo");
  const wrap = $("#historyTableWrap");
  info.textContent = "Reading history...";
  wrap.innerHTML = "";
  try {
    const res = await fetch("/api/action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "history-list" }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || "Could not read the app log");
    historyItems = Array.isArray(data.history) ? data.history : [];
    renderHistory();
  } catch (err) {
    info.textContent = "";
    wrap.innerHTML = `<div class="dir-empty">${esc(errText(err))}</div>`;
  }
}

function renderHistory() {
  const info = $("#historyInfo");
  const wrap = $("#historyTableWrap");
  const items = historyItems;
  if (!items.length) {
    info.textContent = "No actions in the app log yet.";
    wrap.innerHTML = `<div class="dir-empty">No actions in the app log yet. Run a scan or an action, then open this window again.</div>`;
    return;
  }
  info.textContent = `${plural(items.length, "action", "actions")} in the app log, newest first.`;
  wrap.innerHTML = `<table class="data">
    <thead><tr><th>Time</th><th>What happened</th><th>Files</th><th>Size</th><th>Status</th><th></th></tr></thead>
    <tbody>${items.map((h) => {
      const status = h.undone ? `<span class="pill">Undone</span>` : h.canUndo ? `<span class="pill">Can undo</span>` : `<span class="pill">Not undoable</span>`;
      const btn = h.canUndo ? `<button type="button" class="btn outline small" data-undo-time="${esc(h.time)}" aria-label="Preview undo for ${esc(h.label)}">Undo this...</button>` : "";
      return `<tr>
        <td class="num">${esc(h.time || "")}</td>
        <td>${esc(h.label || (h.actions || []).join(", "))}</td>
        <td class="num">${fmtCount(h.files || 0)}</td>
        <td class="num">${h.bytes ? esc(fmtSize(h.bytes)) : "\u2014"}</td>
        <td>${status}</td>
        <td>${btn}</td>
      </tr>`;
    }).join("")}</tbody></table>`;
}

async function previewUndoAt(time) {
  if (!time) return;
  try {
    const res = await fetch("/api/action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "undo-preview-at", time }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Could not read the app log");
    if (!data.plan || !data.plan.found) { showToast((data.plan && data.plan.message) || "This action cannot be undone.", "warn"); return; }
    undoAtTime = time;
    showUndoPlan(data.plan, { title: "Undo: " + data.plan.kindLabel + " (from history)", noExport: true });
  } catch (err) {
    showToast(errText(err), "err");
  }
}

// ------------------------------------------------------------------ undo

let undoBusy = false;
let undoAtTime = null;

async function openUndo() {
  undoAtTime = null;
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

function showUndoPlan(plan, opts = {}) {
  const go = $("#undoGo");
  if (!plan || !plan.found) {
    $("#undoTitle").textContent = opts.title || "Undo last action";
    $("#undoBody").innerHTML = `    <p class="hint" style="margin-top:0">${esc((plan && plan.message) || "Nothing to undo.")}</p>
      <p class="hint">Undo works for quarantine, merge with Move, and Sort files with Move. Copy-mode merge/sort and permanent delete cannot be undone.</p>`;
    go.hidden = true;
    $("#undoExport").hidden = true;
    $("#undoDlg").showModal();
    return;
  }
  $("#undoExport").hidden = !!opts.noExport || plan.restoreCount === 0;
  $("#undoTitle").textContent = opts.title || ("Undo: " + plan.kindLabel);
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

// ------------------------------------------------------------------ export and load an undo list

// Open the export window for the last undoable action. The server checks the log first.
async function openUndoExport() {
  const btn = $("#undoExport");
  btn.disabled = true;
  try {
    const res = await fetch("/api/action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "undo-preview" }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Could not read the app log");
    if (!data.plan || !data.plan.found) { showToast((data.plan && data.plan.message) || "Nothing to undo.", "warn"); return; }
    undoExportPlan = data.plan;
    if (!$("#undoExportFolder").value.trim()) $("#undoExportFolder").value = state.exportFolder || state.folders[0] || "";
    if (!$("#undoExportName").value.trim()) $("#undoExportName").value = "undo-list";
    updateUndoExportHint();
    $("#undoExportDlg").showModal();
  } catch (err) {
    showToast(errText(err), "err");
  } finally {
    btn.disabled = false;
  }
}

let undoExportPlan = null;

function updateUndoExportHint() {
  const el = $("#undoExportHint");
  if (!el) return;
  const folder = $("#undoExportFolder").value.trim();
  const name = $("#undoExportName").value.trim() || "undo-list";
  const sep = sepOf(folder || "/");
  const n = undoExportPlan ? undoExportPlan.restoreCount : 0;
  el.textContent = (folder ? `The undo list is saved as: ${folder.replace(/[\\/]+$/, "")}${sep}${name}.json. ` : "Choose a folder for the undo list. ") + `${plural(n, "file", "files")} can be moved back with it.`;
}

async function runUndoExport() {
  const folder = $("#undoExportFolder").value.trim();
  if (!folder) { showToast("Choose a folder for the undo list.", "warn"); return; }
  const name = $("#undoExportName").value.trim();
  const btn = $("#undoExportGo");
  const t0 = Date.now();
  btn.disabled = true;
  btn.textContent = "Saving...";
  try {
    const res = await fetch("/api/action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "undo-list-export", folder, name }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Could not save the undo list");
    const t = serverTimes(data, t0);
    const msg = `Saved undo list: ${data.path} (${data.restoreCount} files can be moved back)`;
    logActivity("Export undo list", t.start, t.end, msg, true);
    state.exportFolder = folder;
    savePrefs();
    $("#undoExportDlg").close();
    $("#undoDlg").close();
    showUndoListResult(data, "Undo list saved");
    showToast(`Undo list saved (${plural(data.restoreCount, "file", "files")}).`, "ok");
  } catch (err) {
    logActivity("Export undo list", t0, Date.now(), "Failed: " + err.message, false);
    showToast(errText(err), "err");
  } finally {
    btn.disabled = false;
    btn.textContent = "Save undo list";
  }
}

function showUndoListResult(data, title) {
  $("#reportTitle").textContent = title;
  $("#reportBody").innerHTML = `
    <div class="rep-log"><b>File:</b> ${esc(data.path)}<br><b>Size:</b> ${esc(fmtSize(data.bytes))}<br><b>Files in the list:</b> ${fmtCount(data.total)}<br><b>Files that can go back:</b> ${fmtCount(data.restoreCount)}<br><b>Data to restore:</b> ${esc(fmtSize(data.bytesData))}</div>
    <p class="hint">Keep this file safe. To undo later, open <b>Undo last action</b> or the <b>Quarantine</b> window and click <b>Load undo list...</b>, then pick this file. Nothing changes until you click <b>Restore files</b>.</p>`;
  $("#reportScanAgain").hidden = true;
  $("#reportDlg").showModal();
}

// Open the folder browser to pick an undo list file. The server checks the file, then shows the plan.
let undoLoadBusy = false;

function openUndoLoadBrowser() {
  openBrowser("Choose an undo list file (.json)", "", (p) => { checkUndoListFile(p); }, "file");
}

async function checkUndoListFile(file) {
  if (!file) return;
  try {
    const res = await fetch("/api/action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "undo-list-preview", file }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Could not read the undo list");
    showUndoLoadPlan(data.plan);
  } catch (err) {
    showToast(errText(err), "err");
  }
}

function showUndoLoadPlan(plan) {
  const go = $("#undoLoadGo");
  if (!plan || !plan.found) {
    $("#undoLoadTitle").textContent = "Undo from a saved list";
    $("#undoLoadBody").innerHTML = `<p class="hint" style="margin-top:0">${esc((plan && plan.message) || "Nothing to undo.")}</p>`;
    go.hidden = true;
    $("#undoLoadDlg").showModal();
    return;
  }
  $("#undoLoadTitle").textContent = "Undo from a saved list";
  const when = plan.actionTime ? new Date(plan.actionTime).toLocaleString() : "";
  const made = plan.createdAt ? new Date(plan.createdAt).toLocaleString() : "";
  const rows = plan.items.map((it) => `<tr>
    <td class="path">${esc(it.from)}</td>
    <td class="path">${esc(it.current)}</td>
    <td class="num">${esc(fmtSize(it.size))}</td>
    <td>${esc(it.note)}</td>
  </tr>`).join("");
  $("#undoLoadBody").innerHTML = `
    <p class="hint" style="margin-top:0"><b>Nothing has changed yet.</b> Check the list, then click <b>Restore files</b>. Files move back to their old folders. Old folders that no longer exist are made again.</p>
    <div class="rep-stats">
      <div class="rep-stat"><div class="v">${fmtCount(plan.restoreCount)}</div><div class="l">Files to restore</div></div>
      <div class="rep-stat"><div class="v">${fmtCount(plan.skippedCount)}</div><div class="l">Skip (conflict or missing)</div></div>
      <div class="rep-stat"><div class="v">${esc(fmtSize(plan.bytes))}</div><div class="l">Data to restore</div></div>
    </div>
    <div class="rep-log">Undo list: ${esc(plan.file)}<br>Action: ${esc(plan.kindLabel)}${when ? `<br>Action time: ${esc(when)}` : ""}${made ? `<br>List saved: ${esc(made)}` : ""}</div>
    ${plan.items.length ? `<div class="table-scroll" style="max-height:260px">
      <table class="data">
        <thead><tr><th>Restore to (old path)</th><th>File is now at</th><th>Size</th><th>Note</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>` : ""}`;
  go.hidden = plan.restoreCount === 0;
  go.disabled = plan.restoreCount === 0;
  go.textContent = `Restore ${fmtCount(plan.restoreCount)} ${plan.restoreCount === 1 ? "file" : "files"}`;
  $("#undoLoadBody").dataset.file = plan.file || "";
  $("#undoLoadDlg").showModal();
}

async function runUndoLoad() {
  if (undoLoadBusy) return;
  const file = $("#undoLoadBody").dataset.file;
  if (!file) return;
  undoLoadBusy = true;
  const go = $("#undoLoadGo");
  const t0 = Date.now();
  go.disabled = true;
  try {
    const res = await fetch("/api/action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "undo-list-apply", file }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Undo failed");
    const t = serverTimes(data, t0);
    logActivity("Undo from saved list", t.start, t.end, `${plural(data.restored, "file", "files")} restored, ${fmtCount(data.skipped)} skipped, ${fmtCount(data.failed)} failed`, data.failed === 0);
    $("#undoLoadDlg").close();
    showUndoReport(data);
  } catch (err) {
    logActivity("Undo from saved list", t0, Date.now(), "Failed: " + err.message, false);
    showToast(errText(err), "err");
  } finally {
    undoLoadBusy = false;
    go.disabled = false;
  }
}

async function runUndo() {
  if (undoBusy) return;
  undoBusy = true;
  const go = $("#undoGo");
  const atTime = undoAtTime;
  const actName = atTime ? "Undo from history" : "Undo last action";
  const t0 = Date.now();
  go.disabled = true;
  try {
    const res = await fetch("/api/action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(atTime ? { action: "undo-at", time: atTime } : { action: "undo" }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Undo failed");
    const t = serverTimes(data, t0);
    logActivity(actName, t.start, t.end, `${plural(data.restored, "file", "files")} restored, ${fmtCount(data.skipped)} skipped, ${fmtCount(data.failed)} failed`, data.failed === 0);
    undoAtTime = null;
    $("#undoDlg").close();
    showUndoReport(data);
    if (atTime) {
      await reloadScanFromServer();
      if ($("#historyDlg") && $("#historyDlg").open) await loadHistory();
    }
  } catch (err) {
    logActivity(actName, t0, Date.now(), "Failed: " + err.message, false);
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

// ------------------------------------------------------------------ saved scan profiles

// Short text that lists what a profile holds. Used in the profile chip name box.
function profileSummaryText(p) {
  const parts = [];
  const nf = p.folders.length;
  parts.push(nf ? `${nf} folder${nf === 1 ? "" : "s"}` : "no folders");
  parts.push(p.includeSubfolders ? "subfolders on" : "subfolders off");
  const types = Object.keys(state.types).filter((k) => p.types && p.types[k]);
  parts.push(types.length === Object.keys(state.types).length ? "all file types" : types.length ? `types: ${types.join(", ")}` : "no file types");
  const ex = (p.excludeDirs ? p.excludeDirs.length : 0) + (p.excludeFiles ? p.excludeFiles.length : 0);
  if (ex) parts.push(`${ex} exclusion${ex === 1 ? "" : "s"}`);
  const ruleText = p.keepRule === "prefer-folder" && p.keepFolder ? `${KEEP_RULE_LABEL[p.keepRule]} (${p.keepFolder})` : p.keepRule === "prefer-drive" && p.keepDrive ? `${KEEP_RULE_LABEL[p.keepRule]} (${p.keepDrive})` : (KEEP_RULE_LABEL[p.keepRule] || p.keepRule);
  parts.push(`rule: ${ruleText}`);
  const own = Object.keys(state.keepRules).filter((k) => p.keepRules && p.keepRules[k]);
  if (own.length) parts.push(`${own.length} per-type rule${own.length === 1 ? "" : "s"}`);
  return parts.join(" \u00b7 ");
}

// One line above the profile chips, so you can see what the saved profiles hold.
function profileHeadline() {
  return state.profiles.length
    ? `Saved profiles: ${state.profiles.length}. Click a profile to load its settings, then Scan.`
    : "Saved profiles: none yet. Set folders, types, exclusions and rules, then click Save profile...";
}

function renderProfiles() {
  const list = $("#profileList");
  if (!list) return;
  const items = state.profiles || [];
  list.innerHTML = items.map((p, i) => {
    const title = `${p.name}\nFolders:\n${p.folders.join("\n") || "(none)"}` + `\n\n${profileSummaryText(p)}`;
    return `<span class="profile-chip"><button type="button" class="recent-chip" data-profile="${i}" title="${esc(title)}"><span class="rp">${esc(p.name)}</span></button><button type="button" class="profile-del" data-profile-del="${i}" title="Delete this profile" aria-label="Delete profile ${esc(p.name)}">&times;</button></span>`;
  }).join("");
  const btn = $("#btnSaveProfile");
  if (btn) btn.title = "Save the folders, subfolder setting, file types, exclusions and keep rules above as a profile";
}

function openSaveProfile() {
  const name = $("#profileName");
  name.value = "";
  $("#profileSummary").textContent = profileSummaryText({
    folders: state.folders, includeSubfolders: state.includeSubfolders, types: state.types,
    excludeDirs: state.excludeDirs, excludeFiles: state.excludeFiles, keepRule: state.keepRule, keepFolder: state.keepFolder, keepDrive: state.keepDrive, keepRules: state.keepRules,
  });
  $("#profileDlg").showModal();
  name.focus();
}

function saveProfile() {
  const input = $("#profileName");
  const name = input.value.trim().slice(0, 60);
  if (!name) { showToast("Type a name for the profile.", "warn"); input.focus(); return; }
  const entry = {
    name,
    folders: state.folders.slice(),
    includeSubfolders: state.includeSubfolders,
    types: { ...state.types },
    excludeDirs: state.excludeDirs.slice(),
    excludeFiles: state.excludeFiles.slice(),
    keepRule: state.keepRule,
    keepFolder: state.keepFolder,
    keepDrive: state.keepDrive,
    keepRules: { ...state.keepRules },
  };
  const key = name.toLowerCase();
  const old = state.profiles.findIndex((p) => p.name.toLowerCase() === key);
  if (old >= 0) {
    entry.name = state.profiles[old].name;
    state.profiles[old] = entry;
    state.profiles = [state.profiles[old], ...state.profiles.filter((_, i) => i !== old)];
  } else {
    state.profiles = [entry, ...state.profiles].slice(0, 20);
  }
  savePrefs();
  renderProfiles();
  $("#profileDlg").close();
  showToast(old >= 0 ? `Profile "${entry.name}" updated.` : `Profile "${entry.name}" saved.`, "ok");
}

function useProfile(i) {
  const p = state.profiles[i];
  if (!p) return;
  state.folders = p.folders.slice();
  state.includeSubfolders = p.includeSubfolders !== false;
  state.types = normalizeTypes(p.types);
  state.excludeDirs = p.excludeDirs.slice();
  state.excludeFiles = p.excludeFiles.slice();
  state.keepRule = p.keepRule;
  state.keepFolder = p.keepFolder || "";
  state.keepDrive = normalizeDrive(p.keepDrive || "");
  state.keepRules = normalizeKeepRules(p.keepRules);
  savePrefs();
  $("#chkSubfolders").checked = state.includeSubfolders;
  $$("#typeChips input[data-cat]").forEach((cb) => { cb.checked = !!state.types[cb.dataset.cat]; });
  $("#keepRule").value = state.keepRule;
  if ($("#quarantineOlderDays")) $("#quarantineOlderDays").value = state.quarantineOlderDays || "";
  if ($("#quarantineMaxMb")) $("#quarantineMaxMb").value = state.quarantineMaxMb || "";
  renderKeepTarget();
  computeKeepers(true);
  renderTypeRulesButton();
  renderFolders();
  renderMergeSources();
  renderSortPanel();
  renderExcludeSummary();
  if (state.files.length) {
    renderGroupList();
    renderGroupDetail();
  }
  showToast(`Profile "${p.name}" loaded. Click Scan for duplicates to scan these folders.`, "ok");
}

function deleteProfile(i) {
  const p = state.profiles[i];
  if (!p) return;
  if (!window.confirm(`Delete the profile "${p.name}"?\n\nThis only removes the profile from the list. No files change.`)) return;
  state.profiles.splice(i, 1);
  savePrefs();
  renderProfiles();
  showToast(`Profile "${p.name}" deleted.`, "ok");
}

// ------------------------------------------------------------------ scheduled scans

const SCHEDULE_EVERY = [15, 30, 60, 360, 1440, 10080];
const SCHEDULE_EVERY_LABEL = { 15: "every 15 minutes", 30: "every 30 minutes", 60: "every hour", 360: "every 6 hours", 1440: "every day", 10080: "every week" };
let scheduleEditId = "";

// The next time a schedule is due. The first run is one repeat period after it was made.
function scheduleNextAt(s) {
  const base = s.lastRunAt || s.createdAt || Date.now();
  return base + (Number(s.everyMin) || 1440) * 60000;
}

function scheduleSettingsText(s) {
  const nf = (s.folders || []).length;
  const types = Object.keys(state.types).filter((k) => s.types && s.types[k]);
  const allTypes = types.length === Object.keys(state.types).length;
  return `${plural(nf, "folder", "folders")}${s.includeSubfolders !== false ? " with subfolders" : ""} \u00b7 ${allTypes ? "all file types" : types.length ? "types: " + types.join(", ") : "no file types"}`;
}

function scheduleLastRun(s) {
  const runs = state.scheduleRuns || [];
  return runs.find((r) => r.id === s.lastRunId) || runs.find((r) => r.scheduleId === s.id) || null;
}

function renderSchedules() {
  const list = $("#scheduleList");
  if (!list) return;
  const items = state.schedules || [];
  if (!items.length) {
    list.innerHTML = `<span class="muted">None yet.</span>`;
    return;
  }
  list.innerHTML = items.map((s, i) => {
    const left = scheduleNextAt(s) - Date.now();
    const stateText = !s.enabled ? "paused" : left <= 0 ? "due now" : "next in " + fmtDur(left);
    const run = scheduleLastRun(s);
    const title = `${s.name}\n${scheduleSettingsText(s)}\nRuns ${SCHEDULE_EVERY_LABEL[s.everyMin] || "every day"}.\n` + (s.lastRunAt ? `Last run: ${fmtTime(s.lastRunAt)}${run ? (run.ok ? " (OK)" : " (failed)") : ""}\n` : "No run yet.\n") + (run ? "Click to see the last summary." : "");
    return `<button type="button" class="recent-chip" data-schedule="${i}" title="${esc(title)}"><span class="rp">${esc(s.name)}</span><span class="rt">${esc(stateText)}</span></button>`;
  }).join("");
}

function renderScheduleSourceSelect() {
  const sel = $("#scheduleSource");
  if (!sel) return;
  const prev = sel.value;
  const opts = [];
  if (scheduleEditId) opts.push({ v: "keep", t: "Keep the saved settings of this schedule" });
  opts.push({ v: "current", t: `Settings in step 1 now (${plural(state.folders.length, "folder", "folders")})` });
  (state.profiles || []).forEach((p, i) => opts.push({ v: "profile:" + i, t: `Profile: ${p.name}` }));
  sel.innerHTML = opts.map((o) => `<option value="${esc(o.v)}">${esc(o.t)}</option>`).join("");
  sel.value = opts.some((o) => o.v === prev) ? prev : (scheduleEditId ? "keep" : "current");
}

function renderScheduleHint() {
  const hint = $("#scheduleHint");
  const sel = $("#scheduleSource");
  if (!hint || !sel) return;
  const v = sel.value;
  let snap = null;
  if (v === "keep") snap = state.schedules.find((s) => s.id === scheduleEditId);
  else if (v === "current") snap = { folders: state.folders, includeSubfolders: state.includeSubfolders, types: state.types };
  else if (v.startsWith("profile:")) snap = state.profiles[Number(v.slice(8))];
  const text = snap ? scheduleSettingsText({ folders: snap.folders || [], includeSubfolders: snap.includeSubfolders, types: normalizeTypes(snap.types) }) : "";
  hint.textContent = `The scan will check: ${text}. ${state.bgSchedules ? "A scheduled scan runs while the app window is open or in background mode." : "A scheduled scan runs only while the app window is open."} It moves and removes no files.`;
}

function renderScheduleDialog() {
  const wrap = $("#scheduleTableWrap");
  if (!wrap) return;
  const items = state.schedules || [];
  if (!items.length) {
    wrap.innerHTML = `<p class="hint" style="margin-top:0">No schedules yet. Fill the fields below and click <b>Add schedule</b>.</p>`;
  } else {
    wrap.innerHTML = `<div class="table-scroll" style="max-height:240px"><table class="data"><thead><tr><th>On</th><th>Name</th><th>Scan settings</th><th>Repeat</th><th>Last run</th><th>Next run</th><th></th></tr></thead><tbody>${items.map((s, i) => {
      const run = scheduleLastRun(s);
      const left = scheduleNextAt(s) - Date.now();
      const nextText = !s.enabled ? "Paused" : left <= 0 ? "Due now" : "in " + fmtDur(left);
      const actions = [
        `<button type="button" class="btn outline small" data-sched-run="${i}" title="Scan now with these settings">Run now</button>`,
        `<button type="button" class="btn outline small" data-sched-summary="${i}" title="Open the summary of the last run" ${run ? "" : "disabled"}>Summary</button>`,
        `<button type="button" class="btn ghost small" data-sched-edit="${i}">Edit</button>`,
        `<button type="button" class="btn ghost small" data-sched-del="${i}">Delete</button>`,
      ].join(" ");
      return `<tr>
        <td><input type="checkbox" data-sched-toggle="${i}" ${s.enabled ? "checked" : ""} title="Run this schedule" aria-label="Run schedule ${esc(s.name)}"></td>
        <td><b>${esc(s.name)}</b></td>
        <td>${esc(scheduleSettingsText(s))}</td>
        <td>${esc(SCHEDULE_EVERY_LABEL[s.everyMin] || "")}</td>
        <td class="num">${s.lastRunAt ? esc(fmtTime(s.lastRunAt)) + (run ? (run.ok ? " \u00b7 OK" : " \u00b7 failed") : "") : "Never"}</td>
        <td class="num">${esc(nextText)}</td>
        <td class="sched-actions">${actions}</td>
      </tr>`;
    }).join("")}</tbody></table></div>`;
  }
  renderScheduleSourceSelect();
  renderScheduleHint();
}

function openScheduleDialog() {
  scheduleEditId = "";
  $("#scheduleName").value = "";
  $("#scheduleEvery").value = "1440";
  $("#scheduleSaveGo").textContent = "Add schedule";
  $("#scheduleCancelEdit").hidden = true;
  renderBgSettings();
  renderScheduleDialog();
  $("#scheduleDlg").showModal();
  loadScheduledRuns();
  loadBgSettings();
}

// ------------------------------------------------------------------ background scans

let bgSaving = false;

// Show the background setting in the Schedules window.
function renderBgSettings() {
  const cb = $("#bgSchedules");
  const status = $("#bgStatus");
  const stop = $("#btnStopBackground");
  if (cb) cb.checked = !!state.bgSchedules;
  if (status) {
    status.textContent = state.bgBackground
      ? "Background mode: on (the app keeps running with no window)."
      : "Background mode: off (the app stops when the window closes).";
  }
  if (stop) stop.hidden = !state.bgBackground;
}

// Read the saved background setting from the app server.
async function loadBgSettings() {
  try {
    const res = await fetch("/api/settings");
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || "Could not read the background setting.");
    state.bgSchedules = !!data.backgroundSchedules;
    state.bgBackground = !!data.background;
    if ($("#scanWorkers") && data.scanWorkers !== undefined) $("#scanWorkers").value = String(Number(data.scanWorkers) || 0);
    renderBgSettings();
    if ($("#scheduleHint")) renderScheduleHint();
  } catch { /* keep the box as it is when the server cannot be reached */ }
}

// Save the background setting on the app server.
async function setBackgroundSchedules(on) {
  if (bgSaving) return;
  bgSaving = true;
  const cb = $("#bgSchedules");
  try {
    const res = await fetch("/api/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ backgroundSchedules: !!on }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || "Could not save the background setting.");
    state.bgSchedules = !!data.backgroundSchedules;
    state.bgBackground = !!data.background;
    renderBgSettings();
    if ($("#scheduleHint")) renderScheduleHint();
    showToast(on
      ? "Background scans are on. Scheduled scans keep running after you close the window."
      : "Background scans are off. The app stops when you close the window.", "ok");
  } catch (err) {
    if (cb) cb.checked = !!state.bgSchedules;
    renderBgSettings();
    showToast(errText(err), "err");
  } finally {
    bgSaving = false;
  }
}

// Stop the app that keeps running in the background for scheduled scans.
async function stopBackgroundApp() {
  if (!state.bgBackground) { showToast("The app is not running in the background.", "warn"); return; }
  if (!window.confirm("Stop the background app? Scheduled scans stop until you start the app again.")) return;
  const btn = $("#btnStopBackground");
  if (btn) btn.disabled = true;
  try {
    const res = await fetch("/api/quit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || "Could not stop the background app.");
    state.bgBackground = false;
    renderBgSettings();
    showToast("The background app stopped. Close this window.", "ok");
  } catch (err) {
    showToast(errText(err), "err");
  } finally {
    if (btn) btn.disabled = false;
  }
}

function saveScheduleFromForm() {
  const nameIn = $("#scheduleName");
  const name = nameIn.value.trim().slice(0, 60);
  if (!name) { showToast("Type a name for the schedule.", "warn"); nameIn.focus(); return; }
  const rawEvery = Number($("#scheduleEvery").value);
  const everyMin = SCHEDULE_EVERY.includes(rawEvery) ? rawEvery : 1440;
  const source = $("#scheduleSource").value;
  const editing = state.schedules.find((s) => s.id === scheduleEditId) || null;
  const dup = state.schedules.find((s) => s.name.toLowerCase() === name.toLowerCase() && s.id !== scheduleEditId);
  if (dup) { showToast(`A schedule named "${dup.name}" already exists.`, "warn"); nameIn.focus(); return; }
  let snap = null;
  if (editing && source === "keep") snap = editing;
  else if (source === "current") snap = { folders: state.folders, includeSubfolders: state.includeSubfolders, types: state.types, excludeDirs: state.excludeDirs, excludeFiles: state.excludeFiles };
  else if (source.startsWith("profile:")) snap = state.profiles[Number(source.slice(8))] || null;
  if (!snap) { showToast("Pick a profile, or add folders in step 1 first.", "warn"); return; }
  const folders = (snap.folders || []).filter((f) => typeof f === "string" && f.trim());
  if (!folders.length) { showToast("The schedule needs at least one folder. Add folders or pick a profile.", "warn"); return; }
  const types = normalizeTypes(snap.types);
  if (!Object.values(types).some(Boolean)) { showToast("The schedule needs at least one file type.", "warn"); return; }
  const base = {
    name, everyMin, enabled: editing ? editing.enabled : true,
    folders: folders.slice(), includeSubfolders: snap.includeSubfolders !== false,
    types,
    excludeDirs: Array.isArray(snap.excludeDirs) ? snap.excludeDirs.filter((x) => typeof x === "string") : [],
    excludeFiles: Array.isArray(snap.excludeFiles) ? snap.excludeFiles.filter((x) => typeof x === "string") : [],
  };
  if (editing) {
    Object.assign(editing, base);
    if (!editing.createdAt) editing.createdAt = Date.now();
    scheduleEditId = "";
  } else {
    state.schedules.unshift({ id: "sch-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 7), ...base, createdAt: Date.now(), lastRunAt: 0, lastRunId: "" });
  }
  state.schedules = state.schedules.slice(0, 20);
  savePrefs();
  nameIn.value = "";
  $("#scheduleEvery").value = "1440";
  $("#scheduleSaveGo").textContent = "Add schedule";
  $("#scheduleCancelEdit").hidden = true;
  renderSchedules();
  renderScheduleDialog();
  showToast(editing ? `Schedule "${name}" updated.` : `Schedule "${name}" added. The first run starts ${SCHEDULE_EVERY_LABEL[everyMin]}.`, "ok");
}

function cancelScheduleEdit() {
  scheduleEditId = "";
  $("#scheduleName").value = "";
  $("#scheduleEvery").value = "1440";
  $("#scheduleSaveGo").textContent = "Add schedule";
  $("#scheduleCancelEdit").hidden = true;
  renderScheduleDialog();
}

function deleteSchedule(i) {
  const s = state.schedules[i];
  if (!s) return;
  if (!window.confirm(`Delete the schedule "${s.name}"?\n\nThis only removes the timetable. It keeps the summary files and changes no scanned file.`)) return;
  state.schedules.splice(i, 1);
  if (scheduleEditId === s.id) scheduleEditId = "";
  savePrefs();
  renderSchedules();
  renderScheduleDialog();
  showToast(`Schedule "${s.name}" deleted.`, "ok");
}

const seenScheduleRunIds = new Set();
let scheduleRunsInit = false;

async function loadScheduledRuns() {
  let fetched = false;
  try {
    const r = await fetch("/api/scheduled-runs");
    const data = await r.json();
    if (data && Array.isArray(data.runs)) { state.scheduleRuns = data.runs.slice(0, 60); fetched = true; }
  } catch { /* keep the runs already loaded */ }
  if (fetched) {
    const runs = state.scheduleRuns || [];
    if (!scheduleRunsInit) {
      for (const run of runs) if (run && run.id) seenScheduleRunIds.add(run.id);
      scheduleRunsInit = true;
    } else {
      const fresh = runs.filter((run) => run && run.id && !seenScheduleRunIds.has(run.id));
      for (const run of fresh) seenScheduleRunIds.add(run.id);
      if (fresh.length) {
        // A scheduled scan ran while no window was open (or in the background): tell the user.
        fresh.sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0));
        const run = fresh[0];
        const corrupt = Array.isArray(run.corruptFiles) ? run.corruptFiles.length : 0;
        const name = run.scheduleName || "Scheduled scan";
        const msg = run.ok
          ? `Scheduled scan "${name}" finished: ${plural(run.groups, "duplicate group", "duplicate groups")}, ${plural(run.extraCopies, "extra copy", "extra copies")}${corrupt ? `, ${plural(corrupt, "corrupted file", "corrupted files")}` : ""}. Click to see the summary.`
          : `Scheduled scan "${name}" failed: ${run.error || "Unknown error"}. Click to see the summary.`;
        showToast(msg, run.ok ? (corrupt ? "warn" : "ok") : "warn", { onClick: () => openScheduleSummaryRun(run), title: "Click to open the summary" });
      }
    }
  }
  renderSchedules();
  if ($("#scheduleDlg") && $("#scheduleDlg").open) renderScheduleDialog();
}

async function recordScheduledRun(entry) {
  try {
    const res = await fetch("/api/action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "schedule-record", entry }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok || !data.run) return null;
    if (data.run.id) seenScheduleRunIds.add(data.run.id);
    state.scheduleRuns = [data.run, ...state.scheduleRuns.filter((r) => r.id !== data.run.id)].slice(0, 60);
    return data.run;
  } catch { return null; }
}

// One scheduled scan, in the background. It sends keepLast so the result in
// the page is not replaced. It never removes, moves or renames a file.
async function runScheduledScan(s, manual = false) {
  if (state.scheduledRunning) { if (manual) showToast("A scheduled scan is already running. Wait for it to finish.", "warn"); return; }
  state.scheduledRunning = true;
  renderSchedules();
  const t0 = Date.now();
  let summary = null;
  let error = "";
  const groupsById = new Map();
  const nearIds = new Set();
  const corruptByPath = new Map();
  try {
    if (!s.folders.length) throw new Error("This schedule has no folders.");
    const res = await fetch("/api/scan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ folders: s.folders, includeSubfolders: s.includeSubfolders, types: s.types, excludeDirs: s.excludeDirs, excludeFiles: s.excludeFiles, keepLast: true }),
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
  } catch (err) {
    error = errText(err);
  }
  const tEnd = Date.now();
  let entry;
  if (summary) {
    const prev = scheduleLastRun(s);
    const ids = [...groupsById.keys()].map((id) => String(id).slice(0, 16));
    const curIds = new Set(ids);
    const prevIds = new Set(prev && Array.isArray(prev.groupIds) ? prev.groupIds : []);
    const newGroups = prev ? ids.filter((id) => !prevIds.has(id)).length : 0;
    const goneGroups = prev ? prev.groupIds.filter((id) => !curIds.has(id)).length : 0;
    const wastedBytes = Number(summary.wastedBytes) || 0;
    const wastedDelta = prev && prev.ok ? wastedBytes - (Number(prev.wastedBytes) || 0) : 0;
    const top = [...groupsById.values()]
      .map((g) => ({ size: g.size || 0, extras: Math.max(0, (g.paths || []).length - 1), wasted: (g.size || 0) * Math.max(0, (g.paths || []).length - 1), paths: (g.paths || []).slice(0, 8) }))
      .sort((a, b) => b.wasted - a.wasted)
      .slice(0, 10);
    entry = {
      scheduleId: s.id, scheduleName: s.name, at: tEnd, ok: true, error: "",
      files: summary.files, groups: summary.groups, extraCopies: summary.extraCopies, wastedBytes,
      nearGroups: summary.nearGroups, elapsedMs: summary.elapsedMs || (tEnd - t0),
      startedAt: summary.startedAt || new Date(t0).toISOString(), finishedAt: summary.finishedAt || new Date(tEnd).toISOString(),
      folders: s.folders.slice(),
      newGroups: prev ? newGroups : 0, goneGroups: prev ? goneGroups : 0, wastedDelta,
      groupIds: ids, top, corruptFiles: [...corruptByPath.values()],
    };
  } else {
    entry = { scheduleId: s.id, scheduleName: s.name, at: tEnd, ok: false, error: error || "Scan failed", folders: s.folders.slice() };
  }
  let run = null;
  try {
    run = await recordScheduledRun(entry);
  } catch { run = null; }
  s.lastRunAt = tEnd;
  if (run && run.id) s.lastRunId = run.id;
  savePrefs();
  const resultText = entry.ok
    ? `${plural(entry.files, "file", "files")}, ${plural(entry.groups, "duplicate group", "duplicate groups")}, ${plural(entry.extraCopies, "extra copy", "extra copies")} (${fmtSize(entry.wastedBytes)})` + (entry.nearGroups ? `, ${plural(entry.nearGroups, "near-identical group", "near-identical groups")}` : "")
    : "Failed: " + entry.error;
  logActivity(`Scheduled scan: ${s.name}`, t0, tEnd, resultText, entry.ok);
  state.scheduledRunning = false;
  renderSchedules();
  if ($("#scheduleDlg") && $("#scheduleDlg").open) renderScheduleDialog();
  if (entry.ok) showToast(`Scheduled scan "${s.name}" finished: ${plural(entry.files, "file", "files")}, ${plural(entry.groups, "duplicate group", "duplicate groups")}, ${plural(entry.extraCopies, "extra copy", "extra copies")} (${fmtSize(entry.wastedBytes)}).`, "ok");
  else showToast(`Scheduled scan "${s.name}" failed: ${entry.error}`, "warn");
  if (manual) openScheduleSummaryRun(run || entry);
  else if (!run) showToast("The summary of this scheduled scan could not be saved.", "warn");
}

let lastSummaryFolders = [];
let lastSummaryRun = null;

function openScheduleSummaryRun(e) {
  if (!e) { showToast("This schedule has no summary yet. Click Run now to scan now.", "warn"); return; }
  const signedSize = (n) => (n < 0 ? "\u2212" : n > 0 ? "+" : "") + fmtSize(Math.abs(Number(n) || 0));
  let html = `<div class="rep-log"><b>Schedule:</b> ${esc(e.scheduleName)}<br><b>Finished:</b> ${esc(fmtTime(e.at))}${e.elapsedMs ? `<br><b>Time taken:</b> ${esc(fmtDur(e.elapsedMs))}` : ""}<br><b>Folders:</b> ${e.folders && e.folders.length ? e.folders.map((f) => esc(f)).join("<br>") : "(none)"}</div>`;
  if (!e.ok) {
    html += `<p class="hint" style="margin-top:12px"><b>The scan did not finish.</b> ${esc(e.error || "Unknown error")}</p>`;
  } else {
    html += `<div class="rep-stats">
      <div class="rep-stat"><div class="v">${fmtCount(e.files)}</div><div class="l">Files scanned</div></div>
      <div class="rep-stat"><div class="v">${fmtCount(e.groups)}</div><div class="l">Duplicate groups</div></div>
      <div class="rep-stat"><div class="v">${fmtCount(e.extraCopies)}</div><div class="l">Extra copies</div></div>
      <div class="rep-stat"><div class="v">${esc(fmtSize(e.wastedBytes))}</div><div class="l">Extra copies size</div></div>
      <div class="rep-stat"><div class="v">${fmtCount(e.nearGroups)}</div><div class="l">Near-identical groups</div></div>
    </div>`;
    html += `<h3 class="sum-h">Change since the last run of this schedule</h3>`;
    if (!e.newGroups && !e.goneGroups && !e.wastedDelta) html += `<p class="hint" style="margin-top:0">No change: same duplicate groups and same extra copies size as the run before, or this is the first run.</p>`;
    else html += `<p class="hint" style="margin-top:0">New duplicate groups: <b>${fmtCount(e.newGroups)}</b> \u00b7 Duplicate groups gone: <b>${fmtCount(e.goneGroups)}</b> \u00b7 Change in extra copies size: <b>${esc(signedSize(e.wastedDelta))}</b></p>`;
    const top = Array.isArray(e.top) ? e.top : [];
    if (top.length) {
      html += `<h3 class="sum-h">Largest extra copies</h3><div class="table-scroll" style="max-height:220px"><table class="data"><thead><tr><th>Copies</th><th>Size each</th><th>Extra size</th><th>Files</th></tr></thead><tbody>${top.map((g) => `<tr><td class="num">${fmtCount((g.extras || 0) + 1)}</td><td class="num">${esc(fmtSize(g.size))}</td><td class="num">${esc(fmtSize(g.wasted))}</td><td class="path">${(g.paths || []).map((p) => esc(p)).join("<br>")}</td></tr>`).join("")}</tbody></table></div>`;
    }
    html += `<p class="hint">This scan only looked for duplicate files. It did not move or delete any file. To remove extras, run a normal scan, review the groups and confirm.</p>`;
    const corrupt = (Array.isArray(e.corruptFiles) ? e.corruptFiles : []).filter((f) => f && f.path);
    if (corrupt.length) {
      html += `<h3 class="sum-h">Corrupted files (${fmtCount(corrupt.length)})</h3><div class="table-scroll" style="max-height:220px"><table class="data"><thead><tr><th>File</th><th>Size</th><th>Type</th><th>Problem</th></tr></thead><tbody>${corrupt.map((f) => `<tr><td class="path" title="${esc(f.path)}">${esc(f.path)}</td><td class="num">${esc(f.sizeText || fmtSize(f.size || 0))}</td><td>${esc(f.type || "")}</td><td>${esc(f.reason || "This file looks damaged.")}</td></tr>`).join("")}</tbody></table></div>`;
      html += `<div class="row wrap" style="margin-top:10px"><button class="btn danger-outline" id="summaryQuarantine" type="button" title="Move the corrupted files found in this scan to the quarantine folder. You confirm first.">Quarantine ${plural(corrupt.length, "corrupted file", "corrupted files")}</button></div>`;
    }
  }
  html += e.file
    ? `<p class="hint"><b>Summary file:</b> <code>${esc(e.file)}</code></p>`
    : `<p class="hint">The summary file could not be saved in the logs folder.</p>`;
  if (Array.isArray(e.folders) && e.folders.length) {
    html += `<div class="row wrap" style="margin-top:12px"><button class="btn primary" id="summaryScanNow" type="button" title="Use the folders from this schedule and start a normal scan">Scan these folders now</button></div>`;
  }
  lastSummaryFolders = Array.isArray(e.folders) ? e.folders.slice() : [];
  lastSummaryRun = e;
  const dlg = $("#summaryDlg");
  if (dlg.open) dlg.close();
  $("#summaryTitle").textContent = `Summary: ${e.scheduleName}`;
  $("#summaryBody").innerHTML = html;
  dlg.showModal();
}

// Quarantine the corrupted files of the summary that is open. The user confirms first.
function quarantineSummaryCorrupt() {
  const list = lastSummaryRun && Array.isArray(lastSummaryRun.corruptFiles) ? lastSummaryRun.corruptFiles : [];
  const files = list.filter((f) => f && f.path).map((f) => ({
    ...f,
    id: f.path,
    name: f.name || f.path,
    folder: f.folder || "",
    sizeText: f.sizeText || fmtSize(f.size || 0),
  }));
  if (!files.length) { showToast("This summary has no corrupted files to quarantine.", "warn"); return; }
  if ($("#confirmDlg").open || $("#confirmDeleteDlg").open) return;
  for (const f of files) if (!state.fileMap.has(f.id)) state.fileMap.set(f.id, f);
  removePaths(files.map((f) => f.id), "quarantine", {
    title: `Quarantine ${plural(files.length, "corrupted file", "corrupted files")}?`,
    note: `The scheduled scan found ${plural(files.length, "corrupted file", "corrupted files")}. Move them to the quarantine folder? Nothing changes until you confirm below.`,
  });
}

// Take removed files out of the saved summaries, and redraw the open summary.
function pruneSummaryCorrupt(pathsSet) {
  if (!pathsSet || !pathsSet.size) return;
  let changed = false;
  let current = null;
  for (const run of state.scheduleRuns || []) {
    if (!run || !Array.isArray(run.corruptFiles)) continue;
    const left = run.corruptFiles.filter((f) => !(f && pathsSet.has(f.path)));
    if (left.length !== run.corruptFiles.length) {
      run.corruptFiles = left;
      changed = true;
      if (run === lastSummaryRun) current = run;
    }
  }
  if (current && $("#summaryDlg").open) openScheduleSummaryRun(current);
  else if (changed && $("#summaryDlg").open && lastSummaryRun && $("#summaryBody").querySelector("#summaryQuarantine")) {
    current = (state.scheduleRuns || []).find((r) => r && r.id === lastSummaryRun.id) || lastSummaryRun;
    openScheduleSummaryRun(current);
  }
}

// Runs the first schedule that is due. Only one scheduled scan runs at a time,
// and never while a normal scan is using the page.
function scheduleTick() {
  if (state.scanning || state.scheduledRunning) return;
  const now = Date.now();
  const due = (state.schedules || []).find((s) => s.enabled && scheduleNextAt(s) <= now);
  if (due) runScheduledScan(due, false);
}

async function pullServerSchedules() {
  try {
    const res = await fetch("/api/schedules");
    if (!res.ok) return;
    const data = await res.json();
    let changed = false;
    for (const ss of (data && Array.isArray(data.schedules) ? data.schedules : [])) {
      const cs = state.schedules.find((x) => x.id === ss.id);
      if (cs && (Number(ss.lastRunAt) || 0) > (Number(cs.lastRunAt) || 0)) {
        cs.lastRunAt = ss.lastRunAt;
        cs.lastRunId = ss.lastRunId || cs.lastRunId;
        changed = true;
      }
    }
    if (changed) { savePrefs(); renderSchedules(); }
  } catch { /* offline */ }
}

function startScheduleTimer() {
  setInterval(() => {
    pullServerSchedules();
    loadScheduledRuns();
    scheduleTick();
    if (!$("#scheduleDlg") || !$("#scheduleDlg").open) renderSchedules();
  }, 20000);
  setTimeout(() => {
    loadScheduledRuns();
    pullServerSchedules();
    scheduleTick();
  }, 3000);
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
  const set = TYPE_RULE_ROWS.filter((r) => state.keepRules[r.cat]).map((r) => `${r.label}: ${keepRuleFullLabel(state.keepRules[r.cat])}`);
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

// ------------------------------------------------------------------ settings file

function exportSettingsFile() {
  try {
    const raw = localStorage.getItem("dupfinder-prefs");
    const prefs = raw ? JSON.parse(raw) : {};
    const data = { app: "duplicate-file-finder", kind: "settings", version: 1, exportedAt: new Date().toISOString(), prefs };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "duplicate-file-finder-settings.json";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => { try { URL.revokeObjectURL(a.href); } catch { /* ignore */ } }, 1000);
    showToast("Settings file saved: duplicate-file-finder-settings.json", "ok");
  } catch (err) {
    showToast("Could not save the settings file: " + errText(err), "err");
  }
}

async function importSettingsFile(file) {
  if (!file) return;
  try {
    const text = await file.text();
    const data = JSON.parse(text);
    const prefs = data && data.prefs && typeof data.prefs === "object" ? data.prefs
      : (data && typeof data === "object" && (Array.isArray(data.folders) || data.columns) ? data : null);
    if (!prefs) throw new Error("This is not a Duplicate File Finder settings file.");
    if (!window.confirm("Load these settings? Current folders, rules and saved profiles will be replaced.")) return;
    localStorage.setItem("dupfinder-prefs", JSON.stringify(prefs));
    location.reload();
  } catch (err) {
    showToast("Could not load the settings file: " + (err.message || err), "err");
  }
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

// ------------------------------------------------------------------ check for updates

let updateInfo = null;

async function checkUpdates() {
  const body = $("#updateBody");
  if (!body) return;
  $("#updateOpen").hidden = true;
  const installBtn0 = $("#updateInstall");
  if (installBtn0) { installBtn0.hidden = true; installBtn0.disabled = false; }
  $("#updateAgain").disabled = true;
  body.innerHTML = `<p class="hint" style="margin-top:0">Checking for a newer version...</p>`;
  let data;
  try {
    const res = await fetch("/api/update-check", { cache: "no-store" });
    data = await res.json();
    if (!res.ok) throw new Error(data && data.error ? data.error : "Server error " + res.status);
  } catch (err) {
    data = { ok: false, current: "", error: errText(err), updateUrl: "" };
  }
  $("#updateAgain").disabled = false;
  updateInfo = data;
  renderUpdateResult(data);
}

function renderUpdateResult(data) {
  const body = $("#updateBody");
  const openBtn = $("#updateOpen");
  openBtn.hidden = true;
  const installBtn = $("#updateInstall");
  if (installBtn) installBtn.hidden = true;
  if (data.ok && data.newer) {
    openBtn.hidden = !data.download;
    if (installBtn) installBtn.hidden = !(data.download && data.sha256);
    const checkedAt = Date.parse(data.checkedAt);
    body.innerHTML = `
      <p style="margin-top:0"><b>A newer version is ready: ${esc(data.latest)}.</b></p>
      <p>You have version <b>${esc(data.current)}</b>.</p>
      ${data.notes ? `<div class="update-notes">${esc(data.notes).replace(/\n/g, "<br>")}</div>` : ""}
      <p class="hint"><b>Download and install update</b> gets the update, checks its SHA-256 (a fingerprint of the file) and then starts the installer. The app closes while it installs. You can also download the new version and run its installer, or replace the .exe. Your folders, settings, logs and quarantine stay as they are.${
        data.download ? `<br>Download link: <a href="${esc(data.download)}" target="_blank" rel="noopener">${esc(data.download)}</a>` : ""
      }${checkedAt ? `<br>Checked at ${esc(fmtClock(checkedAt))}.` : ""}</p>`;
    return;
  }
  if (data.ok) {
    const checkedAt = Date.parse(data.checkedAt);
    body.innerHTML = `
      <p style="margin-top:0"><b>You have the newest version (${esc(data.current)}).</b></p>
      <p class="hint">The update file lists version ${esc(data.latest)}.${checkedAt ? ` Checked at ${esc(fmtClock(checkedAt))}.` : ""}</p>`;
    return;
  }
  body.innerHTML = `
    <p style="margin-top:0"><b>Could not check for updates.</b></p>
    <p>${esc(data.error || "Unknown error.")}</p>
    <p class="hint">Check your internet connection and try again.${data.updateUrl ? `<br>Update address: <code>${esc(data.updateUrl)}</code>` : ""}</p>`;
}

async function installUpdate() {
  const btn = $("#updateInstall");
  const body = $("#updateBody");
  if (!btn || btn.disabled || !body) return;
  btn.disabled = true;
  $("#updateOpen").hidden = true;
  body.innerHTML = `<p class="hint" style="margin-top:0">Downloading the update... This can take a minute.</p>`;
  try {
    const res = await fetch("/api/update-install", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ install: true }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error((data && data.error) || ("Server error " + res.status));
    if (data.installing) {
      btn.hidden = true;
      body.innerHTML = `<p style="margin-top:0"><b>The installer starts in a few seconds.</b></p><p>The app closes now so it can update itself. Start Duplicate File Finder again after the install.</p>`;
    } else {
      body.innerHTML = `<p style="margin-top:0"><b>The update was downloaded.</b></p><p>File: <code>${esc(data.path || "")}</code></p><p class="hint">Run this file to install the new version. Your folders, settings, logs and quarantine stay as they are.</p>`;
      btn.disabled = false;
    }
  } catch (err) {
    body.innerHTML = `<p style="margin-top:0"><b>Could not install the update.</b></p><p>${esc(errText(err))}</p><p class="hint">Use <b>Open download page</b> to get the new version by hand.</p>`;
    btn.disabled = false;
  }
}

// ------------------------------------------------------------------ events

// Let the user move every in-app window (dialog) by its title bar.
function enableDialogDrag() {
  let drag = null;
  document.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    const head = e.target && e.target.closest ? e.target.closest(".dlg-head") : null;
    if (!head) return;
    if (e.target.closest("button, input, select, textarea, a, label")) return;
    const dlg = head.closest("dialog");
    if (!dlg || !dlg.open) return;
    const rect = dlg.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    // Switch from centered layout to exact screen coordinates.
    dlg.style.position = "fixed";
    dlg.style.margin = "0";
    dlg.style.right = "auto";
    dlg.style.bottom = "auto";
    dlg.style.left = rect.left + "px";
    dlg.style.top = rect.top + "px";
    drag = { dlg, sx: e.clientX, sy: e.clientY, ox: rect.left, oy: rect.top, w: rect.width, h: rect.height };
    try { head.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    document.body.classList.add("dlg-dragging");
    e.preventDefault();
  });
  document.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const keepX = Math.min(120, drag.w);
    const maxX = Math.max(0, window.innerWidth - keepX);
    const maxY = Math.max(0, window.innerHeight - 44);
    const x = Math.min(maxX, Math.max(0, drag.ox + (e.clientX - drag.sx)));
    const y = Math.min(maxY, Math.max(0, drag.oy + (e.clientY - drag.sy)));
    drag.dlg.style.left = x + "px";
    drag.dlg.style.top = y + "px";
    e.preventDefault();
  });
  const endDrag = () => {
    if (!drag) return;
    drag = null;
    document.body.classList.remove("dlg-dragging");
  };
  document.addEventListener("pointerup", endDrag);
  document.addEventListener("pointercancel", endDrag);
  window.addEventListener("blur", endDrag);
}

// Remember the element that opened a dialog, so keyboard focus goes back there
// when the dialog closes. One central place: every dialog works the same.
let lastDialogTrigger = null;
function rememberDialogTrigger(target) {
  if (!target || typeof target.closest !== "function") return;
  if (target.closest("dialog")) return;
  const el = target.closest("button, a, input, select, textarea, [role='tab']") || target;
  if (el && el !== document.body && typeof el.focus === "function") lastDialogTrigger = el;
}
document.addEventListener("focusin", (e) => {
  const t = e.target;
  if (t && typeof t.closest === "function" && !t.closest("dialog")) lastDialogTrigger = t;
});
document.addEventListener("pointerdown", (e) => rememberDialogTrigger(e.target), true);
document.addEventListener("click", (e) => rememberDialogTrigger(e.target), true);
document.addEventListener("close", (e) => {
  const dlg = e.target;
  if (!dlg || dlg.tagName !== "DIALOG") return;
  setTimeout(() => {
    if (document.querySelector("dialog[open]")) return;
    const el = lastDialogTrigger;
    if (el && document.contains(el) && !el.disabled && typeof el.focus === "function") {
      try { el.focus(); } catch { /* ignore */ }
    }
  }, 0);
}, true);

function bindEvents() {
  // Dialog close buttons
  $$("[data-close]").forEach((b) => b.addEventListener("click", () => document.getElementById(b.dataset.close).close()));

  // Check for updates
  $("#btnUpdates").addEventListener("click", () => {
    $("#updateDlg").showModal();
    checkUpdates();
  });
  $("#updateAgain").addEventListener("click", checkUpdates);
  $("#updateInstall").addEventListener("click", installUpdate);
  $("#updateOpen").addEventListener("click", () => {
    if (updateInfo && updateInfo.download) window.open(updateInfo.download, "_blank", "noopener");
  });

  // Help
  $("#btnHelp").addEventListener("click", () => $("#helpDlg").showModal());

  // Saved scan profiles
  $("#btnSaveProfile").addEventListener("click", openSaveProfile);
  $("#btnExportSettings").addEventListener("click", exportSettingsFile);
  $("#btnImportSettings").addEventListener("click", () => $("#settingsFileInput").click());
  $("#settingsFileInput").addEventListener("change", (e) => { const f = e.target.files && e.target.files[0]; e.target.value = ""; importSettingsFile(f); });
  $("#profileSaveGo").addEventListener("click", saveProfile);
  $("#profileName").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); saveProfile(); }
  });
  $("#profileList").addEventListener("click", (e) => {
    const del = e.target.closest("[data-profile-del]");
    if (del) { deleteProfile(Number(del.dataset.profileDel)); return; }
    const chip = e.target.closest("[data-profile]");
    if (chip) useProfile(Number(chip.dataset.profile));
  });

  // Scheduled scans
  $("#btnSchedules").addEventListener("click", openScheduleDialog);
  $("#bgSchedules").addEventListener("change", (e) => setBackgroundSchedules(e.target.checked));
  $("#btnStopBackground").addEventListener("click", stopBackgroundApp);
  $("#scheduleSaveGo").addEventListener("click", saveScheduleFromForm);
  $("#scheduleCancelEdit").addEventListener("click", cancelScheduleEdit);
  $("#scheduleSource").addEventListener("change", renderScheduleHint);
  $("#scheduleDlg").addEventListener("close", () => { scheduleEditId = ""; });
  $("#scheduleName").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); saveScheduleFromForm(); }
  });
  $("#scheduleTableWrap").addEventListener("click", (e) => {
    const runBtn = e.target.closest("[data-sched-run]");
    if (runBtn) {
      const s = state.schedules[Number(runBtn.dataset.schedRun)];
      if (s) runScheduledScan(s, true);
      return;
    }
    const sumBtn = e.target.closest("[data-sched-summary]");
    if (sumBtn) {
      const s = state.schedules[Number(sumBtn.dataset.schedSummary)];
      if (s) openScheduleSummaryRun(scheduleLastRun(s));
      return;
    }
    const editBtn = e.target.closest("[data-sched-edit]");
    if (editBtn) {
      const s = state.schedules[Number(editBtn.dataset.schedEdit)];
      if (!s) return;
      scheduleEditId = s.id;
      $("#scheduleSource").value = "";
      $("#scheduleName").value = s.name;
      $("#scheduleEvery").value = String(s.everyMin);
      $("#scheduleSaveGo").textContent = "Save changes";
      $("#scheduleCancelEdit").hidden = false;
      renderScheduleDialog();
      $("#scheduleName").focus();
      return;
    }
    const delBtn = e.target.closest("[data-sched-del]");
    if (delBtn) deleteSchedule(Number(delBtn.dataset.schedDel));
  });
  $("#scheduleTableWrap").addEventListener("change", (e) => {
    const cb = e.target.closest("[data-sched-toggle]");
    if (!cb) return;
    const s = state.schedules[Number(cb.dataset.schedToggle)];
    if (!s) return;
    s.enabled = cb.checked;
    savePrefs();
    renderSchedules();
    renderScheduleDialog();
    showToast(`Schedule "${s.name}" ${s.enabled ? "on" : "paused"}.`, "ok");
  });
  $("#scheduleList").addEventListener("click", (e) => {
    const chip = e.target.closest("[data-schedule]");
    if (!chip) return;
    const s = state.schedules[Number(chip.dataset.schedule)];
    if (!s) return;
    const run = scheduleLastRun(s);
    if (run) openScheduleSummaryRun(run);
    else showToast(`Schedule "${s.name}" has no summary yet. Open Schedules... and click Run now.`, "");
  });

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
    afterLiveWindowClosed();
  });
  // Remember which groups are collapsed, so a redraw keeps them closed.
  $("#liveScanBody").addEventListener("toggle", (e) => {
    const group = e.target;
    if (!group || !group.matches || !group.matches("details[data-live-group]")) return;
    const id = group.dataset.liveGroup;
    if (group.open) state.collapsedGroups.delete(id);
    else state.collapsedGroups.add(id);
  }, true);
  $("#liveScanBody").addEventListener("change", (e) => {
    const cb = e.target.closest("[data-live-check]");
    if (!cb) return;
    if (cb.checked) state.checked.add(cb.dataset.liveCheck);
    else state.checked.delete(cb.dataset.liveCheck);
    $("#liveScanInfo").textContent = liveInfoText();
    broadcastLiveChecks();
    broadcastLiveMeta();
    updateFileButtons();
  });
  // Close the separate results window when the app window goes away.
  window.addEventListener("pagehide", () => {
    if (resultsWin && !resultsWin.closed) { try { resultsWin.close(); } catch { /* ignore */ } }
  });

  // Drag the right edge of a column header to change the column width.
  document.addEventListener("mousedown", (e) => {
    const handle = e.target.closest(".col-resizer");
    if (!handle) return;
    if (startColumnDrag(handle, e)) e.preventDefault();
  });
  // Double-click a column edge to reset all column widths to fit the content.
  document.addEventListener("dblclick", (e) => {
    const handle = e.target.closest(".col-resizer");
    const th = handle && handle.closest("th");
    const table = th && th.closest("table.data");
    if (!table) return;
    e.preventDefault();
    const scope = table.closest("#liveScanDlg, #liveScanBody") ? "live" : "main";
    resetColumnWidths(scope);
    showToast("Column widths reset.", "ok");
  });
  document.addEventListener("mousemove", moveColumnDrag);
  document.addEventListener("mouseup", endColumnDrag);
  window.addEventListener("blur", endColumnDrag);

  // Click a column header in All files or in a duplicate group table to sort by that column.
  document.addEventListener("click", (e) => {
    const th = e.target.closest("th[data-sort]");
    if (!th || e.target.closest("input, button, a, .col-resizer")) return;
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
  $("#colMenu").addEventListener("click", (e) => {
    if (!e.target.closest("[data-col-reset]") || !colMenuScope) return;
    const scope = colMenuScope;
    closeColumnMenu();
    resetColumnWidths(scope);
    showToast("Column widths reset.", "ok");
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

  // Press / to jump to the search box of the open tab.
  document.addEventListener("keydown", (e) => {
    if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
    if (document.querySelector("dialog[open]")) return;
    const active = document.querySelector(".tab.active");
    const tab = active && active.dataset.tab;
    const sel = tab === "near" ? "#nearSearch" : tab === "files" ? "#fileSearch" : tab === "groups" ? "#groupSearch" : "";
    const box = sel ? $(sel) : null;
    if (!box) return;
    e.preventDefault();
    box.focus();
  });

  // Time log
  $("#btnTimelog").addEventListener("click", openTimelog);
  $("#btnSelfCheck").addEventListener("click", openSelfCheck);
  $("#btnRunSelfCheck").addEventListener("click", loadSelfCheck);
  $("#btnRepairShortcuts").addEventListener("click", repairShortcuts);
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
  $$(".btn-corrupt-scan").forEach((b) => b.addEventListener("click", runCorruptScan));
  $("#btnCorruptQuarantine").addEventListener("click", () => removeCorruptSelected("quarantine"));
  $("#btnCorruptRecycle").addEventListener("click", () => removeCorruptSelected("recycle"));
  $("#btnCorruptDelete").addEventListener("click", () => removeCorruptSelected("delete"));
  $("#corruptWrap").addEventListener("change", (e) => {
    const t = e.target;
    if (t.id === "chkAllCorrupt") {
      for (const f of state.corruptFiles) {
        const id = corruptFileId(f);
        if (t.checked) state.corruptChecked.add(id);
        else state.corruptChecked.delete(id);
      }
      renderCorruptList();
      return;
    }
    if (t.classList.contains("corrupt-check")) {
      if (t.checked) state.corruptChecked.add(t.dataset.id);
      else state.corruptChecked.delete(t.dataset.id);
      renderCorruptList();
    }
  });
  $("#corruptWrap").addEventListener("click", (e) => {
    if (e.target.closest("input,button,a")) return;
    const row = e.target.closest("tr[data-id]");
    if (!row) return;
    const id = row.dataset.id;
    if (state.corruptChecked.has(id)) state.corruptChecked.delete(id);
    else state.corruptChecked.add(id);
    renderCorruptList();
  });
  $("#btnStop").addEventListener("click", stopScan);

  // Quarantine manager
  $("#btnQuarantine").addEventListener("click", openQuarantineManager);
  $("#btnQuarantineList").addEventListener("click", loadQuarantineList);
  $("#btnQuarantineBrowse").addEventListener("click", () => {
    openBrowser("Choose quarantine folder", $("#quarantinePath").value.trim(), (p) => {
      $("#quarantinePath").value = p;
      renderQuarantineSuggest();
      loadQuarantineList();
    });
  });
  $("#btnQuarantineRestore").addEventListener("click", () => openQuarantineConfirm("restore"));
  $("#btnQuarantineDelete").addEventListener("click", () => openQuarantineConfirm("delete"));
  $("#btnQuarantineClean").addEventListener("click", () => runQuarantineClean(true));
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

  // Recycle Bin list and action history
  $("#btnRecycleBin").addEventListener("click", openRecycleBin);
  $("#btnRecycleRefresh").addEventListener("click", loadRecycleList);
  $("#btnRecycleRestore").addEventListener("click", () => runRecycleAction("restore"));
  $("#btnRecycleForget").addEventListener("click", () => runRecycleAction("forget"));
  $("#recycleTableWrap").addEventListener("change", (e) => {
    const t = e.target;
    if (t.id === "chkAllRecycle") {
      recycleChecked = new Set(t.checked ? recycleItems.map((f) => f.path) : []);
      $$(".r-check", $("#recycleTableWrap")).forEach((cb) => { cb.checked = t.checked; });
    } else if (t.classList.contains("r-check")) {
      if (t.checked) recycleChecked.add(t.dataset.rp);
      else recycleChecked.delete(t.dataset.rp);
      const all = $("#chkAllRecycle");
      if (all) {
        all.checked = recycleItems.length > 0 && recycleChecked.size === recycleItems.length;
        all.indeterminate = recycleChecked.size > 0 && recycleChecked.size < recycleItems.length;
      }
    }
    updateRecycleButtons();
  });
  $("#recycleDlg").addEventListener("close", () => { recycleChecked = new Set(); });
  $("#btnHistory").addEventListener("click", openHistory);
  $("#btnHistoryRefresh").addEventListener("click", loadHistory);
  $("#historyTableWrap").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-undo-time]");
    if (b) previewUndoAt(b.dataset.undoTime);
  });
  $("#quarantineSuggest").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-qfolder]");
    if (!b) return;
    $("#quarantinePath").value = b.dataset.qfolder;
    renderQuarantineSuggest();
    loadQuarantineList();
  });

  // Undo
  $("#btnUndo").addEventListener("click", openUndo);
  $("#undoDlg").addEventListener("close", () => { undoAtTime = null; });
  $("#undoGo").addEventListener("click", runUndo);
  $("#undoExport").addEventListener("click", openUndoExport);
  $("#undoExportGo").addEventListener("click", runUndoExport);
  $("#undoExportFolder").addEventListener("input", updateUndoExportHint);
  $("#undoExportName").addEventListener("input", updateUndoExportHint);
  $("#btnBrowseUndoExport").addEventListener("click", () => {
    openBrowser("Choose folder for the undo list", $("#undoExportFolder").value.trim() || state.folders[0] || "", (p) => {
      $("#undoExportFolder").value = p;
      updateUndoExportHint();
    });
  });
  $("#btnUndoLoad").addEventListener("click", openUndoLoadBrowser);
  $("#btnUndoLoad2").addEventListener("click", openUndoLoadBrowser);
  $("#undoLoadGo").addEventListener("click", runUndoLoad);
  $("#undoLoadDlg").addEventListener("close", () => { $("#undoLoadBody").dataset.file = ""; });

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
  const tablist = $(".tabs");
  if (tablist) {
    tablist.addEventListener("keydown", (e) => {
      const tabs = $$(".tab", tablist);
      const i = tabs.indexOf(document.activeElement);
      if (i < 0) return;
      let next = -1;
      if (e.key === "ArrowRight") next = (i + 1) % tabs.length;
      else if (e.key === "ArrowLeft") next = (i - 1 + tabs.length) % tabs.length;
      else if (e.key === "Home") next = 0;
      else if (e.key === "End") next = tabs.length - 1;
      if (next < 0) return;
      e.preventDefault();
      switchTab(tabs[next].dataset.tab);
      tabs[next].focus();
    });
  }

  // Groups
  $("#groupSearch").addEventListener("input", renderGroupList);
  $("#groupFolderFilter").addEventListener("input", renderGroupList);
  $("#groupSizeFilter").addEventListener("change", renderGroupList);
  if ($("#chkCrossFolder")) $("#chkCrossFolder").addEventListener("change", renderGroupList);
  $("#btnCompareFolders").addEventListener("click", openCompareFolders);
  $("#btnFolderBreakdown").addEventListener("click", openFolderBreakdown);
  $("#btnCmpFoldersRun").addEventListener("click", renderCompareFolders);
  $("#chkCmpShowSame").addEventListener("change", renderCompareFolders);
  $("#cmpFolderA").addEventListener("change", () => {
    const a = $("#cmpFolderA"), b = $("#cmpFolderB");
    if (a.value === b.value) {
      const other = [...b.options].find((o) => o.value !== a.value);
      if (other) b.value = other.value;
    }
  });
  $("#btnSimilarPhotos").addEventListener("click", openSimilarPhotos);
  $("#similarPhotosDlg").addEventListener("close", () => { similarRun++; });
  $("#similarPhotosBody").addEventListener("change", (e) => {
    const cb = e.target.closest("[data-sim-check]");
    if (!cb) return;
    if (cb.checked) similarChecked.add(cb.dataset.simCheck);
    else similarChecked.delete(cb.dataset.simCheck);
    updateSimilarButtons();
  });
  $("#btnSimilarRemove").addEventListener("click", () => {
    if (!similarChecked.size) return;
    const paths = [...similarChecked];
    $("#similarPhotosDlg").close();
    removePaths(paths, state.removeMode);
  });
  $("#btnScanWarnCancel").addEventListener("click", () => { pendingScanRisky = []; $("#scanWarnDlg").close(); });
  $("#btnScanWarnGo").addEventListener("click", () => { pendingScanRisky = []; $("#scanWarnDlg").close(); runScanNow(); });
  // Sort the duplicate groups and the near-identical groups by extension, date or size.
  for (const pre of ["group", "near"]) {
    const by = $("#" + pre + "SortBy"), dir = $("#" + pre + "SortDir");
    if (by) by.addEventListener("change", () => {
      const key = sortKeyOf(by);
      state.listSort = { key, dir: key ? GROUP_SORT_DEFAULT_DIR[key] : -1 };
      syncGroupSortControls();
      renderGroupList();
      renderNearList();
    });
    if (dir) dir.addEventListener("click", () => {
      if (!state.listSort.key) return;
      state.listSort.dir = -state.listSort.dir;
      syncGroupSortControls();
      renderGroupList();
      renderNearList();
    });
  }
  // Sort the groups in the live results inside the app (when the browser blocks the window).
  const liveBy = $("#liveSortBy"), liveDir = $("#liveSortDir");
  if (liveBy) liveBy.addEventListener("change", () => {
    const key = sortKeyOf(liveBy);
    state.liveListSort = { key, dir: key ? GROUP_SORT_DEFAULT_DIR[key] : -1 };
    renderLiveScan();
    broadcastLiveMeta();
  });
  if (liveDir) liveDir.addEventListener("click", () => {
    if (!state.liveListSort.key) return;
    state.liveListSort.dir = -state.liveListSort.dir;
    renderLiveScan();
    broadcastLiveMeta();
  });

  // Drag column headers to change the column order. The order is saved.
  let dragColKey = null;
  document.addEventListener("dragstart", (e) => {
    if (e.target && e.target.closest && e.target.closest(".col-resizer")) { e.preventDefault(); return; }
    const th = e.target && e.target.closest ? e.target.closest("th[data-col-key][draggable='true']") : null;
    if (!th) return;
    dragColKey = th.dataset.colKey;
    try { if (e.dataTransfer) { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", dragColKey); } } catch { /* ignore */ }
  });
  document.addEventListener("dragover", (e) => {
    if (!dragColKey) return;
    const th = e.target && e.target.closest ? e.target.closest("th[data-col-key][draggable='true']") : null;
    if (th && th.dataset.colKey !== dragColKey) e.preventDefault();
  });
  document.addEventListener("drop", (e) => {
    if (!dragColKey) return;
    const th = e.target && e.target.closest ? e.target.closest("th[data-col-key][draggable='true']") : null;
    if (!th) return;
    e.preventDefault();
    const from = dragColKey;
    dragColKey = null;
    if (th.dataset.colKey === from) return;
    moveColumnOrder(from, th.dataset.colKey);
    savePrefs();
    renderAll();
  });
  document.addEventListener("dragend", () => { dragColKey = null; });

  $("#summaryBody").addEventListener("click", (e) => {
    if (e.target.closest("#summaryQuarantine")) {
      quarantineSummaryCorrupt();
      return;
    }
    if (!e.target.closest("#summaryScanNow")) return;
    if (state.scanning) { showToast("A scan is already running.", "warn"); return; }
    const folders = lastSummaryFolders.slice();
    if (!folders.length) { showToast("This summary has no folders.", "warn"); return; }
    $("#summaryDlg").close();
    state.folders = folders;
    savePrefs();
    renderFolders();
    renderMergeSources();
    renderSortPanel();
    startScan();
  });

  $("#reportShowSkipped").addEventListener("click", () => {
    const ids = new Set();
    let missing = 0;
    for (const x of lastReportSkipped || []) {
      const f = state.fileMap.get(x.from);
      if (f) ids.add(f.id); else missing++;
    }
    state.checked = ids;
    $("#reportDlg").close();
    const tab = document.querySelector('[data-tab="files"]');
    if (tab) tab.click();
    renderAll();
    showToast(missing ? `Ticked ${ids.size} skipped duplicates in All files. ${missing} are not in the current scan.` : `Ticked ${ids.size} skipped duplicates in All files. Review them, then remove or delete.`, ids.size ? "ok" : "warn");
  });
  $("#groupList").addEventListener("click", (e) => {
    const item = e.target.closest("[data-group]");
    if (!item) return;
    state.selectedGroupId = item.dataset.group;
    renderGroupList();
    renderGroupDetail();
  });
  $("#groupList").addEventListener("keydown", (e) => {
    const item = e.target.closest("[data-group]");
    if (!item) return;
    let next = null;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const items = $$("[data-group]", $("#groupList"));
      next = items[items.indexOf(item) + (e.key === "ArrowDown" ? 1 : -1)] || null;
    } else if (e.key === "Enter" || e.key === " ") {
      next = item;
    }
    if (!next && !(e.key === "Enter" || e.key === " ")) return;
    e.preventDefault();
    state.selectedGroupId = (next || item).dataset.group;
    renderGroupList();
    renderGroupDetail();
    const again = $$("[data-group]", $("#groupList")).find((el) => el.dataset.group === state.selectedGroupId);
    if (again) again.focus();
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
  $("#nearList").addEventListener("keydown", (e) => {
    const item = e.target.closest("[data-near]");
    if (!item) return;
    let next = null;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const items = $$("[data-near]", $("#nearList"));
      next = items[items.indexOf(item) + (e.key === "ArrowDown" ? 1 : -1)] || null;
    } else if (e.key === "Enter" || e.key === " ") {
      next = item;
    }
    if (!next && !(e.key === "Enter" || e.key === " ")) return;
    e.preventDefault();
    state.selectedNearId = (next || item).dataset.near;
    renderNearList();
    renderNearDetail();
    const again = $$("[data-near]", $("#nearList")).find((el) => el.dataset.near === state.selectedNearId);
    if (again) again.focus();
  });
  $("#keepRule").addEventListener("change", (e) => {
    state.keepRule = e.target.value;
    savePrefs();
    renderKeepTarget();
    computeKeepers(true);
    renderGroupList();
    renderGroupDetail();
    renderTypeRulesButton();
    const needTarget = state.keepRule === "prefer-folder" ? " Choose the folder below." : state.keepRule === "prefer-drive" ? " Choose the drive below." : "";
    showToast("Main rule: " + keepRuleFullLabel(state.keepRule) + ". It applies to every type that has no rule of its own." + needTarget, "ok");
  });
  $("#keepFolder").addEventListener("input", (e) => {
    state.keepFolder = e.target.value.slice(0, 1000);
    savePrefs();
    computeKeepers(true);
    renderGroupList();
    renderGroupDetail();
    updateKeepTargetHint();
  });
  $("#keepFolderBrowse").addEventListener("click", () => {
    openBrowser("Choose the folder to keep", state.keepFolder || state.folders[0] || "", (p) => {
      state.keepFolder = p;
      const input = $("#keepFolder");
      if (input) input.value = p;
      savePrefs();
      computeKeepers(true);
      renderGroupList();
      renderGroupDetail();
      updateKeepTargetHint();
    });
  });
  $("#keepDrive").addEventListener("change", (e) => {
    state.keepDrive = normalizeDrive(e.target.value);
    savePrefs();
    computeKeepers(true);
    renderGroupList();
    renderGroupDetail();
    updateKeepTargetHint();
  });
  $("#btnTypeRules").addEventListener("click", openTypeRulesDialog);
  $("#btnRemoveAllExtras").addEventListener("click", openRemoveAllExtras);
  $("#typeRulesSave").addEventListener("click", saveTypeRules);

  // All files table
  $("#fileSearch").addEventListener("input", renderFilesTable);
  $("#fileTypeFilter").addEventListener("change", renderFilesTable);
  $("#fileResFilter").addEventListener("change", renderFilesTable);
  $("#fileSizeFilter").addEventListener("change", renderFilesTable);
  if ($("#scanSize")) $("#scanSize").addEventListener("change", (e) => {
    state.scanSize = e.target.value || "";
    savePrefs();
  });
  if ($("#scanExt")) $("#scanExt").addEventListener("change", (e) => {
    state.scanExt = (e.target.value || "").trim();
    savePrefs();
  });
  // Keyboard use in tick tables: arrows move between rows, Space ticks a row, Tab moves on.
  setupRowKeys("#filesTableWrap");
  setupRowKeys("#groupDetail");
  setupRowKeys("#corruptWrap");
  setupRowKeys("#quarantineTableWrap");
  setupRowKeys("#recycleTableWrap");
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
  $("#sortBy").addEventListener("change", (e) => {
    const v = e.target.value;
    state.sortBy = ["type", "ext", "date", "size"].includes(v) ? v : "type";
    savePrefs();
    renderSortPanel();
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
    if (e.target.id === "moveDirBrowse") {
      openBrowser("Choose folder to move the files to", ($("#moveDirInput") ? $("#moveDirInput").value : "").trim(), (p) => {
        const inp = $("#moveDirInput");
        if (inp) inp.value = p;
        state.moveDir = p;
        savePrefs();
      });
    }
  });
  // Safety: removing every copy of a group.
  $("#btnLastCopyCancel").addEventListener("click", () => {
    pendingLastCopy = null;
    $("#lastCopyDlg").close();
    showToast("Nothing removed. One copy is kept in each group.", "ok");
  });
  $("#btnLastCopyGo").addEventListener("click", () => {
    const p = pendingLastCopy;
    pendingLastCopy = null;
    $("#lastCopyDlg").close();
    if (p) removePaths(p.paths, p.preferredMode, { ...(p.opts || {}), allowLastCopy: true });
  });

  // Files that changed after the scan.
  $("#btnChangedGo").addEventListener("click", async () => {
    const p = pendingChanged;
    pendingChanged = null;
    $("#changedDlg").close();
    if (p) await performRemove(p.mode, p.quarantineDir, p.moveDir, true);
  });
  $("#btnChangedScan").addEventListener("click", () => {
    pendingChanged = null;
    pendingRemove = null;
    $("#changedDlg").close();
    $("#confirmDlg").close();
    startScan();
  });

  // Duplicate folders and empty files.
  $("#btnDupFolders").addEventListener("click", openDupFolders);
  $("#dupFoldersBody").addEventListener("change", (e) => {
    const cb = e.target.closest('input[name^="dupKeep_"]');
    if (!cb) return;
    const group = cb.closest("[data-dup-group]");
    if (group) dupFolderKeep.set(group.dataset.dupGroup, cb.value);
  });
  $("#dupFoldersBody").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-remove-dup]");
    if (!btn) return;
    const g = dupFolderGroups.find((x) => x.id === btn.dataset.removeDup);
    if (!g) return;
    const keep = dupFolderKeep.get(g.id) || g.folders[0].folder;
    const others = g.folders.filter((x) => x.folder !== keep);
    const ids = others.flatMap((x) => x.list.map((f) => f.id));
    const bytes = others.reduce((a, x) => a + x.list.reduce((s, f) => s + f.size, 0), 0);
    $("#dupFoldersDlg").close();
    removePaths(ids, state.removeMode, {
      title: `Remove ${plural(others.length, "other folder", "other folders")}?`,
      note: `This removes all files in the other folders (${plural(ids.length, "file", "files")}, ${esc(fmtSize(bytes))}). The folder marked <b>Keep</b> stays: <b>${esc(keep)}</b>. Nothing changes until you confirm below.`,
    });
  });
  $("#btnEmptyFiles").addEventListener("click", openEmptyFiles);
  $("#emptyFilesBody").addEventListener("change", (e) => {
    if (e.target.id === "chkAllEmpty") {
      for (const cb of $$(".empty-tick", $("#emptyFilesBody"))) cb.checked = e.target.checked;
    }
  });
  $("#btnEmptyRemove").addEventListener("click", () => {
    const ids = $$(".empty-tick", $("#emptyFilesBody")).filter((cb) => cb.checked).map((cb) => cb.value);
    if (!ids.length) { showToast("Tick at least one empty file.", "warn"); return; }
    $("#emptyFilesDlg").close();
    removePaths(ids, state.removeMode, { title: `Remove ${plural(ids.length, "empty file", "empty files")}?` });
  });

  // Theme switch.
  $("#btnTheme").addEventListener("click", () => {
    state.theme = state.theme === "light" ? "dark" : "light";
    savePrefs();
    applyTheme();
  });

  // Safety checkbox and scan disk use.
  $("#chkKeepOne").addEventListener("change", (e) => {
    state.keepOneCopy = e.target.checked;
    savePrefs();
  });
  $("#scanWorkers").addEventListener("change", async (e) => {
    const n = Number(e.target.value) || 0;
    try {
      const res = await fetch("/api/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ scanWorkers: n }) });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || "Could not save the setting.");
      showToast(n ? `Scans read ${n} file${n === 1 ? "" : "s"} at the same time.` : "Scans choose how many files to read at the same time (up to 8).", "ok");
    } catch (err) {
      showToast(errText(err), "err");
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
    const frow = e.target.closest("[data-pick-file]");
    if (frow) {
      browserPickedFile = frow.dataset.pickFile;
      $$("[data-pick-file]", $("#browserDirs")).forEach((r) => r.classList.toggle("picked", r === frow));
      $("#browserPick").disabled = !browserPickedFile;
      return;
    }
    const row = e.target.closest("[data-goto]");
    if (row) { browserPickedFile = ""; browseTo(row.dataset.goto); }
  });
  $("#browserDirs").addEventListener("dblclick", (e) => {
    const frow = e.target.closest("[data-pick-file]");
    if (!frow) return;
    const cb = browserPick;
    browserPick = null;
    $("#browserDlg").close();
    if (cb) cb(frow.dataset.pickFile);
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
    const picked = browserMode === "file" ? browserPickedFile : browserCwd;
    if (!picked) return;
    const cb = browserPick;
    browserPick = null;
    $("#browserDlg").close();
    if (cb) cb(picked);
  });
  $("#browserDlg").addEventListener("close", () => { browserPick = null; browserPickedFile = ""; browserMode = "folder"; });
}

// Keep the server in step with this open window, so the server stops when the
// window closes. The server acts on this only when it opened the window itself
// (.exe or --open).
//  - One long connection to /api/window. If it drops while the page is still
//    open, the page connects again.
//  - A beat every 3 seconds (a dropped connection does not stop the server
//    while the window is open).
//  - On pagehide, a short message that this window is closing.
function watchAppWindow() {
  const id = (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : String(Date.now()) + "-" + Math.random().toString(36).slice(2);
  let stopped = false;
  let beatBusy = false;
  let connecting = false;
  let retryTimer = null;

  const connect = () => {
    if (stopped || connecting) return;
    connecting = true;
    fetch("/api/window").then((res) => {
      connecting = false;
      if (!res.ok || !res.body) return scheduleConnect();
      beat();
      const reader = res.body.getReader();
      const pump = () => reader.read().then(({ done }) => {
        if (done) scheduleConnect();
        else pump();
      }).catch(scheduleConnect);
      pump();
    }).catch(() => { connecting = false; scheduleConnect(); });
  };

  const scheduleConnect = () => {
    if (stopped) return;
    clearTimeout(retryTimer);
    retryTimer = setTimeout(connect, 1500);
  };

  const beat = () => {
    if (stopped || beatBusy) return;
    beatBusy = true;
    fetch("/api/window-beat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    }).catch(() => {}).finally(() => { beatBusy = false; });
  };

  const wake = () => { beat(); connect(); };
  beat();
  setInterval(beat, 3000);
  // A hidden tab or a sleeping computer can stop timers. Send a beat and
  // connect again as soon as the page is visible or the computer wakes up.
  document.addEventListener("visibilitychange", () => { if (!document.hidden) wake(); });
  window.addEventListener("focus", beat);
  window.addEventListener("pageshow", wake);
  window.addEventListener("online", wake);
  window.addEventListener("dupfinder-server-up", wake);
  window.addEventListener("pagehide", () => {
    stopped = true;
    clearTimeout(retryTimer);
    try { navigator.sendBeacon("/api/window-closed", new Blob([JSON.stringify({ id })], { type: "application/json" })); } catch { /* ignore */ }
  });
  connect();
}

// Does this app run on Windows, where files can go to the Recycle Bin?
async function loadPlatformInfo() {
  try {
    const r = await fetch("/api/ping");
    const data = await r.json();
    state.recycleBin = !!data.recycleBin;
    state.systemDrives = Array.isArray(data.drives) ? data.drives : [];
    if (state.keepRule === "prefer-drive") renderKeepTarget();
    updateCorruptButtons();
  } catch { /* keep the Recycle Bin option off */ }
}

// Dark mode (default) or light mode. The separate results window reads the same key.
function applyTheme() {
  const theme = state.theme === "light" ? "light" : "dark";
  document.documentElement.dataset.theme = theme;
  try { localStorage.setItem("dupfinder-theme", theme); } catch { /* ignore */ }
  const btn = $("#btnTheme");
  if (btn) {
    btn.textContent = theme === "light" ? "Dark mode" : "Light mode";
    btn.title = theme === "light" ? "Switch to dark mode" : "Switch to light mode";
    btn.setAttribute("aria-pressed", theme === "light" ? "true" : "false");
  }
}

function init() {
  loadPrefs();
  applyTheme();
  loadPlatformInfo();
  loadBgSettings();
  if ($("#chkKeepOne")) $("#chkKeepOne").checked = state.keepOneCopy !== false;
  watchAppWindow();
  loadSavedScan();
  $("#chkSubfolders").checked = state.includeSubfolders;
  $$("#typeChips input[data-cat]").forEach((cb) => { cb.checked = !!state.types[cb.dataset.cat]; });
  $("#keepRule").value = state.keepRule;
  renderKeepTarget();
  renderTypeRulesButton();
  $("#mergeTarget").value = state.mergeTarget;
  $("#sortTarget").value = state.sortTarget;
  $("#exportFolder").value = state.exportFolder;
  $("#exportName").value = state.exportName;
  $$("#sortTypes input[data-cat]").forEach((cb) => { cb.checked = !!state.sortTypes[cb.dataset.cat]; });
  enableDialogDrag();
  bindEvents();
  bindDropTarget();
  renderFolders();
  renderProfiles();
  renderRecent();
  renderSchedules();
  loadScheduledRuns();
  startScheduleTimer();
  renderExcludeSummary();
  renderMergeSources();
  renderSortPanel();
  syncGroupSortControls();
  syncLiveSortControls();
  loadStartFolders();
  // Settings saved next to the app win over the settings in this browser.
  loadServerPrefs();
}

init();
