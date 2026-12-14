import { test } from "node:test";
import assert from "node:assert/strict";
import { nullableNumber } from "./mqttTemplates.js";

// Minimal evaluator for exactly the shape nullableNumber() emits:
// {{ PATH if [GUARD and] PATH is not none else none }}. It returns what Home
// Assistant would see: a number, or null for "None" (an unknown state).
function render(template: string, value_json: unknown): number | null {
  const m = template.match(/^\{\{ (\S+) if (?:(\S+) and )?\1 is not none else none \}\}$/);
  assert.ok(m, `unexpected template shape: ${template}`);
  const get = (path: string): unknown =>
    path.split(".").slice(1).reduce<any>((o, k) => (o == null ? undefined : o[k]), value_json);
  const [, path, guard] = m;
  if (guard && !get(guard)) return null;
  const v = get(path);
  return v == null ? null : (v as number);
}

test("null renders as none, never as the text 'unknown'", () => {
  const t = nullableNumber("value_json.heating_for_s");
  assert.ok(!t.includes("unknown"));
  assert.equal(render(t, { heating_for_s: null }), null);
});

test("zero stays zero", () => {
  assert.equal(render(nullableNumber("value_json.heating_for_s"), { heating_for_s: 0 }), 0);
});

test("an ordinary number passes through", () => {
  assert.equal(render(nullableNumber("value_json.heating_for_s"), { heating_for_s: 337 }), 337);
});

test("guard: missing parent object is unknown, zero inside it is kept", () => {
  const t = nullableNumber("value_json.coffee.remaining_g", "value_json.coffee");
  assert.equal(render(t, { coffee: null }), null);
  assert.equal(render(t, { coffee: { remaining_g: null } }), null);
  assert.equal(render(t, { coffee: { remaining_g: 0 } }), 0);
  assert.equal(render(t, { coffee: { remaining_g: 160 } }), 160);
});
