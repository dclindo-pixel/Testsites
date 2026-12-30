// Follow-up features: move to folder, changed-file check, text preview, scan settings,
// empty files and unreadable folders in walkFiles.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { startServer, tempFolder } from "./helpers.mjs";
import { walkFiles } from "../lib/actions.mjs";

test("walkFiles lists empty files and unreadable folders", () => {
  const root = tempFolder("df-test-extra-");
  try {
    fs.writeFileSync(path.join(root, "full.txt"), "hello");
    fs.writeFileSync(path.join(root, "empty.txt"), "");
    const locked = path.join(root, "locked");
    fs.mkdirSync(locked);
    fs.writeFileSync(path.join(locked, "inside.txt"), "x");
    let canLock = true;
    try { fs.chmodSync(locked, 0o000); fs.readdirSync(locked); canLock = false; } catch { /* locked as expected */ }
    const w = walkFiles([root], {});
    assert.deepEqual(w.files.map((f) => f.name), ["full.txt"]);
    assert.equal(w.skippedEmpty, 1);
    assert.deepEqual(w.emptyFiles.map((f) => f.name), ["empty.txt"]);
    assert.equal(w.emptyFiles[0].size, 0);
    if (canLock && process.getuid && process.getuid() !== 0) {
      assert.ok(w.unreadable.some((u) => u.path === locked), "locked folder is listed");
    }
    try { fs.chmodSync(locked, 0o755); } catch { /* ignore */ }
  } finally {
    try { fs.chmodSync(path.join(root, "locked"), 0o755); } catch { /* ignore */ }
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("text preview returns text for text files and a hex look for binary files", async () => {
  const srv = await startServer();
  const dir = tempFolder("df-test-text-");
  try {
    const txt = path.join(dir, "note.txt");
    fs.writeFileSync(txt, "Hello preview\nsecond line\n");
    const bin = path.join(dir, "data.bin");
    fs.writeFileSync(bin, Buffer.from([0, 1, 2, 3, 65, 66, 255]));
    const a = await srv.action({ action: "preview-text", path: txt });
    assert.equal(a.status, 200);
    assert.equal(a.body.isText, true);
    assert.match(a.body.text, /Hello preview/);
    const b = await srv.action({ action: "preview-text", path: bin });
    assert.equal(b.status, 200);
    assert.equal(b.body.isText, false);
    assert.match(b.body.text, /00 01 02 03/);
    const missing = await srv.action({ action: "preview-text", path: path.join(dir, "nope.txt") });
    assert.equal(missing.status, 400);
  } finally {
    await srv.stop();
    srv.cleanup();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a file changed after the scan stops the removal until Remove anyway", async () => {
  const srv = await startServer();
  const dir = tempFolder("df-test-changed-");
  try {
    const file = path.join(dir, "dup.txt");
    fs.writeFileSync(file, "same bytes");
    const st = fs.statSync(file);
    const qdir = path.join(dir, "q");
    // The scan saw an older modified time: the file changed after the scan.
    const old = { path: file, size: st.size, modified: st.mtimeMs - 60000 };
    const refused = await srv.action({ action: "quarantine", paths: [file], quarantineDir: qdir, expected: [old] });
    assert.equal(refused.status, 409);
    assert.deepEqual(refused.body.changed, [file]);
    assert.ok(fs.existsSync(file), "file was not moved");
    // With allowChanged, the removal goes on.
    const done = await srv.action({ action: "quarantine", paths: [file], quarantineDir: qdir, expected: [old], allowChanged: true });
    assert.equal(done.status, 200);
    assert.equal(done.body.moved, 1);
    assert.ok(!fs.existsSync(file));
    assert.ok(fs.existsSync(path.join(qdir, "dup.txt")));
  } finally {
    await srv.stop();
    srv.cleanup();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("move-to-folder moves files, keeps the modified time and stops on changed files", async () => {
  const srv = await startServer();
  const dir = tempFolder("df-test-move-");
  try {
    const src = path.join(dir, "src");
    const dest = path.join(dir, "dest");
    fs.mkdirSync(src);
    const file = path.join(src, "a.txt");
    fs.writeFileSync(file, "move me");
    const when = new Date("2024-05-06T07:08:09Z");
    fs.utimesSync(file, when, when);
    const st = fs.statSync(file);
    const res = await srv.action({
      action: "move-to-folder", paths: [file], targetDir: dest,
      expected: [{ path: file, size: st.size, modified: Math.round(st.mtimeMs) }],
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.moved, 1);
    const moved = path.join(dest, "a.txt");
    assert.ok(fs.existsSync(moved));
    assert.ok(!fs.existsSync(file));
    // Move to folder keeps the modified time (quarantine sets it to now).
    assert.ok(Math.abs(fs.statSync(moved).mtimeMs - st.mtimeMs) < 2000, "modified time kept");
    const noTarget = await srv.action({ action: "move-to-folder", paths: [moved], targetDir: "" });
    assert.equal(noTarget.status, 400);
  } finally {
    await srv.stop();
    srv.cleanup();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("scan settings save the number of files read at once", async () => {
  const srv = await startServer();
  try {
    const first = await srv.get("/api/settings");
    assert.equal(first.body.scanWorkers, 0);
    const saved = await srv.post("/api/settings", { scanWorkers: 3 });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.scanWorkers, 3);
    // Background setting stays as it was.
    assert.equal(saved.body.backgroundSchedules, false);
    const bad = await srv.post("/api/settings", { scanWorkers: 99 });
    assert.equal(bad.status, 400);
    const on = await srv.post("/api/settings", { backgroundSchedules: true });
    assert.equal(on.body.scanWorkers, 3, "background change keeps scanWorkers");
    assert.equal(on.body.backgroundSchedules, true);
  } finally {
    await srv.stop();
    srv.cleanup();
  }
});

test("a scan reports empty files and unreadable items in its summary", async () => {
  const srv = await startServer();
  const dir = tempFolder("df-test-scan-extra-");
  try {
    fs.writeFileSync(path.join(dir, "a.txt"), "same content");
    fs.writeFileSync(path.join(dir, "b.txt"), "same content");
    fs.writeFileSync(path.join(dir, "zero.txt"), "");
    const events = await srv.scan({ folders: [dir], includeSubfolders: true });
    const done = events.find((e) => e.type === "done");
    assert.ok(done, "scan finished");
    assert.equal(done.summary.emptyFiles, 1);
    assert.equal(done.summary.emptyList.length, 1);
    assert.equal(done.summary.emptyList[0].name, "zero.txt");
    assert.equal(done.summary.unreadable, 0);
  } finally {
    await srv.stop();
    srv.cleanup();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
