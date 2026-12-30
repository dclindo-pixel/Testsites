// Hard links (two paths to the same file data) are not offered as extra copies.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { walkFiles } from "../lib/actions.mjs";
import { startServer, tempFolder } from "./helpers.mjs";

const cleanups = [];
after(async () => { for (const fn of cleanups.reverse()) await fn(); });

test("walkFiles gives each file a fileId and a hard-link count", () => {
  const dir = tempFolder();
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  const a = path.join(dir, "a.txt");
  const c = path.join(dir, "c.txt");
  fs.writeFileSync(a, "same bytes");
  fs.linkSync(a, c);
  const walked = walkFiles([dir]);
  const one = walked.files.find((f) => f.path === a);
  const link = walked.files.find((f) => f.path === c);
  assert.ok(one && link, "both names are listed");
  assert.equal(typeof one.fileId, "string");
  assert.ok(one.fileId.length > 0);
  assert.equal(one.fileId, link.fileId, "a hard link has the same file id");
  assert.equal(one.hardLinks, 2);
  assert.equal(link.hardLinks, 2);
});

test("a scan lists only one copy per file id and counts skipped hard links", async () => {
  const data = tempFolder();
  cleanups.push(() => fs.rmSync(data, { recursive: true, force: true }));
  const a = path.join(data, "a.txt");
  const b = path.join(data, "b.txt");
  const c = path.join(data, "c.txt");
  fs.writeFileSync(a, "the same content in two real files\n");
  fs.writeFileSync(b, "the same content in two real files\n");
  fs.linkSync(a, c);

  const srv = await startServer();
  cleanups.push(() => srv.stop());
  cleanups.push(() => srv.cleanup());

  const events = await srv.scan({ folders: [data] });
  const done = events.find((e) => e.type === "done");
  assert.ok(done, "the scan finished");
  const summary = done.summary;
  assert.equal(summary.groups, 1);
  assert.equal(summary.extraCopies, 1, "the hard link is not an extra copy");
  assert.equal(summary.hardLinksSkipped, 1);

  const groupEvents = events.filter((e) => e.type === "group");
  const last = groupEvents[groupEvents.length - 1];
  assert.equal(last.group.paths.length, 2);
  assert.ok(last.group.paths.includes(a) && last.group.paths.includes(b));
  assert.ok(!last.group.paths.includes(c), "the hard link is not in the group");

  const metaA = events.find((e) => e.type === "file" && e.file.path === a).file;
  const metaB = events.find((e) => e.type === "file" && e.file.path === b).file;
  assert.equal(metaA.hardLink, true);
  assert.ok(!metaB.hardLink, "a normal file is not marked as a hard link");

  // The saved scan does not list the hard link as an extra copy either.
  const saved = await srv.get("/api/last-scan");
  assert.equal(saved.body.scan.groups.length, 1);
  assert.equal(saved.body.scan.groups[0].paths.length, 2);
});
