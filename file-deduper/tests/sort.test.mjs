// Sort files into folders: by file type, by file extension, by date modified and by size.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { mergeFolders, sortFolderName, SORT_METHODS, SIZE_FOLDERS } from "../lib/actions.mjs";

function makeTree() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "df-test-sort-"));
  const src = path.join(root, "src");
  fs.mkdirSync(src, { recursive: true });
  const put = (name, size, when) => {
    const p = path.join(src, name);
    // Give each file its own bytes so none counts as an exact copy of another.
    const buf = Buffer.alloc(size, 0);
    buf.write(name, 0, "utf8");
    fs.writeFileSync(p, buf);
    if (when) {
      const d = new Date(when);
      fs.utimesSync(p, d, d);
    }
    return p;
  };
  put("photo.JPG", 1000, "2023-06-01T12:00:00Z");
  put("notes.txt", 2 * 1048576, "2024-03-15T12:00:00Z");
  put("clip.mp4", 11 * 1048576, "2025-01-20T12:00:00Z");
  put("README", 500, "2022-09-09T12:00:00Z");
  return { root, src, logFile: path.join(root, "action-log.csv") };
}

test("sortFolderName picks the right folder for each method", () => {
  assert.deepEqual(SORT_METHODS, ["type", "ext", "date", "size"]);
  assert.equal(sortFolderName("ext", { name: "Photo.JPG" }), "jpg");
  assert.equal(sortFolderName("ext", { name: "README" }), "No extension");
  assert.equal(sortFolderName("ext", { ext: ".MP4" }), "mp4");
  assert.equal(sortFolderName("date", { modified: new Date("2024-03-15T12:00:00Z").getTime() }), "2024");
  assert.equal(sortFolderName("date", { mtimeMs: new Date("2023-06-01T12:00:00Z").getTime() }), "2023");
  assert.equal(sortFolderName("date", { modified: 0 }), "Unknown date");
  assert.equal(sortFolderName("size", { size: 500 }), "Under 1 MB");
  assert.equal(sortFolderName("size", { size: 1048576 }), "1 MB to 10 MB");
  assert.equal(sortFolderName("size", { size: 10 * 1048576 }), "10 MB to 100 MB");
  assert.equal(sortFolderName("size", { size: 1024 * 1048576 }), "1 GB and more");
  assert.equal(sortFolderName("type", { category: "video" }), "Video");
  assert.equal(sortFolderName("type", { category: "other" }), "Other");
  assert.equal(SIZE_FOLDERS.length, 5);
});

test("sort by file extension makes one folder per extension", async () => {
  const { root, src, logFile } = makeTree();
  const target = path.join(root, "out");
  try {
    const report = await mergeFolders({ sources: [src], target, mode: "move", byType: true, sortBy: "ext", logFile });
    assert.equal(report.byType, true);
    assert.equal(report.sortBy, "ext");
    assert.equal(report.merged, 4);
    assert.equal(report.errors, 0);
    for (const rel of ["jpg/photo.JPG", "txt/notes.txt", "mp4/clip.mp4", "No extension/README"]) {
      assert.ok(fs.existsSync(path.join(target, rel)), "missing " + rel);
    }
    assert.deepEqual(report.folders.map((f) => f.folder).sort(), ["No extension", "jpg", "mp4", "txt"]);
    assert.equal(fs.readdirSync(src).length, 0);
    assert.ok(fs.existsSync(path.join(target, "sort_log.csv")));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("sort by date makes one folder per year of the modified date", async () => {
  const { root, src, logFile } = makeTree();
  const target = path.join(root, "out");
  try {
    const report = await mergeFolders({ sources: [src], target, mode: "copy", byType: true, sortBy: "date", logFile });
    assert.equal(report.sortBy, "date");
    assert.equal(report.merged, 4);
    for (const rel of ["2022/README", "2023/photo.JPG", "2024/notes.txt", "2025/clip.mp4"]) {
      assert.ok(fs.existsSync(path.join(target, rel)), "missing " + rel);
    }
    // Copy mode keeps the source files.
    assert.equal(fs.readdirSync(src).length, 4);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("sort by size makes size range folders", async () => {
  const { root, src, logFile } = makeTree();
  const target = path.join(root, "out");
  try {
    const report = await mergeFolders({ sources: [src], target, mode: "move", byType: true, sortBy: "size", logFile });
    assert.equal(report.sortBy, "size");
    assert.equal(report.merged, 4);
    for (const rel of [
      "Under 1 MB/photo.JPG",
      "Under 1 MB/README",
      "1 MB to 10 MB/notes.txt",
      "10 MB to 100 MB/clip.mp4",
    ]) {
      assert.ok(fs.existsSync(path.join(target, rel)), "missing " + rel);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("dry run by extension shows the plan and changes nothing", async () => {
  const { root, src, logFile } = makeTree();
  const target = path.join(root, "out");
  try {
    const report = await mergeFolders({ sources: [src], target, mode: "move", byType: true, sortBy: "ext", dryRun: true, logFile });
    assert.equal(report.merged, 4);
    assert.deepEqual(report.folders.map((f) => f.folder).sort(), ["No extension", "jpg", "mp4", "txt"]);
    assert.equal(fs.existsSync(target), false);
    assert.equal(fs.readdirSync(src).length, 4);
    assert.equal(fs.existsSync(logFile), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("sort by type ignores ext/date/size and still uses the type folders", async () => {
  const { root, src, logFile } = makeTree();
  const target = path.join(root, "out");
  try {
    const report = await mergeFolders({ sources: [src], target, mode: "move", byType: true, sortBy: "type", logFile });
    assert.equal(report.sortBy, "type");
    const dirs = fs.readdirSync(target, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
    assert.deepEqual(dirs, ["Documents", "Images", "Other", "Video"]);
    assert.equal(report.byCategory.video, 1);
    assert.equal(report.byCategory.document, 1);
    assert.equal(report.byCategory.image, 1);
    assert.equal(report.byCategory.other, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
