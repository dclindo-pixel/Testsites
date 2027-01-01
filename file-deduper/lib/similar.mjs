// Similar photos: 64-bit image fingerprints (a difference hash, 16 hex
// characters) kept between runs, and grouping of photos with a close
// fingerprint. The page makes the fingerprint for each new or changed image
// in the browser; the server saves the fingerprints in .cache/photo-cache.json
// and does the compare and the grouping.

import fs from "node:fs";
import path from "node:path";

export const PHOTO_CACHE_VERSION = 1;
// Fingerprints not used for this long are dropped when the cache is saved.
const PHOTO_CACHE_MAX_AGE_MS = 180 * 24 * 60 * 60 * 1000;
const HASH_RE = /^[0-9a-f]{16}$/i;
// Bits that may differ between two fingerprints in one group. Same as before:
// 10 of 64 bits.
export const SIMILAR_MAX_DISTANCE = 10;
export const SIMILAR_MAX_GROUPS = 200;
// How many bits differ in one hex character (0..f).
const POP4 = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4];
// Saves run one after another, so two checks never write the same temp file.
let writeQueue = Promise.resolve();

/** True for a fingerprint with 16 hex characters. */
export function validPhotoHash(h) {
  return typeof h === "string" && HASH_RE.test(h);
}

/** Hamming distance between two 64-bit fingerprints (0..64). */
export function photoHashDistance(a, b) {
  if (!validPhotoHash(a) || !validPhotoHash(b)) return 64;
  let d = 0;
  for (let i = 0; i < 16; i++) d += POP4[parseInt(a[i], 16) ^ parseInt(b[i], 16)];
  return d;
}

/**
 * Group photos with a close fingerprint.
 * entries: [{ path, hash, size, groupId }]. Photos that are exact copies
 * (same groupId) are not paired.
 * Returns up to SIMILAR_MAX_GROUPS groups:
 * [{ paths, hashes, minDistance, maxDistance, bytes }].
 */
export function groupSimilarPhotoHashes(entries, maxDistance = SIMILAR_MAX_DISTANCE) {
  const list = (Array.isArray(entries) ? entries : []).filter((e) => e && typeof e.path === "string" && validPhotoHash(e.hash));
  const n = list.length;
  if (n < 2) return [];
  // Split each fingerprint into 4 chunks of 16 bits (4 hex characters each).
  const chunks = list.map((e) => {
    const h = String(e.hash).toLowerCase();
    const c = new Uint16Array(4);
    for (let k = 0; k < 4; k++) c[k] = parseInt(h.slice(k * 4, k * 4 + 4), 16);
    return c;
  });
  // Bucket every photo by each of its 4 chunks. If two fingerprints differ in
  // at most 10 bits, at least one chunk differs in at most 2 bits (if every
  // chunk differed in 3 bits or more, the total would be 12 or more). So for
  // every such pair, the two photos share a bucket (the chunk value itself, or
  // with 1 or 2 bits flipped). This keeps big checks quick without testing
  // every photo against every other photo.
  const buckets = new Map();
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 4; k++) {
      const key = (k << 16) | chunks[i][k];
      let arr = buckets.get(key);
      if (!arr) { arr = []; buckets.set(key, arr); }
      arr.push(i);
    }
  }
  // All ways to change 0, 1 or 2 bits of a 16-bit chunk value.
  const variants = [];
  for (let a = 0; a < 16; a++) variants.push(1 << a);
  for (let a = 0; a < 16; a++) for (let b = a + 1; b < 16; b++) variants.push((1 << a) | (1 << b));
  const pairs = [];
  const added = new Set();
  for (let i = 0; i < n; i++) {
    const ga = String(list[i].groupId || "");
    for (let k = 0; k < 4; k++) {
      const v = chunks[i][k];
      for (let m = -1; m < variants.length; m++) {
        const arr = buckets.get((k << 16) | (m < 0 ? v : (v ^ variants[m])));
        if (!arr) continue;
        for (const j of arr) {
          if (j <= i) continue;
          const gb = String(list[j].groupId || "");
          if (ga && ga === gb) continue;
          const d = photoHashDistance(list[i].hash, list[j].hash);
          if (d > maxDistance) continue;
          const pairKey = i * n + j;
          if (added.has(pairKey)) continue;
          added.add(pairKey);
          pairs.push({ i, j, d });
        }
      }
    }
  }
  pairs.sort((a, b) => a.d - b.d || list[a.i].path.localeCompare(list[b.i].path) || list[a.j].path.localeCompare(list[b.j].path));
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  for (const p of pairs) {
    const ri = find(p.i), rj = find(p.j);
    if (ri !== rj) parent[rj] = ri;
  }
  const byRoot = new Map();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    if (!byRoot.has(r)) byRoot.set(r, []);
    byRoot.get(r).push(list[i]);
  }
  const groups = [];
  for (const members of byRoot.values()) {
    if (members.length < 2) continue;
    let minD = 64, maxD = 0;
    for (let i = 0; i < members.length; i++) {
      for (let j = i + 1; j < members.length; j++) {
        const d = photoHashDistance(members[i].hash, members[j].hash);
        if (d < minD) minD = d;
        if (d > maxD) maxD = d;
      }
    }
    const sorted = [...members].sort((a, b) => (Number(b.size) || 0) - (Number(a.size) || 0) || a.path.localeCompare(b.path));
    const hashes = {};
    for (const m of sorted) hashes[m.path] = String(m.hash).toLowerCase();
    groups.push({ paths: sorted.map((m) => m.path), hashes, minDistance: minD, maxDistance: maxD, bytes: sorted.reduce((s, m) => s + (Number(m.size) || 0), 0) });
  }
  groups.sort((a, b) => a.minDistance - b.minDistance || b.bytes - a.bytes || b.paths.length - a.paths.length);
  return groups.slice(0, SIMILAR_MAX_GROUPS);
}

/** Read the photo cache file. Returns { [path]: { size, mtime, hash, at } }. */
export function loadPhotoCache(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    if (data && data.version === PHOTO_CACHE_VERSION && data.entries && typeof data.entries === "object") return data.entries;
  } catch { /* first run, or the file is damaged: start with an empty cache */ }
  return {};
}

/** True when a saved fingerprint still matches the file: same size, same modified time and a good hash. */
export function photoCacheMatches(entry, size, mtimeMs) {
  return !!entry && entry.size === size && entry.mtime === mtimeMs && validPhotoHash(entry.hash);
}

/**
 * Write the photo cache file in the background. Old entries are dropped.
 * Writes a temp file first, so a broken file never replaces a good one.
 * Never throws: the cache is best effort.
 */
export function savePhotoCache(file, entries) {
  const now = Date.now();
  const kept = {};
  for (const [p, e] of Object.entries(entries)) {
    if (!e || typeof e !== "object") continue;
    if (!Number.isFinite(e.mtime) || !Number.isFinite(e.at)) continue;
    if (now - e.at > PHOTO_CACHE_MAX_AGE_MS) continue;
    if (!validPhotoHash(e.hash)) continue;
    kept[p] = e;
  }
  const data = JSON.stringify({ version: PHOTO_CACHE_VERSION, entries: kept });
  writeQueue = writeQueue.then(async () => {
    try {
      await fs.promises.mkdir(path.dirname(file), { recursive: true });
      const tmp = file + ".tmp";
      await fs.promises.writeFile(tmp, data, "utf8");
      await fs.promises.rename(tmp, file);
    } catch { /* the cache is best effort: a check still works without it */ }
  });
  return writeQueue;
}
