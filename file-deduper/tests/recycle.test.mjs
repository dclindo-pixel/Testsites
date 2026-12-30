// Recycle Bin list and "remove from list" (the Windows restore script is not tested here).

import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { copyApp, startServer } from "./helpers.mjs";

const cleanups = [];
after(async () => { for (const fn of cleanups.reverse()) await fn(); });

test("recycle-list shows saved records and recycle-forget drops one from the app list", async () => {
  const dir = copyApp();
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cacheDir = path.join(dir, ".cache");
  fs.mkdirSync(cacheDir, { recursive: true });
  const records = [
    { path: "C:\\Users\\Test\\Videos\\clip (1).mp4", name: "clip (1).mp4", size: 2048, at: 1767000000000 },
    { path: "C:\\Users\\Test\\Pictures\\pic.jpg", name: "pic.jpg", size: 512, at: 1767000100000 },
  ];
  fs.writeFileSync(path.join(cacheDir, "recycle-bin.json"), JSON.stringify(records), "utf8");

  const srv = await startServer({ dir });
  cleanups.push(() => srv.stop());

  const list = await srv.action({ action: "recycle-list" });
  assert.equal(list.status, 200);
  assert.equal(list.body.ok, true);
  assert.equal(list.body.available, process.platform === "win32");
  assert.equal(list.body.items.length, 2);
  assert.equal(list.body.items[0].path, records[0].path);
  assert.equal(list.body.items[0].size, 2048);
  assert.ok(list.body.items[0].sizeText);
  assert.ok(list.body.items[0].atText);

  // Remove one record from the app list only.
  const forget = await srv.action({ action: "recycle-forget", paths: [records[0].path] });
  assert.equal(forget.status, 200);
  assert.equal(forget.body.forgotten, 1);
  assert.equal(forget.body.remaining, 1);

  const after = await srv.action({ action: "recycle-list" });
  assert.equal(after.body.items.length, 1);
  assert.equal(after.body.items[0].path, records[1].path);
  const saved = JSON.parse(fs.readFileSync(path.join(cacheDir, "recycle-bin.json"), "utf8"));
  assert.equal(saved.length, 1);
  assert.equal(saved[0].path, records[1].path);

  // Restore needs Windows. On another system it answers with a clear error.
  if (process.platform !== "win32") {
    const restore = await srv.action({ action: "recycle-restore", paths: [records[1].path] });
    assert.equal(restore.status, 400);
    assert.match(restore.body.error, /Windows only/);
  }
});
