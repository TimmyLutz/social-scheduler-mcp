import { test } from "node:test";
import assert from "node:assert/strict";
import { parseScheduleTime } from "../src/time.ts";

test("naive time is interpreted in the given zone (winter, CET)", () => {
  assert.equal(parseScheduleTime("2026-12-24T18:00", "Europe/Zurich").toISOString(), "2026-12-24T17:00:00.000Z");
});

test("naive time in summer (CEST)", () => {
  assert.equal(parseScheduleTime("2026-07-01 09:30", "Europe/Zurich").toISOString(), "2026-07-01T07:30:00.000Z");
});

test("explicit offset wins", () => {
  assert.equal(parseScheduleTime("2026-12-24T18:00:00Z", "Europe/Zurich").toISOString(), "2026-12-24T18:00:00.000Z");
  assert.equal(parseScheduleTime("2026-12-24T18:00:00-05:00", "Europe/Zurich").toISOString(), "2026-12-24T23:00:00.000Z");
});

test("invalid input throws", () => {
  assert.throws(() => parseScheduleTime("morgen", "Europe/Zurich"));
});
