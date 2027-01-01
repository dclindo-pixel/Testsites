// Reads file attributes: size, type, media length, quality (resolution,
// codec, bitrate...), document pages/words and image dimensions.
// No external tools needed. Everything is parsed from the file bytes.

import fs from "node:fs";
import zlib from "node:zlib";

const CATEGORY_BY_EXT = new Map();
function addExts(category, exts) {
  for (const e of exts) CATEGORY_BY_EXT.set(e, category);
}
addExts("video", [".mp4", ".mkv", ".mov", ".avi", ".wmv", ".flv", ".webm", ".m4v", ".mpg", ".mpeg", ".ts", ".m2ts", ".3gp", ".ogv"]);
addExts("audio", [".mp3", ".wav", ".flac", ".ogg", ".oga", ".opus", ".m4a", ".aac", ".wma", ".aiff", ".aif", ".mid", ".midi"]);
addExts("document", [".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".txt", ".md", ".rtf", ".csv", ".odt", ".ods", ".odp", ".json", ".xml", ".log", ".epub"]);
addExts("image", [".jpg", ".jpeg", ".png", ".gif", ".bmp", ".webp", ".tif", ".tiff", ".heic", ".svg"]);
addExts("archive", [".zip", ".rar", ".7z", ".tar", ".gz", ".bz2", ".xz", ".iso"]);

const TEXT_EXTS = new Set([".txt", ".md", ".csv", ".log", ".json", ".xml", ".srt", ".vtt"]);

export const TYPE_LABELS = {
  video: "Video",
  audio: "Audio",
  document: "Document",
  image: "Image",
  archive: "Archive",
  other: "Other",
};

export function categoryOf(ext) {
  return CATEGORY_BY_EXT.get(ext.toLowerCase()) || "other";
}

export function typeLabel(ext) {
  const cat = categoryOf(ext);
  const e = ext.replace(".", "").toUpperCase() || "FILE";
  return `${TYPE_LABELS[cat]} \u00b7 ${e}`;
}

// Quality classes for video (and image) sizes: 480p, 720p, 1080p, 1440p, 4K, 8K.
// The shorter side decides the class, so 1080x1920 (portrait) is 1080p.
const RES_CLASSES = [
  { min: 4320, bucket: "4320p", short: "8K", name: "8K (4320p)" },
  { min: 2160, bucket: "2160p", short: "4K", name: "4K (2160p)" },
  { min: 1440, bucket: "1440p", short: "1440p", name: "1440p (QHD)" },
  { min: 1080, bucket: "1080p", short: "1080p", name: "1080p (Full HD)" },
  { min: 720, bucket: "720p", short: "720p", name: "720p (HD)" },
  { min: 480, bucket: "480p", short: "480p", name: "480p (SD)" },
];

export function resolutionInfo(width, height) {
  if (!width || !height) return { bucket: "", label: "" };
  const h = Math.min(width, height);
  for (const c of RES_CLASSES) if (h >= c.min) return { bucket: c.bucket, label: c.short };
  return { bucket: "other", label: `${h}p` };
}

export function resolutionName(bucket) {
  const c = RES_CLASSES.find((x) => x.bucket === bucket);
  return c ? c.name : "";
}

// ------------------------------------------------------------------ io helpers

function readAt(fd, pos, len) {
  if (len <= 0) return Buffer.alloc(0);
  const buf = Buffer.alloc(len);
  const n = fs.readSync(fd, buf, 0, len, pos);
  return buf.subarray(0, n);
}

// ------------------------------------------------------------------ MP4 / MOV

function* boxes(buf, start = 0, end = buf.length) {
  let pos = start;
  while (pos + 8 <= end) {
    let size = buf.readUInt32BE(pos);
    const type = buf.toString("latin1", pos + 4, pos + 8);
    let headerLen = 8;
    if (size === 1) {
      if (pos + 16 > end) break;
      size = Number(buf.readBigUInt64BE(pos + 8));
      headerLen = 16;
    } else if (size === 0) {
      size = end - pos;
    }
    if (size < headerLen || pos + size > end) break;
    yield { type, start: pos, payloadStart: pos + headerLen, end: pos + size };
    pos += size;
  }
}

const CODEC_NAMES = {
  avc1: "H.264", avc3: "H.264", hvc1: "H.265", hev1: "H.265", mp4v: "MPEG-4",
  av01: "AV1", vp09: "VP9", vp08: "VP8", apch: "ProRes", jpeg: "Motion JPEG",
  mp4a: "AAC", alac: "ALAC", Opus: "Opus", opus: "Opus", sowt: "PCM", twos: "PCM",
  lpcm: "PCM", "ac-3": "AC-3", "ec-3": "E-AC-3", fLaC: "FLAC", flac: "FLAC",
};

function parseMp4(fd, size) {
  let moov = null;
  let pos = 0;
  while (pos + 8 <= size) {
    const hdr = readAt(fd, pos, 16);
    if (hdr.length < 8) break;
    let boxSize = hdr.readUInt32BE(0);
    const type = hdr.toString("latin1", 4, 8);
    let headerLen = 8;
    if (boxSize === 1) {
      if (hdr.length < 16) break;
      boxSize = Number(hdr.readBigUInt64BE(8));
      headerLen = 16;
    } else if (boxSize === 0) {
      boxSize = size - pos;
    }
    if (boxSize < headerLen) break;
    if (type === "moov") {
      moov = readAt(fd, pos + headerLen, boxSize - headerLen);
      break;
    }
    pos += boxSize;
  }
  if (!moov || moov.length < 16) return null;

  const out = { format: "MP4", durationSec: 0, width: 0, height: 0, hasVideo: false, hasAudio: false, videoCodec: "", audioCodec: "" };

  for (const b of boxes(moov)) {
    if (b.type === "mvhd") {
      const p = b.payloadStart;
      const version = moov[p];
      let timescale, duration;
      if (version === 1) {
        timescale = moov.readUInt32BE(p + 20);
        duration = Number(moov.readBigUInt64BE(p + 24));
      } else {
        timescale = moov.readUInt32BE(p + 12);
        duration = moov.readUInt32BE(p + 16);
      }
      if (timescale > 0) out.durationSec = duration / timescale;
    } else if (b.type === "trak") {
      let tw = 0, th = 0, handler = "", codec = "", aChannels = 0, aRate = 0;
      for (const c of boxes(moov, b.payloadStart, b.end)) {
        if (c.type === "tkhd") {
          const full = moov.subarray(c.start, c.end);
          tw = full.readUInt32BE(full.length - 8) / 65536;
          th = full.readUInt32BE(full.length - 4) / 65536;
        } else if (c.type === "mdia") {
          for (const m of boxes(moov, c.payloadStart, c.end)) {
            if (m.type === "hdlr") {
              handler = moov.toString("latin1", m.payloadStart + 8, m.payloadStart + 12);
            } else if (m.type === "minf") {
              for (const mi of boxes(moov, m.payloadStart, m.end)) {
                if (mi.type !== "stbl") continue;
                for (const st of boxes(moov, mi.payloadStart, mi.end)) {
                  if (st.type !== "stsd") continue;
                  const entry = st.payloadStart + 8;
                  const fourcc = moov.toString("latin1", entry + 4, entry + 8);
                  if (/^[\x20-\x7e]{4}$/.test(fourcc)) codec = CODEC_NAMES[fourcc] || fourcc.trim();
                  if (handler === "soun" && entry + 36 <= moov.length) {
                    aChannels = moov.readUInt16BE(entry + 24);
                    aRate = moov.readUInt32BE(entry + 32) / 65536;
                  }
                }
              }
            }
          }
        }
      }
      if (handler === "vide") {
        out.hasVideo = true;
        if (tw > out.width) { out.width = Math.round(tw); out.height = Math.round(th); }
        if (codec) out.videoCodec = codec;
      } else if (handler === "soun") {
        out.hasAudio = true;
        if (codec) out.audioCodec = codec;
        if (aChannels) out.channels = aChannels;
        if (aRate) out.sampleRate = Math.round(aRate);
      }
    }
  }
  if (!out.hasVideo && !out.hasAudio) return null;
  return out;
}

// ------------------------------------------------------------------ MKV / WebM

const EBML_CONTAINERS = new Set([0x1a45dfa3, 0x18538067, 0x1549a966, 0x1654ae6b, 0xae, 0xe0, 0xe1]);
const CODEC_MAP_MKV = {
  "V_MPEG4/ISO/AVC": "H.264", "V_MPEGH/ISO/HEVC": "H.265", "V_VP9": "VP9", "V_VP8": "VP8",
  "V_AV1": "AV1", "V_MPEG2": "MPEG-2", "V_MS/VFW/FOURCC": "AVI codec",
  "A_AAC": "AAC", "A_OPUS": "Opus", "A_VORBIS": "Vorbis", "A_MPEG/L3": "MP3",
  "A_FLAC": "FLAC", "A_PCM/INT/LIT": "PCM", "A_AC3": "AC-3", "A_EAC3": "E-AC-3",
};

function parseMkv(buf) {
  const out = { format: "MKV", durationSec: 0, width: 0, height: 0, hasVideo: false, hasAudio: false, videoCodec: "", audioCodec: "" };
  let timecodeScale = 1000000;
  let durationRaw = 0;
  let pos = 0;
  let currentType = 0;

  function readId() {
    if (pos >= buf.length) return null;
    const first = buf[pos];
    let len = 1, mask = 0x80;
    while (len <= 4 && !(first & mask)) { mask >>= 1; len++; }
    if (len > 4 || pos + len > buf.length) return null;
    let id = 0;
    for (let i = 0; i < len; i++) id = id * 256 + buf[pos + i];
    pos += len;
    return id;
  }
  function readSize() {
    if (pos >= buf.length) return null;
    const first = buf[pos];
    let len = 1, mask = 0x80;
    while (len <= 8 && !(first & mask)) { mask >>= 1; len++; }
    if (len > 8 || pos + len > buf.length) return null;
    let val = first & (mask - 1);
    let unknown = val === mask - 1;
    for (let i = 1; i < len; i++) {
      val = val * 256 + buf[pos + i];
      if (buf[pos + i] !== 0xff) unknown = false;
    }
    pos += len;
    return unknown ? Infinity : val;
  }
  function readUInt(start, end) {
    let v = 0;
    for (let i = start; i < end && i < start + 8; i++) v = v * 256 + buf[i];
    return v;
  }
  function readFloat(start, end) {
    const len = end - start;
    if (len === 4) return buf.readFloatBE(start);
    if (len === 8) return buf.readDoubleBE(start);
    return 0;
  }
  function leaf(id, start, end) {
    switch (id) {
      case 0x2ad7b1: timecodeScale = readUInt(start, end) || 1000000; break;
      case 0x4489: durationRaw = readFloat(start, end); break;
      case 0xb0: out.width = readUInt(start, end); out.hasVideo = true; break;
      case 0xba: out.height = readUInt(start, end); out.hasVideo = true; break;
      case 0x83: currentType = readUInt(start, end); break;
      case 0x86: {
        const raw = buf.toString("latin1", start, Math.min(end, start + 64)).replace(/\0+$/, "");
        const nice = CODEC_MAP_MKV[raw] || raw;
        if (currentType === 1 || raw.startsWith("V_")) { out.hasVideo = true; out.videoCodec = nice; }
        else { out.hasAudio = true; out.audioCodec = nice; }
        break;
      }
      case 0x9f: out.hasAudio = true; out.channels = readUInt(start, end); break;
      case 0xb5: out.hasAudio = true; out.sampleRate = Math.round(readFloat(start, end)); break;
    }
  }
  function walk(start, end) {
    pos = start;
    while (pos < end) {
      const id = readId();
      if (id === null) return;
      const sz = readSize();
      if (sz === null) return;
      const dataStart = pos;
      const dataEnd = sz === Infinity ? end : Math.min(end, dataStart + sz);
      if (dataEnd <= dataStart && !EBML_CONTAINERS.has(id)) { pos = dataEnd; continue; }
      if (id === 0x1f43b675) return; // first Cluster: stop
      if (EBML_CONTAINERS.has(id)) walk(dataStart, dataEnd);
      else leaf(id, dataStart, dataEnd);
      // Unknown or zero size: move on by one byte so we never loop forever.
      pos = dataEnd > dataStart ? dataEnd : dataStart + 1;
    }
  }
  try { walk(0, buf.length); } catch { /* keep what we have */ }

  if (durationRaw > 0) out.durationSec = (durationRaw * timecodeScale) / 1e9;
  if (!out.hasVideo && !out.hasAudio) return null;
  out.format = out.videoCodec === "VP9" || out.videoCodec === "VP8" ? "WebM" : "MKV";
  return out;
}

// ------------------------------------------------------------------ AVI

function parseAvi(buf) {
  const out = { format: "AVI", durationSec: 0, width: 0, height: 0, hasVideo: false, hasAudio: false, videoCodec: "", audioCodec: "" };
  const idx = buf.indexOf("avih", 0, "latin1");
  if (idx < 0 || idx + 8 + 40 > buf.length) return null;
  const p = idx + 8;
  const microPerFrame = buf.readUInt32LE(p);
  const totalFrames = buf.readUInt32LE(p + 16);
  out.width = buf.readUInt32LE(p + 32);
  out.height = buf.readUInt32LE(p + 36);
  out.hasVideo = out.width > 0 && out.height > 0;
  if (microPerFrame > 0) out.durationSec = (microPerFrame * totalFrames) / 1e6;
  if (buf.indexOf("auds", 0, "latin1") >= 0) out.hasAudio = true;
  const vids = buf.indexOf("vids", 0, "latin1");
  if (vids >= 0) {
    const strf = buf.indexOf("strf", vids, "latin1");
    if (strf >= 0 && strf + 24 <= buf.length) {
      const fourcc = buf.toString("latin1", strf + 8 + 16, strf + 8 + 20);
      const map = { FMP4: "MPEG-4", DIVX: "MPEG-4", DX50: "MPEG-4", XVID: "MPEG-4", H264: "H.264", X264: "H.264", AVC1: "H.264", HEVC: "H.265", MJPG: "Motion JPEG", MPG4: "MPEG-4" };
      out.videoCodec = map[fourcc.toUpperCase()] || fourcc.trim();
    }
  }
  if (buf.indexOf("auds", 0, "latin1") >= 0) {
    const auds = buf.indexOf("auds", 0, "latin1");
    const strf = buf.indexOf("strf", auds, "latin1");
    if (strf >= 0 && strf + 20 <= buf.length) {
      out.channels = buf.readUInt16LE(strf + 8 + 2);
      out.sampleRate = buf.readUInt32LE(strf + 8 + 4);
    }
  }
  return out;
}

// ------------------------------------------------------------------ MP3

const MP3_BITRATES = {
  1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320], // layer 3, MPEG1
  2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],     // layer 3, MPEG2/2.5
};
const MP3_RATES = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };

function parseMp3(fd, size) {
  let start = 0;
  const head = readAt(fd, 0, 10);
  if (head.length === 10 && head.toString("latin1", 0, 3) === "ID3") {
    const tagSize = ((head[6] & 0x7f) << 21) | ((head[7] & 0x7f) << 14) | ((head[8] & 0x7f) << 7) | (head[9] & 0x7f);
    start = 10 + tagSize;
  }
  const buf = readAt(fd, start, Math.min(size - start, 256 * 1024));
  let off = 0;
  while (off + 4 <= buf.length) {
    if (buf[off] === 0xff && (buf[off + 1] & 0xe0) === 0xe0) {
      const b1 = buf[off + 1], b2 = buf[off + 2];
      const version = (b1 >> 3) & 3; // 3=MPEG1, 2=MPEG2, 0=MPEG2.5
      const layer = (b1 >> 1) & 3;   // 1 = layer 3
      const bitrateIdx = (b2 >> 4) & 0xf;
      const rateIdx = (b2 >> 2) & 3;
      if (version !== 1 && layer === 1 && bitrateIdx > 0 && bitrateIdx < 15 && rateIdx < 3) {
        const table = version === 3 ? MP3_BITRATES[1] : MP3_BITRATES[2];
        const bitrate = table[bitrateIdx];
        const sampleRate = (MP3_RATES[version] || MP3_RATES[3])[rateIdx];
        const mode = (buf[off + 3] >> 6) & 3;
        const channels = mode === 3 ? 1 : 2;
        const samplesPerFrame = version === 3 ? 1152 : 576;
        // Xing / Info header gives the exact frame count.
        let durationSec = 0;
        const sideLen = version === 3 ? (channels === 1 ? 17 : 32) : (channels === 1 ? 9 : 17);
        const xingPos = off + 4 + sideLen;
        if (buf.toString("latin1", xingPos, xingPos + 4) === "Xing" || buf.toString("latin1", xingPos, xingPos + 4) === "Info") {
          const flags = buf.readUInt32BE(xingPos + 4);
          if (flags & 1) {
            const frames = buf.readUInt32BE(xingPos + 8);
            durationSec = (frames * samplesPerFrame) / sampleRate;
          }
        }
        if (!durationSec) {
          const audioBytes = Math.max(0, size - start - 128);
          durationSec = (audioBytes * 8) / (bitrate * 1000);
        }
        return {
          format: "MP3", durationSec, hasAudio: true, hasVideo: false,
          videoCodec: "", audioCodec: "MP3", bitrateKbps: bitrate,
          channels, sampleRate, width: 0, height: 0,
        };
      }
    }
    off++;
  }
  return null;
}

// ------------------------------------------------------------------ WAV

function parseWav(buf) {
  if (buf.toString("latin1", 0, 4) !== "RIFF" || buf.toString("latin1", 8, 12) !== "WAVE") return null;
  let pos = 12;
  let sampleRate = 0, byteRate = 0, channels = 0, bits = 0, dataSize = 0;
  while (pos + 8 <= buf.length) {
    const id = buf.toString("latin1", pos, pos + 4);
    let sz = buf.readUInt32LE(pos + 4);
    const p = pos + 8;
    if (id === "fmt " && p + 16 <= buf.length) {
      channels = buf.readUInt16LE(p + 2);
      sampleRate = buf.readUInt32LE(p + 4);
      byteRate = buf.readUInt32LE(p + 8);
      bits = buf.readUInt16LE(p + 14);
    } else if (id === "data") {
      dataSize = Math.min(sz, buf.length - p);
    }
    if (sz === 0xffffffff) sz = buf.length - p;
    pos = p + sz + (sz % 2);
  }
  if (!sampleRate) return null;
  return {
    format: "WAV", durationSec: byteRate ? dataSize / byteRate : 0,
    hasAudio: true, hasVideo: false, videoCodec: "", audioCodec: "PCM",
    bitrateKbps: Math.round((byteRate * 8) / 1000), channels, sampleRate, bitsPerSample: bits,
    width: 0, height: 0,
  };
}

// ------------------------------------------------------------------ FLAC

function parseFlac(buf) {
  if (buf.toString("latin1", 0, 4) !== "fLaC" || buf.length < 42) return null;
  // STREAMINFO starts with a 4-byte block header, then its payload at offset 8.
  const p = 8;
  const v = buf.readBigUInt64BE(p + 10);
  const sampleRate = Number((v >> 44n) & 0xfffffn);
  const channels = Number((v >> 41n) & 0x7n) + 1;
  const bits = Number((v >> 36n) & 0x1fn) + 1;
  const totalSamples = Number(v & 0xfffffffffn);
  return {
    format: "FLAC", durationSec: sampleRate ? totalSamples / sampleRate : 0,
    hasAudio: true, hasVideo: false, videoCodec: "", audioCodec: "FLAC",
    channels, sampleRate, bitsPerSample: bits, width: 0, height: 0,
  };
}

// ------------------------------------------------------------------ OGG (Vorbis / Opus)

function parseOgg(fd, size) {
  const head = readAt(fd, 0, Math.min(size, 65536));
  if (head.toString("latin1", 0, 4) !== "OggS") return null;
  const out = { format: "OGG", durationSec: 0, hasAudio: true, hasVideo: false, videoCodec: "", audioCodec: "", channels: 0, sampleRate: 0, width: 0, height: 0 };
  const vi = head.indexOf("\x01vorbis", 0, "latin1");
  const oi = head.indexOf("OpusHead", 0, "latin1");
  let rate = 0;
  if (vi >= 0) {
    out.audioCodec = "Vorbis";
    out.channels = head[vi + 11];
    rate = head.readUInt32LE(vi + 12);
    out.sampleRate = rate;
  } else if (oi >= 0) {
    out.audioCodec = "Opus";
    out.channels = head[oi + 9];
    rate = 48000;
    out.sampleRate = head.readUInt32LE(oi + 12) || 48000;
  } else {
    return null;
  }
  // Last page holds the total sample count (granule position).
  const tailStart = Math.max(0, size - 65536);
  const tail = readAt(fd, tailStart, Math.min(size - tailStart, 65536));
  const li = tail.lastIndexOf("OggS", "latin1");
  if (li >= 0 && li + 14 <= tail.length) {
    const granule = Number(tail.readBigUInt64LE(li + 6));
    if (granule > 0 && rate > 0) out.durationSec = granule / rate;
  }
  return out;
}

// ------------------------------------------------------------------ images

function parseImageHeader(buf, ext) {
  const out = { hasVideo: false, hasAudio: false, videoCodec: "", audioCodec: "", durationSec: 0, width: 0, height: 0 };
  try {
    if (ext === ".png" && buf.length >= 24 && buf.readUInt32BE(0) === 0x89504e47) {
      out.format = "PNG";
      out.width = buf.readUInt32BE(16);
      out.height = buf.readUInt32BE(20);
      return out;
    }
    if ((ext === ".gif") && buf.toString("latin1", 0, 3) === "GIF") {
      out.format = "GIF";
      out.width = buf.readUInt16LE(6);
      out.height = buf.readUInt16LE(8);
      return out;
    }
    if (ext === ".bmp" && buf.toString("latin1", 0, 2) === "BM" && buf.length >= 26) {
      out.format = "BMP";
      out.width = Math.abs(buf.readInt32LE(18));
      out.height = Math.abs(buf.readInt32LE(22));
      return out;
    }
    if (ext === ".jpg" || ext === ".jpeg") {
      if (buf[0] !== 0xff || buf[1] !== 0xd8) return null;
      let pos = 2;
      while (pos + 9 < buf.length) {
        if (buf[pos] !== 0xff) { pos++; continue; }
        const marker = buf[pos + 1];
        if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) { pos += 2; continue; }
        if (pos + 4 > buf.length) break;
        const len = buf.readUInt16BE(pos + 2);
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
          if (pos + 9 > buf.length) break;
          out.format = "JPEG";
          out.height = buf.readUInt16BE(pos + 5);
          out.width = buf.readUInt16BE(pos + 7);
          return out;
        }
        pos += 2 + len;
      }
      return { ...out, format: "JPEG" };
    }
    if (ext === ".webp" && buf.toString("latin1", 0, 4) === "RIFF" && buf.toString("latin1", 8, 12) === "WEBP") {
      out.format = "WebP";
      const chunk = buf.toString("latin1", 12, 16);
      if (chunk === "VP8X" && buf.length >= 30) {
        out.width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
        out.height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
      } else if (chunk === "VP8 " && buf.length >= 30) {
        out.width = buf.readUInt16LE(26) & 0x3fff;
        out.height = buf.readUInt16LE(28) & 0x3fff;
      } else if (chunk === "VP8L" && buf.length >= 25) {
        const b = buf.readUInt32LE(21);
        out.width = (b & 0x3fff) + 1;
        out.height = ((b >> 14) & 0x3fff) + 1;
      }
      return out;
    }
  } catch { /* fall through */ }
  return null;
}

// ------------------------------------------------------------------ documents

function readZipEntry(buf, wanted) {
  // Minimal ZIP reader (no ZIP64). Returns the uncompressed bytes or null.
  let eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]), buf.length - 22, "latin1");
  if (eocd < 0) return null;
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  for (let i = 0; i < count && off + 46 <= buf.length; i++) {
    if (buf.readUInt32BE(off) !== 0x504b0102) break;
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.toString("utf8", off + 46, off + 46 + nameLen);
    if (name === wanted && localOff + 30 <= buf.length) {
      const lNameLen = buf.readUInt16LE(localOff + 26);
      const lExtraLen = buf.readUInt16LE(localOff + 28);
      const dataStart = localOff + 30 + lNameLen + lExtraLen;
      const data = buf.subarray(dataStart, dataStart + compSize);
      try {
        return method === 0 ? Buffer.from(data) : zlib.inflateRawSync(data);
      } catch {
        return null;
      }
    }
    off += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

function parseOfficeXml(buf) {
  const app = readZipEntry(buf, "docProps/app.xml");
  if (!app) return null;
  const xml = app.toString("utf8");
  const num = (tag) => {
    const m = xml.match(new RegExp(`<${tag}>\\s*(\\d+)\\s*</${tag}>`));
    return m ? Number(m[1]) : 0;
  };
  const out = { format: "Office", pages: num("Pages") || 0, words: num("Words") || 0 };
  const appName = xml.match(/<Application>([^<]+)<\/Application>/);
  if (appName) out.format = appName[1].replace(/\s*\d+(\.\d+)*$/, "").trim() || "Office";
  return out;
}

function parsePdf(buf) {
  const text = buf.toString("latin1");
  let pages = 0;
  const counts = text.match(/\/Count\s+(\d+)/g);
  if (counts) {
    for (const c of counts) pages = Math.max(pages, Number(c.replace(/\D+/g, "")));
  }
  if (!pages) {
    const m = text.match(/\/Type\s*\/Page\b(?!s)/g);
    if (m) pages = m.length;
  }
  return { format: "PDF", pages };
}

// True for every character that the regex \s matches (ECMAScript whitespace).
function isSpaceCode(c) {
  if (c < 128) return c === 32 || (c >= 9 && c <= 13);
  return c === 0xa0 || c === 0x1680 || (c >= 0x2000 && c <= 0x200a) || c === 0x2028 || c === 0x2029 || c === 0x202f || c === 0x205f || c === 0x3000 || c === 0xfeff;
}

// Count lines and words in one pass. Same result as split(/\r\n|\r|\n/) and
// match(/[^\s]+/g), but it does not make a large list of every word.
function textStats(buf) {
  const text = buf.toString("utf8");
  if (text.length === 0) return { lines: 0, words: 0 };
  let lines = 1;
  let words = 0;
  let inWord = false;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 10) lines++;
    else if (c === 13 && text.charCodeAt(i + 1) !== 10) lines++;
    if (isSpaceCode(c)) inWord = false;
    else if (!inWord) { words++; inWord = true; }
  }
  return { lines, words };
}

// ------------------------------------------------------------------ main

/**
 * Analyze one file and return its extra attributes.
 * Returns {} when nothing can be read.
 */
export function analyzeFile(filePath, ext, size) {
  if (process.platform === "win32" && /^[A-Za-z]:/.test(filePath) && !filePath.startsWith("\\\\?\\")) filePath = "\\\\?\\" + filePath;
  const e = ext.toLowerCase();
  const cat = categoryOf(e);
  const info = {};
  let fd = -1;
  try {
    if (cat === "video" || cat === "audio") {
      fd = fs.openSync(filePath, "r");
      let got = null;
      if (e === ".mp4" || e === ".mov" || e === ".m4v" || e === ".m4a" || e === ".3gp") got = parseMp4(fd, size);
      else if (e === ".mkv" || e === ".webm") {
        const head = readAt(fd, 0, Math.min(size, 4 * 1024 * 1024));
        got = parseMkv(head);
      } else if (e === ".avi") {
        const head = readAt(fd, 0, Math.min(size, 1024 * 1024));
        got = parseAvi(head);
      } else if (e === ".mp3") got = parseMp3(fd, size);
      else if (e === ".wav") {
        const head = readAt(fd, 0, Math.min(size, 1024 * 1024));
        got = parseWav(head);
      } else if (e === ".flac") {
        const head = readAt(fd, 0, Math.min(size, 65536));
        got = parseFlac(head);
      } else if (e === ".ogg" || e === ".oga" || e === ".opus") got = parseOgg(fd, size);

      if (got) {
        if (got.durationSec > 0 && size > 0) {
          got.bitrateKbps = got.bitrateKbps || Math.round((size * 8) / got.durationSec / 1000);
        }
        Object.assign(info, got);
        info.format = got.format || (cat === "video" ? "Video" : "Audio");
        // m4a files can hold only audio, even when renamed to .mp4.
        if (!got.hasVideo) info.format = e === ".m4a" ? "M4A" : e === ".mp4" ? "MP4 (audio only)" : e.replace(".", "").toUpperCase();
      } else {
        info.format = e.replace(".", "").toUpperCase();
      }
    } else if (cat === "image") {
      fd = fs.openSync(filePath, "r");
      const head = readAt(fd, 0, Math.min(size, 1024 * 1024));
      const got = parseImageHeader(head, e);
      if (got) {
        Object.assign(info, got);
        info.format = got.format || e.replace(".", "").toUpperCase();
      } else {
        info.format = e.replace(".", "").toUpperCase();
      }
    } else if (cat === "document") {
      fd = fs.openSync(filePath, "r");
      if (e === ".pdf") {
        Object.assign(info, parsePdf(readAt(fd, 0, Math.min(size, 30 * 1024 * 1024))));
      } else if (e === ".docx" || e === ".xlsx" || e === ".pptx" || e === ".odt" || e === ".ods" || e === ".odp") {
        const buf = readAt(fd, 0, Math.min(size, 30 * 1024 * 1024));
        let got = parseOfficeXml(buf);
        if (!got) {
          got = { format: e.replace(".", "").toUpperCase() };
          if (e === ".odt" || e === ".ods" || e === ".odp") {
            const meta = readZipEntry(buf, "meta.xml");
            if (meta) {
              const m = meta.toString("utf8").match(/<meta:page-count>(\d+)<\/meta:page-count>/);
              if (m) got.pages = Number(m[1]);
            }
          }
        }
        Object.assign(info, got);
      } else if (TEXT_EXTS.has(e)) {
        const stats = textStats(readAt(fd, 0, Math.min(size, 2 * 1024 * 1024)));
        info.format = e === ".md" ? "Markdown" : e.replace(".", "").toUpperCase();
        info.lines = stats.lines;
        info.words = stats.words;
      } else {
        info.format = e.replace(".", "").toUpperCase();
      }
    } else {
      info.format = e.replace(".", "").toUpperCase() || "File";
    }
  } catch {
    if (!info.format) info.format = ext.replace(".", "").toUpperCase() || "File";
  } finally {
    if (fd >= 0) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
  return info;
}

// ------------------------------------------------------------------ formatting

export function formatDuration(sec) {
  if (!sec || !isFinite(sec) || sec <= 0) return "";
  const s = Math.round(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
  return `${m}:${String(r).padStart(2, "0")}`;
}

/** Short text for the "Quality" column. */
export function qualityText(ext, info) {
  const cat = categoryOf(ext);
  const parts = [];
  if (cat === "video" || cat === "audio") {
    if (info.width && info.height) {
      const res = resolutionInfo(info.width, info.height);
      parts.push(`${info.width}\u00d7${info.height}${res.label ? ` (${res.label})` : ""}`);
    }
    const codec = info.hasVideo ? info.videoCodec : info.audioCodec;
    if (codec) parts.push(codec);
    if (!info.hasVideo) {
      if (info.bitrateKbps) parts.push(`${info.bitrateKbps} kbps`);
      if (info.sampleRate) parts.push(`${(info.sampleRate / 1000).toFixed(info.sampleRate % 1000 ? 1 : 0)} kHz`);
      if (info.channels) parts.push(info.channels === 1 ? "Mono" : info.channels === 2 ? "Stereo" : `${info.channels} ch`);
    } else if (info.bitrateKbps) {
      parts.push(info.bitrateKbps >= 1000 ? `${(info.bitrateKbps / 1000).toFixed(1)} Mbps` : `${info.bitrateKbps} kbps`);
    }
  } else if (cat === "image") {
    if (info.width && info.height) {
      const res = resolutionInfo(info.width, info.height);
      parts.push(`${info.width}\u00d7${info.height}${res.label ? ` (${res.label})` : ""}`);
    }
    if (info.format) parts.push(info.format);
  } else if (cat === "document") {
    if (info.format) parts.push(info.format);
    if (info.pages) parts.push(`${info.pages} page${info.pages === 1 ? "" : "s"}`);
    if (info.lines) parts.push(`${info.lines.toLocaleString("en-US")} lines`);
    else if (info.words) parts.push(`${info.words.toLocaleString("en-US")} words`);
  } else if (info.format) {
    parts.push(info.format);
  }
  return parts.join(" \u00b7 ");
}

export function formatSize(bytes) {
  if (bytes === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const v = bytes / Math.pow(1024, i);
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(v >= 10 ? 1 : 2)} ${units[i]}`;
}
