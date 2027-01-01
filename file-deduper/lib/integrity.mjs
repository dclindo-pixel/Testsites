// Quick file health check. It looks for bad headers, missing end markers and
// cut-short files. It is not a full repair tool.

import fs from "node:fs";

const TAIL_BYTES = 64 * 1024;
const HEAD_BYTES = 64 * 1024;

function openPath(p) {
  const s = String(p || "");
  if (process.platform === "win32" && /^[A-Za-z]:/.test(s) && !s.startsWith("\\\\?\\")) return "\\\\?\\" + s;
  return s;
}

function bytesEqual(buf, offset, arr) {
  if (!buf || buf.length < offset + arr.length) return false;
  for (let i = 0; i < arr.length; i++) if (buf[offset + i] !== arr[i]) return false;
  return true;
}
const ascii = (s) => [...Buffer.from(s, "latin1")];
const findBytes = (buf, arr) => {
  if (!buf || !arr.length || buf.length < arr.length) return -1;
  outer: for (let i = 0; i <= buf.length - arr.length; i++) {
    for (let j = 0; j < arr.length; j++) if (buf[i + j] !== arr[j]) continue outer;
    return i;
  }
  return -1;
};
const textTail = (buf) => buf.toString("latin1");

// Extensions this check can judge. Other files (text, programs, data) are not
// opened here: there is nothing to test, so the read would be wasted.
const CHECKED_EXTS = new Set([
  ".png", ".jpg", ".jpeg", ".gif", ".bmp", ".webp", ".tif", ".tiff",
  ".mp4", ".mov", ".m4v", ".m4a", ".3gp", ".mkv", ".webm", ".avi",
  ".mp3", ".wav", ".flac", ".ogg", ".oga", ".opus",
  ".pdf", ".docx", ".xlsx", ".pptx", ".odt", ".ods", ".odp", ".epub", ".doc", ".xls", ".ppt",
  ".zip", ".gz", ".tgz", ".rar", ".7z",
]);

/**
 * Return a short reason when the file looks damaged, or null when it looks OK.
 * info is the result of analyzeFile (width, height, durationSec and so on).
 */
export function checkFileHealth(filePath, ext, size, info = {}) {
  const e = String(ext || "").toLowerCase();
  if (!CHECKED_EXTS.has(e)) return null;
  let fd = -1;
  try {
    fd = fs.openSync(openPath(filePath), "r");
    const headLen = Math.min(HEAD_BYTES, size);
    const tailLen = Math.min(TAIL_BYTES, size);
    const head = Buffer.allocUnsafe(Math.max(0, headLen));
    const tail = Buffer.allocUnsafe(Math.max(0, tailLen));
    if (headLen > 0) fs.readSync(fd, head, 0, headLen, 0);
    if (tailLen > 0) fs.readSync(fd, tail, 0, tailLen, Math.max(0, size - tailLen));
    const tailText = textTail(tail);

    const badHeader = (what) => `The ${what} header is bad. This is not a valid ${what} file, or it is damaged.`;
    const cutShort = "The file is cut short. The end marker is missing.";

    // Images
    if ([".png", ".jpg", ".jpeg", ".gif", ".bmp", ".webp", ".tif", ".tiff"].includes(e)) {
      if (e === ".png") {
        if (!bytesEqual(head, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return badHeader("PNG image");
        if (!(info.width > 0 && info.height > 0)) return "Image details cannot be read. The header is bad or the file is cut short.";
        if (findBytes(tail, ascii("IEND")) < 0) return cutShort;
      } else if (e === ".jpg" || e === ".jpeg") {
        if (!bytesEqual(head, 0, [0xff, 0xd8])) return badHeader("JPEG image");
        if (!(info.width > 0 && info.height > 0)) return "Image details cannot be read. The header is bad or the file is cut short.";
        if (findBytes(tail, [0xff, 0xd9]) < 0) return cutShort;
      } else if (e === ".gif") {
        if (!(bytesEqual(head, 0, ascii("GIF87a")) || bytesEqual(head, 0, ascii("GIF89a")))) return badHeader("GIF image");
        if (!(info.width > 0 && info.height > 0)) return "Image details cannot be read. The header is bad or the file is cut short.";
        if (findBytes(tail, [0x3b]) < 0) return cutShort;
      } else if (e === ".bmp") {
        if (!bytesEqual(head, 0, ascii("BM"))) return badHeader("BMP image");
        if (!(info.width > 0 && info.height > 0)) return "Image details cannot be read. The header is bad or the file is cut short.";
      } else if (e === ".webp") {
        if (!bytesEqual(head, 0, ascii("RIFF")) || !bytesEqual(head, 8, ascii("WEBP"))) return badHeader("WebP image");
        if (!(info.width > 0 && info.height > 0)) return "Image details cannot be read. The header is bad or the file is cut short.";
      } else if (e === ".tif" || e === ".tiff") {
        if (!(bytesEqual(head, 0, [0x49, 0x49, 0x2a, 0x00]) || bytesEqual(head, 0, [0x4d, 0x4d, 0x00, 0x2a]))) return badHeader("TIFF image");
        if (!(info.width > 0 && info.height > 0)) return "Image details cannot be read. The header is bad or the file is cut short.";
      }
      return null;
    }

    // Video
    if ([".mp4", ".mov", ".m4v", ".m4a", ".3gp", ".mkv", ".webm", ".avi"].includes(e)) {
      if ([".mp4", ".mov", ".m4v", ".m4a", ".3gp"].includes(e)) {
        if (!bytesEqual(head, 4, ascii("ftyp"))) return badHeader("MP4 video");
      } else if (e === ".mkv" || e === ".webm") {
        if (!bytesEqual(head, 0, [0x1a, 0x45, 0xdf, 0xa3])) return badHeader("Matroska video");
      } else if (e === ".avi") {
        if (!bytesEqual(head, 0, ascii("RIFF")) || !bytesEqual(head, 8, ascii("AVI "))) return badHeader("AVI video");
      }
      if (!(info.durationSec > 0)) return "Media details cannot be read. The header is bad or the file is cut short.";
      return null;
    }

    // Audio
    if ([".mp3", ".wav", ".flac", ".ogg", ".oga", ".opus"].includes(e)) {
      if (e === ".mp3") {
        if (!(bytesEqual(head, 0, ascii("ID3")) || bytesEqual(head, 0, [0xff, 0xfb]) || bytesEqual(head, 0, [0xff, 0xf3]) || bytesEqual(head, 0, [0xff, 0xf2]))) return badHeader("MP3 audio");
      } else if (e === ".wav") {
        if (!bytesEqual(head, 0, ascii("RIFF")) || !bytesEqual(head, 8, ascii("WAVE"))) return badHeader("WAV audio");
      } else if (e === ".flac") {
        if (!bytesEqual(head, 0, ascii("fLaC"))) return badHeader("FLAC audio");
      } else {
        if (!bytesEqual(head, 0, ascii("OggS"))) return badHeader("OGG audio");
      }
      if (!(info.durationSec > 0)) return "Media details cannot be read. The header is bad or the file is cut short.";
      return null;
    }

    // Documents
    if ([".pdf"].includes(e)) {
      if (!bytesEqual(head, 0, ascii("%PDF-"))) return badHeader("PDF document");
      if (!tailText.includes("%%EOF")) return cutShort;
      return null;
    }
    if ([".docx", ".xlsx", ".pptx", ".odt", ".ods", ".odp", ".epub"].includes(e)) {
      if (!bytesEqual(head, 0, [0x50, 0x4b, 0x03, 0x04])) return badHeader("Office document");
      if (findBytes(tail, [0x50, 0x4b, 0x05, 0x06]) < 0) return cutShort;
      return null;
    }
    if ([".doc", ".xls", ".ppt"].includes(e)) {
      if (!bytesEqual(head, 0, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return badHeader("Office document");
      return null;
    }

    // Archives
    if ([".zip"].includes(e)) {
      if (!bytesEqual(head, 0, [0x50, 0x4b, 0x03, 0x04]) && !bytesEqual(head, 0, [0x50, 0x4b, 0x05, 0x06])) return badHeader("ZIP archive");
      if (findBytes(tail, [0x50, 0x4b, 0x05, 0x06]) < 0) return cutShort;
      return null;
    }
    if ([".gz", ".tgz"].includes(e)) {
      if (!bytesEqual(head, 0, [0x1f, 0x8b])) return badHeader("GZ archive");
      return null;
    }
    if ([".rar"].includes(e)) {
      if (!bytesEqual(head, 0, ascii("Rar!"))) return badHeader("RAR archive");
      return null;
    }
    if ([".7z"].includes(e)) {
      if (!bytesEqual(head, 0, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) return badHeader("7Z archive");
      return null;
    }
    return null;
  } catch (err) {
    return "Cannot read the file. It may be open in another program or damaged.";
  } finally {
    if (fd >= 0) { try { fs.closeSync(fd); } catch { /* ignore */ } }
  }
}

export function corruptEntry(meta, reason) {
  return {
    id: meta.path || meta.id,
    path: meta.path,
    name: meta.name,
    folder: meta.folder,
    size: meta.size,
    sizeText: meta.sizeText,
    type: meta.type || "",
    ext: meta.ext || "",
    reason,
  };
}
