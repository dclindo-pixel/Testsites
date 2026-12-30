// Background scheduled scans: the saved setting and the quit route.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { startServer } from "./helpers.mjs";

const cleanups = [];
after(async () => { for (const fn of cleanups.reverse()) await fn(); });

test("settings default to off, save on, and quit works only in background mode", async () => {
  const srv = await startServer();
  cleanups.push(() => srv.cleanup());

  const first = await srv.get("/api/settings");
  assert.equal(first.status, 200);
  assert.equal(first.body.backgroundSchedules, false);
  assert.equal(first.body.background, false);

  // Not in background mode: quit is refused.
  const quitNo = await srv.post("/api/quit", {});
  assert.equal(quitNo.status, 400);
  assert.ok(quitNo.body.error);

  const pingBefore = await srv.get("/api/ping");
  assert.equal(pingBefore.body.background, false);

  // Turn background schedules on.
  const on = await srv.post("/api/settings", { backgroundSchedules: true });
  assert.equal(on.status, 200);
  assert.equal(on.body.backgroundSchedules, true);
  assert.equal(on.body.background, true);

  // Saved in .cache/settings.json.
  const file = path.join(srv.dir, ".cache", "settings.json");
  assert.ok(fs.existsSync(file), "settings.json is written");
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).backgroundSchedules, true);

  const pingOn = await srv.get("/api/ping");
  assert.equal(pingOn.body.background, true);

  // Bad values are refused and change nothing.
  const bad = await srv.post("/api/settings", { backgroundSchedules: "yes" });
  assert.equal(bad.status, 400);
  assert.equal((await srv.get("/api/settings")).body.backgroundSchedules, true);

  // Quit works in background mode and stops the server.
  const exited = new Promise((resolve) => srv.proc.once("exit", (code) => resolve(code)));
  const quitOk = await srv.post("/api/quit", {});
  assert.equal(quitOk.status, 200);
  assert.equal(quitOk.body.ok, true);
  const code = await Promise.race([
    exited,
    new Promise((resolve) => setTimeout(() => resolve("timeout"), 4000)),
  ]);
  assert.equal(code, 0, "the server stopped after quit");
});

test("background mode can be turned off again", async () => {
  const srv = await startServer();
  cleanups.push(() => srv.cleanup());
  cleanups.push(() => srv.stop());
  await srv.post("/api/settings", { backgroundSchedules: true });
  const off = await srv.post("/api/settings", { backgroundSchedules: false });
  assert.equal(off.status, 200);
  assert.equal(off.body.backgroundSchedules, false);
  assert.equal(off.body.background, false);
  const quit = await srv.post("/api/quit", {});
  assert.equal(quit.status, 400);
});
