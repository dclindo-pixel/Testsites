// Small data files kept between runs: the hash cache for scans.

import fs from "node:fs";
import path from "node:path";

export const HASH_CACHE_VERSION = 1;
// Entries not used for this long are dropped when the cache is saved.
const HASH_CACHE_MAX_AGE_MS = 180 * 24 * 60 * 60 * 1000;
// Saves run one after another, so two scans never write the same temp file.
let writeQueue = Promise.resolve();

/** Read the hash cache file. Returns { [path]: { size, mtime, quick, full, at, info?, corrupt? } }.
 * info and corrupt hold the saved file details and health check result for the scan. */
export function loadHashCache(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    if (data && data.version === HASH_CACHE_VERSION && data.entries && typeof data.entries === "object") return data.entries;
  } catch { /* first run, or the file is damaged: start with an empty cache */ }
  return {};
}

/** True when a cache entry still matches the file: same size and the same modified time. */
export function hashCacheMatches(entry, size, mtimeMs) {
  return !!entry && entry.size === size && entry.mtime === mtimeMs;
}

/**
 * Write the hash cache file in the background. Older entries are dropped.
 * Writes a temp file first, so a broken file never replaces a good one.
 * Never throws: the cache is best effort.
 */
export function saveHashCache(file, entries) {
  const now = Date.now();
  const kept = {};
  for (const [p, e] of Object.entries(entries)) {
    if (!e || typeof e !== "object") continue;
    if (!Number.isFinite(e.mtime) || !Number.isFinite(e.at)) continue;
    if (now - e.at > HASH_CACHE_MAX_AGE_MS) continue;
    kept[p] = e;
  }
  const data = JSON.stringify({ version: HASH_CACHE_VERSION, entries: kept });
  writeQueue = writeQueue.then(async () => {
    try {
      await fs.promises.mkdir(path.dirname(file), { recursive: true });
      const tmp = file + ".tmp";
      await fs.promises.writeFile(tmp, data, "utf8");
      await fs.promises.rename(tmp, file);
    } catch { /* the cache is best effort: a scan still works without it */ }
  });
  return writeQueue;
}
