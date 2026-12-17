import test from "node:test";
import assert from "node:assert/strict";
import { summariseShot } from "./shotSummary.js";

test("summary reads like the shot page", () => {
  const s = summariseShot({
    context: { bean: "Guatemala", roaster: "JCC", grind_setting: "17", dose_g: 15, stable_weight_g: 29.2, ratio: 1.95, stable_weight_source: "machine", duration_ms: 28800 } as any,
    machine: { heating_for_s: 49 * 60, settledness: 92 },
    shot: { summary: { extraction: { preinfusion_time_seconds: 5 }, temperature: { average_celsius: 94, target_average: 95.8 }, pressure: { max_bar: 13.6 } } },
    era: { kind: "technique", title: "New tamper", shots_since: 64 } as any,
    verdict: { code: "no_targets", coffee: "Guatemala" } as any,
    analysis: { flags: [], deviation: null, baseline_shots: 0 } as any,
  });
  assert.equal(s.time, "28.8 s (preinfusion 5 s)");
  assert.match(s.machine, /heated 49 min, warm-up 92 %/);
  assert.equal(s.curve, "nothing unusual");
  assert.match(s.next_time, /no target/);
});
