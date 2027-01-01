// Similar photos: fingerprint compare, grouping and the server-side check with
// saved fingerprints (photo-cache.json).

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { startServer, tempFolder } from "./helpers.mjs";
import { photoHashDistance, validPhotoHash, groupSimilarPhotoHashes, loadPhotoCache, photoCacheMatches, savePhotoCache } from "../lib/similar.mjs";

// Flip n bits of a 16 hex character fingerprint.
function flipBits(hash, n) {
  const h = hash.split("");
  let left = n;
  for (let i = 0; i < h.length && left > 0; i++) {
    let v = parseInt(h[i], 16);
    const flips = Math.min(left, 4);
    for (let b = 0; b < flips; b++) v ^= (1 << b);
    h[i] = v.toString(16);
    left -= flips;
  }
  return h.join("");
}

test("photo fingerprints: distance, valid hashes and grouping", () => {
  assert.equal(validPhotoHash("0123456789abcdef"), true);
  assert.equal(validPhotoHash("0123456789abcde"), false);
  assert.equal(validPhotoHash("zzzzzzzzzzzzzzzz"), false);
  assert.equal(validPhotoHash(null), false);
  assert.equal(photoHashDistance("0000000000000000", "0000000000000000"), 0);
  assert.equal(photoHashDistance("0000000000000000", "000000000000000f"), 4);
  assert.equal(photoHashDistance("0000000000000000", "ffffffffffffffff"), 64);
  assert.equal(photoHashDistance("bad", "0000000000000000"), 64);

  const base = "a5a5a5a5a5a5a5a5";
  const entries = [
    { path: "C:\\p\\one.jpg", hash: base, size: 300 },
    { path: "C:\\p\\one-small.jpg", hash: flipBits(base, 5), size: 100 },
    { path: "C:\\p\\far.jpg", hash: "5a5a5a5a5a5a5a5a", size: 500 },
    { path: "C:\\p\\bad.jpg", hash: "not-a-hash", size: 10 },
  ];
  const groups = groupSimilarPhotoHashes(entries, 10);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].paths, ["C:\\p\\one.jpg", "C:\\p\\one-small.jpg"]);
  assert.equal(groups[0].minDistance, 5);
  assert.equal(groups[0].maxDistance, 5);
  assert.equal(groups[0].bytes, 400);
  assert.equal(groups[0].hashes["C:\\p\\one.jpg"], base);

  // Exact copies (same group id) are not paired, also when the hash is the same.
  const exact = [
    { path: "C:\\p\\e1.jpg", hash: base, size: 10, groupId: "g1" },
    { path: "C:\\p\\e2.jpg", hash: base, size: 10, groupId: "g1" },
  ];
  assert.equal(groupSimilarPhotoHashes(exact, 10).length, 0);
});

test("grouping with buckets finds the same pairs as a full compare", () => {
  // Small deterministic pseudo-random generator, so the test is always the same.
  let seed = 123456789;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed; };
  const entries = [];
  for (let i = 0; i < 400; i++) {
    let h = "";
    for (let k = 0; k < 4; k++) h += rnd().toString(16).padStart(8, "0").slice(0, 4);
    entries.push({ path: "C:\\r\\p" + i + ".jpg", hash: h, size: 1000 + i });
  }
  // Add a few close pairs that must be grouped.
  entries.push({ path: "C:\\r\\near-a.jpg", hash: flipBits(entries[0].hash, 7), size: 50 });
  entries.push({ path: "C:\\r\\near-b.jpg", hash: flipBits(entries[1].hash, 3), size: 60 });
  const groups = groupSimilarPhotoHashes(entries, 10);
  // Full compare: union-find over every pair within 10 bits.
  const n = entries.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    if (photoHashDistance(entries[i].hash, entries[j].hash) <= 10) parent[find(i)] = find(j);
  }
  const expectByRoot = new Map();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    if (!expectByRoot.has(r)) expectByRoot.set(r, new Set());
    expectByRoot.get(r).add(entries[i].path);
  }
  const expected = [...expectByRoot.values()].filter((s) => s.size >= 2).map((s) => [...s].sort().join("|")).sort();
  const got = groups.map((g) => [...g.paths].sort().join("|")).sort();
  assert.deepEqual(got, expected);
  assert.ok(got.some((g) => g.includes("near-a.jpg") && g.includes("p0.jpg")), "close pair near-a is grouped");
  assert.ok(got.some((g) => g.includes("near-b.jpg") && g.includes("p1.jpg")), "close pair near-b is grouped");
});

test("photo cache keeps valid entries, drops old ones and matches size and time", async () => {
  const dir = tempFolder("df-test-photo-cache-");
  try {
    const file = path.join(dir, "photo-cache.json");
    const now = Date.now();
    await savePhotoCache(file, {
      "C:\\p\\ok.jpg": { size: 10, mtime: 123, hash: "0123456789abcdef", at: now },
      "C:\\p\\old.jpg": { size: 10, mtime: 123, hash: "0123456789abcdef", at: now - 200 * 24 * 60 * 60 * 1000 },
      "C:\\p\\bad.jpg": { size: 10, mtime: 123, hash: "nope", at: now },
    });
    const c = loadPhotoCache(file);
    assert.deepEqual(Object.keys(c), ["C:\\p\\ok.jpg"]);
    assert.equal(photoCacheMatches(c["C:\\p\\ok.jpg"], 10, 123), true);
    assert.equal(photoCacheMatches(c["C:\\p\\ok.jpg"], 11, 123), false);
    assert.equal(photoCacheMatches(c["C:\\p\\ok.jpg"], 10, 124), false);
    assert.equal(photoCacheMatches(null, 10, 123), false);
    assert.deepEqual(loadPhotoCache(path.join(dir, "missing.json")), {});
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("similar-check uses saved fingerprints, asks for new ones and saves them", async () => {
  const root = tempFolder("df-test-similar-");
  const srv = await startServer();
  try {
    const a = path.join(root, "a.jpg");
    const b = path.join(root, "b.jpg");
    fs.writeFileSync(a, "first image bytes");
    fs.writeFileSync(b, "second image bytes");
    const files = [{ path: a, groupId: "" }, { path: b, groupId: "" }];

    // First check: no saved fingerprints, so the server asks for both.
    const first = await srv.post("/api/similar-check", { files });
    assert.equal(first.status, 200);
    assert.equal(first.body.ok, true);
    assert.deepEqual([...first.body.need].sort(), [a, b].sort());
    assert.equal(first.body.groups, null);
    assert.equal(first.body.cached, 0);

    // The page sends the fingerprints back. The two are 4 bits apart: one group.
    const hashA = "0123456789abcdef";
    const hashB = flipBits(hashA, 4);
    const second = await srv.post("/api/similar-check", { files, hashes: { [a]: hashA, [b]: hashB } });
    assert.equal(second.status, 200);
    assert.equal(second.body.need.length, 0);
    assert.equal(second.body.computed, 2);
    assert.equal(second.body.cached, 0);
    assert.equal(second.body.skipped, 0);
    assert.equal(second.body.groups.length, 1);
    assert.deepEqual([...second.body.groups[0].paths].sort(), [a, b].sort());
    assert.equal(second.body.groups[0].minDistance, 4);

    // The fingerprints are saved next to the app.
    const cacheFile = path.join(srv.dir, ".cache", "photo-cache.json");
    assert.ok(fs.existsSync(cacheFile), "photo-cache.json was written");
    const saved = loadPhotoCache(cacheFile);
    assert.equal(saved[a].hash, hashA);
    assert.equal(saved[b].hash, hashB);

    // Repeat check: no browser work needed, saved fingerprints are used.
    const again = await srv.post("/api/similar-check", { files });
    assert.equal(again.status, 200);
    assert.equal(again.body.need.length, 0);
    assert.equal(again.body.cached, 2);
    assert.equal(again.body.computed, 0);
    assert.equal(again.body.groups.length, 1);

    // A changed file needs a new fingerprint; the unchanged one is reused.
    fs.writeFileSync(a, "first image bytes, now changed");
    const changed = await srv.post("/api/similar-check", { files });
    assert.deepEqual(changed.body.need, [a]);
    assert.equal(changed.body.cached, 1);

    // An image the page could not read is skipped, not asked for again.
    const failed = await srv.post("/api/similar-check", { files, hashes: {}, failed: [a] });
    assert.equal(failed.body.need.length, 0);
    assert.equal(failed.body.skipped, 1);
    assert.equal(failed.body.cached, 1);
    assert.equal(failed.body.groups.length, 0);

    // A new modified time (same size) also needs a new fingerprint.
    const later = new Date(Date.now() + 5000);
    fs.utimesSync(b, later, later);
    const retouched = await srv.post("/api/similar-check", { files: [files[1]] });
    assert.deepEqual(retouched.body.need, [b]);

    // A missing file is skipped. A bad hash in the request is not saved.
    const gone = await srv.post("/api/similar-check", { files: [{ path: path.join(root, "gone.jpg"), groupId: "" }] });
    assert.equal(gone.body.skipped, 1);
    assert.equal(gone.body.need.length, 0);
    const badHash = await srv.post("/api/similar-check", { files: [{ path: b, groupId: "" }], hashes: { [b]: "zzz" } });
    assert.deepEqual(badHash.body.need, [b]);

    // Bad input is refused.
    assert.equal((await srv.post("/api/similar-check", { files: [] })).status, 400);
    const tooMany = Array.from({ length: 20001 }, (_, i) => ({ path: path.join(root, "x" + i + ".jpg"), groupId: "" }));
    assert.equal((await srv.post("/api/similar-check", { files: tooMany })).status, 400);
  } finally {
    await srv.stop();
    srv.cleanup();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
