import { test } from "node:test";
import assert from "node:assert/strict";
import { escapeLinkedIn } from "../src/platforms/linkedin.ts";
import { bestTimes, type PostStats } from "../src/analytics.ts";

test("LinkedIn little-text escaping keeps hashtags", () => {
  assert.equal(escapeLinkedIn("Neu (endlich)! #launch @bob # alone"), "Neu \\(endlich\\)! #launch \\@bob \\# alone");
});

test("bestTimes buckets by weekday/slot in the given time zone", () => {
  const mk = (iso: string, views: number, inter: number): PostStats => ({
    platform: "youtube", id: iso, published_at: iso, views, interactions: inter,
  });
  const r = bestTimes(
    [
      mk("2026-12-11T17:30:00Z", 100, 20), // Fri 18:30 Zurich -> Fr 18–21
      mk("2026-12-04T18:10:00Z", 100, 10), // Fri 19:10 -> Fr 18–21
      mk("2026-12-07T07:00:00Z", 100, 1), // Mon 08:00 -> Mo 06–09
    ],
    "Europe/Zurich",
  );
  assert.equal(r.top_slots[0].slot, "Fr 18–21 Uhr");
  assert.equal(r.top_slots[0].avg_score, 15);
  assert.equal(r.by_weekday[4].posts, 2);
});

import { buildCaptions } from "../src/faceless.ts";

test("faceless captions are chunked and timed within scenes", () => {
  const srt = buildCaptions([
    { text: "Hallo Zürich, wie geht es dir heute?", start: 0, duration: 3 },
    { text: "Folge uns!", start: 3, duration: 1.5 },
  ]);
  const blocks = srt.trim().split("\n\n");
  assert.equal(blocks[0].split("\n")[2], "Hallo Zürich,");
  assert.ok(blocks.at(-1)!.includes("Folge uns!"));
  assert.match(blocks.at(-1)!, /00:00:03,000 -->/);
  assert.match(blocks.at(-1)!, /--> 00:00:04,4\d\d/);
});
