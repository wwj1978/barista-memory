import { test } from "node:test";
import assert from "node:assert/strict";
import { asLang, LANGS, LOCALE, LANG_NAME } from "./lang.js";
import { renderTestReceipt } from "./receipt.js";

test("asLang accepts the known languages and falls back for anything else", () => {
  for (const l of LANGS) assert.equal(asLang(l, "en"), l);
  assert.equal(asLang("de", "cs"), "cs");
  assert.equal(asLang(undefined, "en"), "en");
  assert.equal(asLang("", "pl"), "pl");
});

test("every language has a locale and a name", () => {
  for (const l of LANGS) { assert.ok(LOCALE[l]); assert.ok(LANG_NAME[l]); }
});

test("a test receipt renders in every language", async () => {
  for (const l of LANGS) {
    const r = await renderTestReceipt(l);
    assert.ok(r.raster.width > 0 && r.raster.height > 0, l);
  }
});
