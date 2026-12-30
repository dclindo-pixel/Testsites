// Version 1.6.0 backend additions: settings kept on the server, online-only cloud
// files skipped, update download with SHA-256 check, and scheduled scan notifications.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import { startServer, tempFolder } from "./helpers.mjs";
import { walkFiles, isCloudSyncFolder, findOnlineOnlyFiles } from "../lib/actions.mjs";
import { scheduledToastText, notifyScheduledRun } from "../lib/notify.mjs";

test("prefs stay on the server and do not remove the other settings", async () => {
  const srv = await startServer();
  try {
    const empty = await srv.get("/api/prefs");
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.body.prefs, {});

    const savedSettings = await srv.post("/api/settings", { scanWorkers: 3, backgroundSchedules: true });
    assert.equal(savedSettings.status, 200);

    const prefs = { folders: ["D:\\Media"], keepRule: "newest", manualKeepers: { g1: "D:\\Media\\a.mp4" } };
    const saved = await srv.post("/api/prefs", { prefs });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.ok, true);
    assert.ok(saved.body.bytes > 0);

    const got = await srv.get("/api/prefs");
    assert.deepEqual(got.body.prefs, prefs);

    // The other settings are still there after a prefs save.
    const settings = await srv.get("/api/settings");
    assert.equal(settings.body.scanWorkers, 3);
    assert.equal(settings.body.backgroundSchedules, true);

    // And a settings save keeps the prefs.
    await srv.post("/api/settings", { scanWorkers: 1 });
    const again = await srv.get("/api/prefs");
    assert.deepEqual(again.body.prefs, prefs);
    assert.equal((await srv.get("/api/settings")).body.backgroundSchedules, true);

    // Bad input is refused.
    assert.equal((await srv.post("/api/prefs", { prefs: ["a"] })).status, 400);
    assert.equal((await srv.post("/api/prefs", { prefs: null })).status, 400);
    assert.equal((await srv.post("/api/prefs", {})).status, 400);
    const big = await srv.post("/api/prefs", { prefs: { text: "x".repeat(2100000) } });
    assert.equal(big.status, 400);
    assert.deepEqual((await srv.get("/api/prefs")).body.prefs, prefs, "refused prefs did not replace the saved ones");
  } finally {
    await srv.stop();
    srv.cleanup();
  }
});

test("cloud sync folders are found and online-only files are skipped by walkFiles", async () => {
  assert.equal(isCloudSyncFolder("C:\\Users\\me\\OneDrive\\Docs"), true);
  assert.equal(isCloudSyncFolder("/home/me/OneDrive - Personal/Pictures"), true);
  assert.equal(isCloudSyncFolder("D:\\Backup\\Dropbox\\photos"), true);
  assert.equal(isCloudSyncFolder("D:\\Google Drive\\work"), true);
  assert.equal(isCloudSyncFolder("D:\\Media\\Videos"), false);
  assert.equal(isCloudSyncFolder(""), false);

  if (process.platform !== "win32") {
    assert.deepEqual(await findOnlineOnlyFiles(["C:\\Users\\me\\OneDrive"]), []);
  }

  const root = tempFolder("df-test-online-");
  try {
    const a = path.join(root, "cloud-a.txt");
    const b = path.join(root, "local-b.txt");
    fs.writeFileSync(a, "same bytes");
    fs.writeFileSync(b, "same bytes");
    const w = walkFiles([root], { onlineOnly: new Set([a]) });
    assert.deepEqual(w.files.map((f) => f.name), ["local-b.txt"]);
    const entry = w.unreadable.find((u) => u.path === a);
    assert.ok(entry, "online-only file is listed in unreadable");
    assert.equal(entry.error, "Online only (not downloaded)");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("update check lists the SHA-256 and update-install downloads and checks it", async () => {
  const setupBytes = Buffer.from("fake setup program bytes for the test\n");
  const setupHash = crypto.createHash("sha256").update(setupBytes).digest("hex");
  let updateDoc = {
    version: "9.9.9",
    notes: "Test update",
    sha256: setupHash,
  };
  const site = http.createServer((req, res) => {
    if (req.url.startsWith("/version.json")) {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(updateDoc));
    } else if (req.url.startsWith("/setup.exe")) {
      res.setHeader("Content-Type", "application/octet-stream");
      res.end(setupBytes);
    } else {
      res.statusCode = 404;
      res.end("not found");
    }
  });
  await new Promise((r) => site.listen(0, "127.0.0.1", r));
  const sitePort = site.address().port;
  updateDoc.download = `http://127.0.0.1:${sitePort}/setup.exe`;

  const srv = await startServer({ env: { DEDUPER_UPDATE_URL: `http://127.0.0.1:${sitePort}/version.json` } });
  try {
    const check = await srv.get("/api/update-check");
    assert.equal(check.status, 200);
    assert.equal(check.body.ok, true);
    assert.equal(check.body.newer, true);
    assert.equal(check.body.sha256, setupHash);

    // A wrong hash is refused and nothing is saved.
    const dest = path.join(srv.dir, ".cache", "updates", "DuplicateFileFinderSetup.exe");
    updateDoc.sha256 = "0".repeat(64);
    const bad = await srv.post("/api/update-install", { install: false });
    assert.equal(bad.status, 400);
    assert.match(bad.body.error, /SHA-256/);
    assert.ok(!fs.existsSync(dest), "no file saved on a hash mismatch");

    // The right hash downloads and returns the saved file.
    updateDoc.sha256 = setupHash;
    const done = await srv.post("/api/update-install", { install: false });
    assert.equal(done.status, 200);
    assert.equal(done.body.verified, true);
    assert.equal(done.body.installing, false);
    assert.equal(done.body.size, setupBytes.length);
    assert.equal(done.body.sha256, setupHash);
    assert.equal(done.body.version, "9.9.9");
    assert.ok(fs.readFileSync(done.body.path).equals(setupBytes));
    const note = JSON.parse(fs.readFileSync(path.join(srv.dir, ".cache", "updates", "last-update.json"), "utf8"));
    assert.equal(note.sha256, setupHash);

    // No hash in the update file: no automatic install.
    delete updateDoc.sha256;
    const noHash = await srv.post("/api/update-install", { install: false });
    assert.equal(noHash.status, 400);
    assert.match(noHash.body.error, /SHA-256/);

    // Older version: nothing to install.
    updateDoc = { version: "0.0.1", notes: "old", download: updateDoc.download, sha256: setupHash };
    const none = await srv.post("/api/update-install", { install: false });
    assert.equal(none.status, 400);
    assert.match(none.body.error, /no newer version/i);

    if (process.platform !== "win32") {
      updateDoc = { version: "9.9.9", notes: "Test update", download: updateDoc.download, sha256: setupHash };
      const notWin = await srv.post("/api/update-install", { install: true });
      assert.equal(notWin.status, 400);
      assert.match(notWin.body.error, /Windows only/);
    }
  } finally {
    await srv.stop();
    srv.cleanup();
    await new Promise((r) => site.close(r));
  }
});

test("scheduled scan notifications make a short text and skip other systems", () => {
  const ok = scheduledToastText({
    scheduleName: "Photos and videos",
    ok: true,
    groups: 3,
    extraCopies: 5,
    wastedBytes: 12 * 1024 * 1024,
    corruptFiles: [{ path: "D:\\Media\\bad.mp4" }],
  });
  assert.equal(ok.title, "Scheduled scan: Photos and videos");
  assert.match(ok.text, /3 duplicate groups, 5 extra copies \(12(\.0)? MB\), 1 corrupted file/);

  const failed = scheduledToastText({ scheduleName: "Nightly", ok: false, error: "Folder not found" });
  assert.equal(failed.title, "Scheduled scan: Nightly");
  assert.equal(failed.text, "Failed: Folder not found");

  const long = scheduledToastText({ scheduleName: "x".repeat(200), ok: false, error: "y".repeat(300) });
  assert.ok(long.title.length <= 100);
  assert.ok(long.text.length <= 200);

  assert.equal(notifyScheduledRun({ scheduleName: "Test", ok: true, groups: 0, extraCopies: 0 }, "linux"), false);
});
