// Action history and undo of a chosen action, from the app log.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { listActionHistory, planUndo, planUndoAt, applyUndo, applyUndoAt } from "../lib/actions.mjs";

const HEADER = "Time,Action,From,To,Note\r\n";

// Build a small log with four batches and real files at the "new" paths.
function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "df-test-history-"));
  const log = path.join(root, "action-log.csv");
  const mk = (name) => {
    const p = path.join(root, name);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, "data for " + name + "\n");
    return p;
  };
  // 1. Quarantine: old path is empty, file sits in the quarantine folder.
  const qOld = path.join(root, "src", "q.txt");
  const qCur = mk("quarantine/q.txt");
  // 2. Permanent delete: no undo.
  const delPath = path.join(root, "src", "deleted.txt");
  // 3. Merge (move): old path empty, file at the target path.
  const mOld = path.join(root, "a", "m.txt");
  const mCur = mk("target/m.txt");
  const t1 = "2026-01-01T10:00:00.000Z";
  const t2 = "2026-01-01T10:01:00.000Z";
  const t3 = "2026-01-01T10:02:00.000Z";
  const rows = [
    `${t1},QUARANTINE,${qOld},${qCur},${fs.statSync(qCur).size} bytes`,
    `${t2},DELETE,${delPath},,${fs.statSync(qCur).size} bytes`,
    `${t3},MERGE-MOVE,${mOld},${mCur},${fs.statSync(mCur).size} bytes`,
  ];
  fs.writeFileSync(log, HEADER + rows.join("\r\n") + "\r\n", "utf8");
  return { root, log, qOld, qCur, mOld, mCur, t1, t2, t3 };
}

test("history lists batches newest first with labels and undo flags", () => {
  const s = setup();
  try {
    const history = listActionHistory(s.log);
    assert.equal(history.length, 3);
    assert.equal(history[0].time, s.t3);
    assert.equal(history[0].label, "Merge folders (move)");
    assert.equal(history[0].canUndo, true);
    assert.equal(history[1].time, s.t2);
    assert.equal(history[1].label, "Permanent delete");
    assert.equal(history[1].undoable, false);
    assert.equal(history[1].canUndo, false);
    assert.equal(history[2].time, s.t1);
    assert.equal(history[2].label, "Quarantine (removed extra copies)");
    assert.equal(history[2].canUndo, true);
    assert.equal(history[2].files, 1);
    assert.ok(history[2].bytes > 0);
  } finally {
    fs.rmSync(s.root, { recursive: true, force: true });
  }
});

test("a chosen older batch can be previewed and undone, and is then marked undone", async () => {
  const s = setup();
  try {
    const plan = planUndoAt(s.log, s.t1);
    assert.equal(plan.found, true);
    assert.equal(plan.kind, "quarantine");
    assert.equal(plan.restoreCount, 1);
    assert.equal(plan.items[0].from, s.qOld);
    assert.equal(plan.items[0].current, s.qCur);

    const res = await applyUndoAt(s.log, s.t1);
    assert.equal(res.restored, 1);
    assert.equal(res.failed, 0);
    assert.ok(fs.existsSync(s.qOld), "the file went back to its old path");
    assert.ok(!fs.existsSync(s.qCur), "the file left the quarantine folder");

    const history = listActionHistory(s.log);
    const old = history.find((h) => h.time === s.t1);
    assert.equal(old.undone, true);
    assert.equal(old.canUndo, false);
    assert.match(old.label, /undone/);

    // The same batch cannot be undone twice.
    assert.equal(planUndoAt(s.log, s.t1).found, false);
    await assert.rejects(() => applyUndoAt(s.log, s.t1));
  } finally {
    fs.rmSync(s.root, { recursive: true, force: true });
  }
});

test("non-undoable and unknown batches are refused", () => {
  const s = setup();
  try {
    const del = planUndoAt(s.log, s.t2);
    assert.equal(del.found, false);
    assert.ok(del.message);
    const missing = planUndoAt(s.log, "2000-01-01T00:00:00.000Z");
    assert.equal(missing.found, false);
  } finally {
    fs.rmSync(s.root, { recursive: true, force: true });
  }
});

test("Undo last action still steps back one batch at a time", async () => {
  const s = setup();
  try {
    const p1 = planUndo(s.log);
    assert.equal(p1.found, true);
    assert.equal(p1.time, s.t3);
    const r1 = await applyUndo(s.log);
    assert.equal(r1.restored, 1);
    assert.ok(fs.existsSync(s.mOld));
    // The next Undo skips the permanent delete and picks the quarantine batch.
    const p2 = planUndo(s.log);
    assert.equal(p2.found, true);
    assert.equal(p2.time, s.t1);
    const r2 = await applyUndo(s.log);
    assert.equal(r2.restored, 1);
    assert.ok(fs.existsSync(s.qOld));
    assert.equal(planUndo(s.log).found, false);
  } finally {
    fs.rmSync(s.root, { recursive: true, force: true });
  }
});
