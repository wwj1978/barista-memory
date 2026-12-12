import { test } from "node:test";
import assert from "node:assert/strict";
import { beanLayout, centeredLines, RECEIPT_WIDTH } from "./receipt.js";

test("a long bean name wraps onto several lines instead of running off the paper", () => {
  const { size, lines } = beanLayout("Java Decaf Ethiopia Bildimoo Bensa Bombe Washed");
  assert.ok(lines.length >= 2);
  assert.equal(size, 22);
  for (const l of lines) assert.ok(l.length * size * 0.6 <= RECEIPT_WIDTH - 24, l);
});

test("a short name stays on one line at full size", () => {
  assert.deepEqual(beanLayout("Guatemala"), { size: 22, lines: ["Guatemala"] });
});

test("one very long word shrinks the size rather than overflowing", () => {
  const { size } = beanLayout("Supercalifragilisticexpialidocious-Natural");
  assert.ok(size < 22);
});

test("a | forces a line break and each side still wraps on its own", () => {
  assert.deepEqual(centeredLines("Short|Also short", 16), ["Short", "Also short"]);
  assert.deepEqual(centeredLines("No break here", 16), ["No break here"]);
  assert.ok(centeredLines("a very long first half that has to wrap on its own because it is long|tail", 16).length >= 3);
});
