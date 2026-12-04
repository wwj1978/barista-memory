import { test } from "node:test";
import assert from "node:assert/strict";
import { checkNote, renderNoteReceipt, RECEIPT_WIDTH, NOTE_MAX_ITEMS } from "./receipt.js";

test("an empty note is refused", () => {
  assert.equal(checkNote({}).ok, false);
  assert.equal(checkNote({ text: "  ", items: ["", " "] }).ok, false);
});

test("a note is trimmed and blank items dropped", () => {
  const r = checkNote({ title: " Zakupy ", items: [" mleko", "", "chleb "] });
  assert.ok(r.ok);
  if (r.ok) assert.deepEqual(r.note, { title: "Zakupy", text: "", items: ["mleko", "chleb"], from: "" });
});

test("too many items are refused rather than cut", () => {
  assert.equal(checkNote({ items: Array.from({ length: NOTE_MAX_ITEMS + 1 }, (_, i) => `x${i}`) }).ok, false);
});

test("a note renders at printer width and grows with its items", async () => {
  const short = checkNote({ title: "Zakupy", items: ["mleko"] });
  const long = checkNote({ title: "Zakupy", items: ["mleko", "chleb", "masło", "jajka", "żółty ser i ćwierć kilo śliwek węgierek"] });
  assert.ok(short.ok && long.ok);
  if (!short.ok || !long.ok) return;
  const a = await renderNoteReceipt(short.note), b = await renderNoteReceipt(long.note);
  assert.equal(a.raster.width, RECEIPT_WIDTH);
  assert.ok(b.raster.height > a.raster.height + 100);
});

test("a word longer than a line is split, not run off the paper", async () => {
  const r = checkNote({ text: "x".repeat(120) });
  assert.ok(r.ok);
  if (r.ok) assert.ok(!(await renderNoteReceipt(r.note)).svg.includes("x".repeat(60)));
});
