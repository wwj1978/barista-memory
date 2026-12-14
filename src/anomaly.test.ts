import assert from "node:assert/strict";
import { test } from "node:test";
import { ownFlags } from "./anomaly.js";

// One sample a second: pressure and flow as given, temperature steady.
function curve(samples: Array<[number, number]>) {
  return {
    points: samples.map(([pressure_bar, flow_ml_s], i) => ({ time_seconds: i, pressure_bar, flow_ml_s, temperature_c: 94, weight_g: 0 })),
    phases: [
      { name: "Prefill", start_time_seconds: 0, duration_seconds: 4 },
      { name: "Dripping", start_time_seconds: 4, duration_seconds: 6 },
      { name: "Extraction", start_time_seconds: 10, duration_seconds: 20 },
    ],
    preinfusion_s: 4,
    duration_s: samples.length - 1,
    end_s: samples.length - 1,
    first_drip_s: 6,
    max_bar: 14,
  };
}

const fill: Array<[number, number]> = [[1, 0], [2, 0], [5, 0], [10, 0], [14, 0], [11, 0.2], [8, 0.6], [6, 0.8], [4, 0.8], [3, 0.8]];
const steady: Array<[number, number]> = Array.from({ length: 12 }, () => [8.6, 1.2]);

test("the planned pressure fall while dripping is not a channel", () => {
  assert.ok(!ownFlags(curve([...fill, ...steady])).includes("channeling"));
});

test("a pressure drop with a flow jump during extraction still is", () => {
  const broken: Array<[number, number]> = [[8.6, 1.2], [8.6, 1.2], [6.5, 1.9], [6.4, 2], [6.4, 2]];
  assert.ok(ownFlags(curve([...fill, ...steady, ...broken])).includes("channeling"));
});
