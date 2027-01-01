// Worker thread for the scan: reads the details of one file and runs its
// health check, so many files can be read at the same time.
// In a normal Node run this file is loaded by path. In the Windows .exe build
// it is joined into one script and started from text with Worker(..., { eval: true }).
import { parentPort } from "node:worker_threads";
import { analyzeFile } from "./metadata.mjs";
import { checkFileHealth } from "./integrity.mjs";

parentPort.on("message", (msg) => {
  if (!msg || msg.type !== "task") return;
  let info = {};
  let problem = null;
  try {
    info = analyzeFile(msg.path, msg.ext, msg.size) || {};
  } catch {
    info = {};
  }
  try {
    problem = checkFileHealth(msg.path, msg.ext, msg.size, info) || null;
  } catch {
    problem = null;
  }
  parentPort.postMessage({ id: msg.id, info, problem });
});
