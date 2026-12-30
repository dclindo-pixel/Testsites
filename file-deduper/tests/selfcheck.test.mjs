// The Self-check includes the scan, quarantine and restore test, and it changes
// nothing in the real app folders.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { startServer } from "./helpers.mjs";

const cleanups = [];
after(async () => { for (const fn of cleanups.reverse()) await fn(); });

test("self-check returns the scan, quarantine and restore check as ok", async () => {
  const srv = await startServer();
  cleanups.push(() => srv.stop());
  cleanups.push(() => srv.cleanup());

  const res = await srv.action({ action: "self-check" });
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  const ids = res.body.checks.map((c) => c.id);
  for (const id of ["port", "window", "recycle", "logs", "cache", "self-test"]) {
    assert.ok(ids.includes(id), "missing check: " + id);
  }
  const check = res.body.checks.find((c) => c.id === "self-test");
  assert.equal(check.name, "Scan, quarantine and restore");
  assert.equal(check.state, "ok", check.detail);
  assert.ok(check.detail.length > 0);

  // The self-check must not write into the app logs or cache folders.
  const logFile = path.join(srv.dir, "logs", "action-log.csv");
  const cacheDir = path.join(srv.dir, ".cache");
  assert.ok(!fs.existsSync(logFile), "the self-check writes no app log rows");
  const cacheFiles = fs.existsSync(cacheDir) ? fs.readdirSync(cacheDir) : [];
  assert.ok(!cacheFiles.some((f) => f.startsWith("last-scan")), "the self-check makes no saved scan");
});
