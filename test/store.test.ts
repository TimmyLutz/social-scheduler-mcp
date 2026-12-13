import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { JobStore } from "../src/store.ts";

test("store persists, finds due jobs and recovers interrupted ones", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "store-test-"));
  const s = new JobStore(dir);
  const past = s.create("instagram_reel", { mediaUrl: "https://x/a.mp4" }, new Date(Date.now() - 1000), "g1");
  s.create("youtube_short", { mediaUrl: "https://x/a.mp4" }, new Date(Date.now() + 3600_000), "g1");
  assert.deepEqual(s.due().map((j) => j.id), [past.id]);
  s.update(past.id, { status: "running" });

  const s2 = new JobStore(dir);
  assert.equal(s2.list().length, 2);
  assert.equal(s2.recoverInterrupted().length, 1);
  assert.equal(s2.get(past.id)?.status, "failed");
  fs.rmSync(dir, { recursive: true });
});
