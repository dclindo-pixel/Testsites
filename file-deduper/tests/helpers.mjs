// Shared helpers for the app tests. Each test gets its own temp copy of the
// app (server.mjs, lib/, public/) and its own port, so nothing in the real
// logs, cache or folders is changed.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

export const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// A free local port. The app checks the 20 ports after its own port for a
// running copy, so test ports are kept 100 apart to avoid false matches when
// test files run at the same time.
function canListen(port) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once("error", () => resolve(false));
    s.listen(port, "127.0.0.1", () => s.close(() => resolve(true)));
  });
}

export async function freePort() {
  for (let i = 0; i < 200; i++) {
    const port = 20080 + Math.floor(Math.random() * 380) * 100;
    if (await canListen(port)) return port;
  }
  throw new Error("No free test port was found.");
}

// Copy the files the server needs into a new temp folder.
export function copyApp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "df-test-app-"));
  for (const name of ["server.mjs", "package.json"]) {
    const src = path.join(APP_DIR, name);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(dir, name));
  }
  for (const sub of ["lib", "public"]) {
    fs.cpSync(path.join(APP_DIR, sub), path.join(dir, sub), { recursive: true });
  }
  return dir;
}

async function waitForPing(base, timeoutMs = 15000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try {
      const res = await fetch(base + "/api/ping", { signal: AbortSignal.timeout(800) });
      if (res.ok) return await res.json();
    } catch { /* not ready yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("The test server did not start.");
}

// Start a temp copy of the app server. Returns helpers to call it and stop it.
export async function startServer(opts = {}) {
  const dir = opts.dir || copyApp();
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const proc = spawn(process.execPath, ["server.mjs", "--no-open"], {
    cwd: dir,
    env: { ...process.env, DEDUPER_PORT: String(port), DEDUPER_HOST: "127.0.0.1", ...(opts.env || {}) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  proc.stdout.on("data", (d) => { out += d.toString(); });
  proc.stderr.on("data", (d) => { out += d.toString(); });
  try {
    await waitForPing(base);
  } catch (err) {
    try { proc.kill(); } catch { /* ignore */ }
    throw new Error(err.message + "\nServer output:\n" + out);
  }
  const server = {
    dir,
    port,
    base,
    proc,
    output: () => out,
    async get(p) {
      const res = await fetch(base + p);
      let body = null;
      try { body = await res.json(); } catch { /* not JSON */ }
      return { status: res.status, body };
    },
    async post(p, payload) {
      const res = await fetch(base + p, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload || {}),
      });
      let body = null;
      try { body = await res.json(); } catch { /* not JSON */ }
      return { status: res.status, body };
    },
    action(payload) {
      return server.post("/api/action", payload);
    },
    // POST /api/scan and return the parsed NDJSON events.
    async scan(payload) {
      const res = await fetch(base + "/api/scan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload || {}),
      });
      const text = await res.text();
      const events = [];
      for (const line of text.split("\n")) {
        if (!line.trim()) continue;
        try { events.push(JSON.parse(line)); } catch { /* ignore broken line */ }
      }
      return events;
    },
    async stop() {
      if (proc.exitCode !== null) return;
      proc.kill("SIGTERM");
      await new Promise((resolve) => {
        const t = setTimeout(() => { try { proc.kill("SIGKILL"); } catch { /* ignore */ } resolve(); }, 3000);
        proc.once("exit", () => { clearTimeout(t); resolve(); });
      });
    },
    cleanup() {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    },
  };
  return server;
}

// Make a fresh temp folder for test files.
export function tempFolder(prefix = "df-test-data-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}
