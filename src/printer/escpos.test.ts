import { test } from "node:test";
import assert from "node:assert/strict";
import { packRowsMsb, printJob } from "./escpos.js";

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

test("the left pixel is the high bit, 1 = black", () => {
  const black = new Uint8Array(16);
  black[0] = 1; // left-most pixel of the first byte
  black[15] = 1; // right-most pixel of the second byte
  assert.equal(hex(packRowsMsb(black, 16, 1)), "8001");
});

test("a width that is not a multiple of 8 is refused", () => {
  assert.throws(() => packRowsMsb(new Uint8Array(10), 10, 1), /multiple of 8/);
});

test("a job is reset, bands of GS v 0, then a cut", () => {
  const widthBytes = 72, lines = 130;
  const job = printJob(new Uint8Array(widthBytes * lines).fill(0xff), widthBytes, lines);
  assert.equal(hex(job[0]), "1b40");
  // 128 rows, then 2: heights 0x0080 and 0x0002, width 72 = 0x0048
  assert.equal(hex(job[1].subarray(0, 8)), "1d76300048008000");
  assert.equal(job[1].length, 8 + widthBytes * 128);
  assert.equal(hex(job[2].subarray(0, 8)), "1d76300048000200");
  assert.equal(job[2].length, 8 + widthBytes * 2);
  assert.equal(hex(job[3]), "1d564200");
  assert.equal(job.length, 4);
});

test("without a cut there is no cut command", () => {
  const job = printJob(new Uint8Array(72), 72, 1, false);
  assert.equal(job.length, 2);
});
