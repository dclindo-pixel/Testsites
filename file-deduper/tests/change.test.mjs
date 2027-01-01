// The change line: new duplicate groups, groups gone and the change in the
// space extra copies take, compared with the saved scan before this one.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { startServer, tempFolder } from "./helpers.mjs";

const cleanups = [];
after(async () => { for (const fn of cleanups.reverse()) await fn(); });

test("a scan reports what changed since the saved scan before it", async () => {
  const data = tempFolder();
  cleanups.push(() => fs.rmSync(data, { recursive: true, force: true }));
  const a1 = path.join(data, "a1.txt");
  const a2 = path.join(data, "a2.txt");
  const pairA = "A".repeat(100);
  fs.writeFileSync(a1, pairA);
  fs.writeFileSync(a2, pairA);

  const srv = await startServer();
  cleanups.push(() => srv.stop());
  cleanups.push(() => srv.cleanup());

  // First scan: no earlier result, so no change numbers.
  const first = await srv.scan({ folders: [data] });
  const done1 = first.find((e) => e.type === "done");
  assert.ok(done1, "the first scan finished");
  assert.equal(done1.summary.groups, 1);
  assert.equal(done1.summary.changes, null, "a first scan has nothing to compare with");

  // New pair of 50 byte files, old pair removed.
  fs.rmSync(a2);
  const b1 = path.join(data, "b1.txt");
  const b2 = path.join(data, "b2.txt");
  const pairB = "B".repeat(50);
  fs.writeFileSync(b1, pairB);
  fs.writeFileSync(b2, pairB);

  const second = await srv.scan({ folders: [data] });
  const done2 = second.find((e) => e.type === "done");
  assert.ok(done2, "the second scan finished");
  const ch = done2.summary.changes;
  assert.ok(ch, "the second scan has change numbers");
  assert.equal(ch.newGroups, 1, "one new duplicate group");
  assert.equal(ch.goneGroups, 1, "one duplicate group is gone");
  assert.equal(ch.wastedDelta, -50, "the extra copy size went from 100 to 50 bytes");
  assert.equal(ch.prevWastedBytes, 100);
  assert.ok(ch.prevFinishedAt, "the time of the earlier scan is kept");

  // The saved scan keeps the same numbers for a page reload.
  const saved = await srv.get("/api/last-scan");
  assert.deepEqual(saved.body.scan.summary.changes, ch);

  // A scan with no file changes reports no new groups, none gone and no change.
  const third = await srv.scan({ folders: [data] });
  const done3 = third.find((e) => e.type === "done");
  assert.ok(done3);
  assert.equal(done3.summary.changes.newGroups, 0);
  assert.equal(done3.summary.changes.goneGroups, 0);
  assert.equal(done3.summary.changes.wastedDelta, 0);
});
