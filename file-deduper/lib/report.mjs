// Builds the export report: CSV (for Excel) or HTML (to read in a browser).
// No dependencies. All text from file names and paths is escaped.

import fs from "node:fs";
import path from "node:path";

function csvCell(v) {
  const s = v === undefined || v === null ? "" : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function esc(s) {
  return String(s === undefined || s === null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function fmtSize(bytes) {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const v = bytes / Math.pow(1024, i);
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(v >= 10 ? 1 : 2)} ${units[i]}`;
}

function fmtDate(ms) {
  if (!ms) return "";
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function codecText(f) {
  const info = f.info || {};
  return [info.videoCodec, info.audioCodec].filter(Boolean).join(" / ");
}

function resolutionText(f) {
  const info = f.info || {};
  if (!info.width || !info.height) return "";
  return `${info.width} \u00d7 ${info.height}${f.resolution ? ` (${f.resolution})` : ""}`;
}

function bitrateText(f) {
  const info = f.info || {};
  return info.bitrateKbps ? `${info.bitrateKbps} kbps` : "";
}

const CSV_HEADER = [
  "Section", "Group", "Keep", "File name", "Size (bytes)", "Size", "Type", "Length", "Quality",
  "Resolution", "Codec", "Bitrate", "Date created", "Date modified", "Folder path", "Full path", "Note",
];

function fileCells(f, section, group, keep, note) {
  return [
    section, group, keep, f.name, f.size, f.sizeText || fmtSize(f.size), f.type, f.duration || "",
    f.quality || "", resolutionText(f), codecText(f), bitrateText(f), fmtDate(f.created), fmtDate(f.modified),
    f.folder, f.path, note || "",
  ];
}

/** CSV report. Starts with a byte order mark so Excel reads UTF-8 correctly. */
export function buildCsvReport(data) {
  const fileMap = new Map((data.files || []).map((f) => [f.id, f]));
  const inc = data.include || {};
  const rows = [];
  const s = data.summary || {};
  if (inc.summary !== false) {
    const add = (label, value) => rows.push(["Summary", "", "", label, "", "", "", "", "", "", "", "", "", "", "", "", value]);
    add("Generated", data.generatedAt || "");
    add("Scan started", s.scanStartedAt || "");
    add("Scan finished", s.scanFinishedAt || "");
    add("Scan time", s.scanTime || "");
    add("Folders scanned", (s.folders || []).join("; "));
    add("Include subfolders", s.includeSubfolders === false ? "no" : "yes");
    add("Files scanned", s.files || 0);
    add("Duplicate groups", s.groups || 0);
    add("Near-identical groups", s.nearGroups || 0);
    add("Extra copies you can remove", s.extraCopies || 0);
    add("Space you can free", fmtSize(s.wastedBytes || 0));
  }
  if (inc.groups !== false) {
    (data.groups || []).forEach((g, gi) => {
      for (const p of g.paths || []) {
        const f = fileMap.get(p);
        if (!f) continue;
        rows.push(fileCells(f, "Duplicate group", gi + 1, p === g.keeper ? "yes" : "no", "Exact copy (same bytes)"));
      }
    });
  }
  if (inc.near !== false) {
    (data.nearGroups || []).forEach((g, gi) => {
      for (const p of g.paths || []) {
        const f = fileMap.get(p);
        if (!f) continue;
        rows.push(fileCells(f, "Near-identical group", gi + 1, p === g.keeper ? "yes" : "no", `Not exact copy. Same length (${g.duration || ""}), different quality or size`));
      }
    });
  }
  if (inc.files !== false) {
    for (const f of data.files || []) rows.push(fileCells(f, "All files", "", "", ""));
  }
  const lines = [CSV_HEADER, ...rows].map((r) => r.map(csvCell).join(","));
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}

function htmlFileTable(files, keeperOf) {
  if (!files.length) return `<p class="muted">No files.</p>`;
  return `<div class="scroll"><table>
    <thead><tr><th>Keep</th><th>File name</th><th>Size</th><th>Type</th><th>Length</th><th>Quality</th><th>Resolution</th><th>Codec</th><th>Bitrate</th><th>Date created</th><th>Date modified</th><th>Folder path</th></tr></thead>
    <tbody>${files.map((f) => `<tr class="${keeperOf && keeperOf(f) ? "keep" : ""}">
      <td>${keeperOf && keeperOf(f) ? "KEEP" : ""}</td>
      <td>${esc(f.name)}</td><td class="num">${esc(f.sizeText || fmtSize(f.size))}</td><td>${esc(f.type)}</td>
      <td class="num">${esc(f.duration || "\u2014")}</td><td>${esc(f.quality || "\u2014")}</td>
      <td class="num">${esc(resolutionText(f) || "\u2014")}</td><td>${esc(codecText(f) || "\u2014")}</td>
      <td class="num">${esc(bitrateText(f) || "\u2014")}</td>
      <td class="num">${esc(fmtDate(f.created) || "\u2014")}</td><td class="num">${esc(fmtDate(f.modified) || "\u2014")}</td>
      <td class="path">${esc(f.folder)}</td>
    </tr>`).join("")}</tbody>
  </table></div>`;
}

/** HTML report: one file that opens in any browser. */
export function buildHtmlReport(data) {
  const fileMap = new Map((data.files || []).map((f) => [f.id, f]));
  const inc = data.include || {};
  const s = data.summary || {};
  const parts = [];
  parts.push(`<h1>Duplicate File Finder report</h1>
  <p class="muted">Generated: ${esc(data.generatedAt || "")}${s.scanStartedAt ? `<br>Scan started: ${esc(s.scanStartedAt)}` : ""}${s.scanFinishedAt ? `<br>Scan finished: ${esc(s.scanFinishedAt)}` : ""}${s.scanTime ? `<br>Scan time: ${esc(s.scanTime)}` : ""}<br>Folders scanned: ${esc((s.folders || []).join("; ") || "\u2014")}${s.includeSubfolders === false ? " (subfolders not included)" : ""}</p>`);
  if (inc.summary !== false) {
    parts.push(`<div class="tiles">
      <div class="tile"><div class="v">${esc(s.files || 0)}</div><div class="l">Files scanned</div></div>
      <div class="tile"><div class="v">${esc(s.groups || 0)}</div><div class="l">Duplicate groups</div></div>
      <div class="tile"><div class="v">${esc(s.nearGroups || 0)}</div><div class="l">Near-identical groups</div></div>
      <div class="tile"><div class="v">${esc(s.extraCopies || 0)}</div><div class="l">Extra copies you can remove</div></div>
      <div class="tile"><div class="v">${esc(fmtSize(s.wastedBytes || 0))}</div><div class="l">Space you can free</div></div>
    </div>`);
  }
  if (inc.groups !== false) {
    parts.push(`<h2>Duplicate groups (exact copies)</h2>`);
    const groups = data.groups || [];
    if (!groups.length) parts.push(`<p class="muted">No duplicate files found.</p>`);
    groups.forEach((g, gi) => {
      const files = (g.paths || []).map((p) => fileMap.get(p)).filter(Boolean);
      if (!files.length) return;
      const keeper = g.keeper;
      parts.push(`<h3>Group ${gi + 1}: ${esc((fileMap.get(keeper) || files[0]).name)} <span class="muted">(${files.length} identical copies)</span></h3>
        ${htmlFileTable(files, (f) => f.id === keeper)}`);
    });
  }
  if (inc.near !== false) {
    parts.push(`<h2>Near-identical groups (same length, different quality)</h2>
      <p class="muted">Not exact copies. Equal length can also be a coincidence. Check with Compare before you remove a version.</p>`);
    const groups = data.nearGroups || [];
    if (!groups.length) parts.push(`<p class="muted">No near-identical files found.</p>`);
    groups.forEach((g, gi) => {
      const files = (g.paths || []).map((p) => fileMap.get(p)).filter(Boolean);
      if (!files.length) return;
      const keeper = g.keeper;
      parts.push(`<h3>Group ${gi + 1}: ${esc((fileMap.get(keeper) || files[0]).name)} <span class="muted">(${files.length} versions, length ${esc(g.duration || "")})</span></h3>
        ${htmlFileTable(files, (f) => f.id === keeper)}`);
    });
  }
  if (inc.files !== false) {
    parts.push(`<h2>All files (${(data.files || []).length})</h2>${htmlFileTable(data.files || [], null)}`);
  }
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Duplicate File Finder report</title>
<style>
  body { font-family: "Segoe UI", system-ui, sans-serif; color: #1f2430; margin: 24px; background: #f6f7fb; }
  h1 { font-size: 22px; margin: 0 0 6px; } h2 { font-size: 17px; margin: 26px 0 8px; } h3 { font-size: 14px; margin: 16px 0 6px; }
  .muted { color: #667085; font-size: 13px; }
  .tiles { display: flex; flex-wrap: wrap; gap: 10px; margin: 14px 0; }
  .tile { background: #fff; border: 1px solid #e3e6ef; border-radius: 10px; padding: 10px 14px; min-width: 130px; }
  .tile .v { font-size: 20px; font-weight: 700; } .tile .l { font-size: 12px; color: #667085; }
  .scroll { overflow-x: auto; background: #fff; border: 1px solid #e3e6ef; border-radius: 10px; }
  table { border-collapse: collapse; width: 100%; font-size: 12.5px; }
  th, td { padding: 6px 9px; border-bottom: 1px solid #eef0f5; text-align: left; vertical-align: top; }
  th { background: #f7f8fc; font-weight: 600; white-space: nowrap; }
  td.num { white-space: nowrap; } td.path { color: #667085; font-size: 12px; word-break: break-all; }
  tr.keep td { background: #f0fbf4; }
  @media print { body { background: #fff; margin: 0; } .scroll { overflow: visible; } }
</style></head><body>
${parts.join("\n")}
</body></html>
`;
}

/** Write the report into a folder. Returns { path, bytes, format }. */
export function writeReport(data) {
  const format = data.format === "csv" ? "csv" : "html";
  const folder = String(data.folder || "").trim();
  if (!folder) throw new Error("Choose a folder for the report.");
  const dir = path.resolve(folder);
  fs.mkdirSync(dir, { recursive: true });
  let base = String(data.name || "").trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/[. ]+$/g, "");
  if (!base) {
    const d = new Date();
    const p = (n) => String(n).padStart(2, "0");
    base = `duplicate-report-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  }
  base = base.replace(/\.(csv|html?)$/i, "");
  const ext = format === "csv" ? ".csv" : ".html";
  let file = path.join(dir, base + ext);
  let i = 1;
  while (fs.existsSync(file)) { file = path.join(dir, `${base} (${i})${ext}`); i++; }
  const payload = { ...data, generatedAt: data.generatedAt || new Date().toLocaleString() };
  const text = format === "csv" ? buildCsvReport(payload) : buildHtmlReport(payload);
  fs.writeFileSync(file, text, "utf8");
  return { path: file, bytes: Buffer.byteLength(text, "utf8"), format };
}
