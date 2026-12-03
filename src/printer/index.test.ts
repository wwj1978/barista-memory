import { test } from "node:test";
import assert from "node:assert/strict";
import { retryAborted } from "./index.js";

const abort = () => new Error("could not connect to AA: le-connection-abort-by-local");

function failing(times: number, error: () => Error) {
  const calls = { n: 0 };
  return { calls, open: async () => { if (++calls.n <= times) throw error(); return "link"; } };
}

test("an aborted connection is retried once", async () => {
  const ok = failing(1, abort);
  assert.equal(await retryAborted(ok.open, Infinity, 0), "link");
  assert.equal(ok.calls.n, 2);

  const dead = failing(99, abort);
  await assert.rejects(retryAborted(dead.open, Infinity, 0), /abort-by-local/);
  assert.equal(dead.calls.n, 2);

  const late = failing(99, abort);
  await assert.rejects(retryAborted(late.open, Date.now(), 0), /abort-by-local/);
  assert.equal(late.calls.n, 1);
});

test("any other connection error is not retried", async () => {
  const off = failing(99, () => new Error("not advertising"));
  await assert.rejects(retryAborted(off.open, Infinity, 0), /not advertising/);
  assert.equal(off.calls.n, 1);
});
