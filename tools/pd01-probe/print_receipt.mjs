// Print a shot receipt on a PD01 from a Mac: the app's renderer and Gb01
// driver, with bridge.py in place of BlueZ. The shot is made up and lives in
// an in-memory database. Run `npm run build` first.
//   node print_receipt.mjs preview.png          render only
//   node print_receipt.mjs preview.png --print [intensity]  render and print
//                                       (print_intensity 0-255, default 93)
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { openDatabase } from "../../dist/db/db.js";
import { recordSetup } from "../../dist/setups.js";
import { setSetting } from "../../dist/settings.js";
import { renderShotReceipt } from "../../dist/receipt.js";
import { Gb01 } from "../../dist/printer/gb01.js";
import { packRows, DEFAULT_INTENSITY } from "../../dist/printer/mxw01.js";

const [preview, flag, level] = process.argv.slice(2);
const intensity = level === undefined ? DEFAULT_INTENSITY : Number(level);
if (!Number.isInteger(intensity) || intensity < 0 || intensity > 255) throw new Error("intensity must be 0-255");
if (!preview) throw new Error("usage: node print_receipt.mjs preview.png [--print]");

/** A .slog v5: preinfusion, ramp, then a declining extraction over 30 s. */
function demoSlog(started) {
  const count = 120, fields = 10;
  const b = Buffer.alloc(512 + count * fields * 2);
  b.writeUInt32LE(0x544f4853, 0);
  b.writeUInt8(5, 4);
  b.writeUInt16LE(512, 6);
  b.writeUInt16LE(250, 8);
  b.writeUInt32LE((1 << fields) - 1, 12);
  b.writeUInt32LE(count, 16);
  b.writeUInt32LE(count * 250, 20);
  b.writeUInt32LE(started, 24);
  b.write("TEST", 60);
  b.writeUInt16LE(360, 108);
  [[0, "Preinfusion"], [32, "Extraction"], [80, "Decline"]].forEach(([index, name], i) => {
    b.writeUInt16LE(index, 110 + i * 29);
    b.writeUInt8(i, 112 + i * 29);
    b.write(name, 114 + i * 29);
  });
  b.writeUInt8(3, 458);
  let weight = 0;
  for (let i = 0; i < count; i++) {
    const t = i / 4;
    const pressure = t < 8 ? Math.min(3, t) : t < 12 ? 3 + (t - 8) * 1.5 : t < 20 ? 9 : 9 - (t - 20) * 0.3;
    const flow = t < 8 ? 3 - t * 0.25 : t < 12 ? 1 : 1.4 + (t - 12) * 0.04;
    if (t > 8) weight += flow / 4 * 1.05;
    const values = [i, 930, 925 + Math.round(5 * Math.sin(i / 9)), Math.round(pressure * 10), Math.round(pressure * 10),
      Math.round(flow * 100), 0, Math.round(flow * 100), Math.round(flow * 100), Math.round(Math.min(weight, 36) * 10)];
    values.forEach((v, f) => b.writeUInt16LE(v, 512 + (i * fields + f) * 2));
  }
  return b;
}

const db = openDatabase(":memory:");
const started = Math.floor(Date.now() / 1000) - 60;
setSetting(db, "web_url", "https://example.com");
recordSetup(db, { valid_from: started - 60, bean: "TEST - made-up shot", grind_setting: "12", dose_g: 18 });
db.prepare(`INSERT INTO shots (id, device_id, started_at, profile_name, duration_ms, final_weight_g,
  stable_weight_g, stable_weight_source, raw_slog, ingested_at) VALUES (1, 1, ?, 'TEST', 30000, 36, 36, 'recorded', ?, ?)`)
  .run(started, demoSlog(started), started);

const receipt = await renderShotReceipt(db, 1, "en");
writeFileSync(preview, receipt.png);
const { black, width, height } = receipt.raster;
console.log(`rendered ${width}x${height} -> ${preview}`);

if (flag === "--print") {
  const here = (p) => fileURLToPath(new URL(p, import.meta.url));
  const bridge = spawn(here(".venv/bin/python"), [here("bridge.py")], { stdio: ["pipe", "pipe", "inherit"] });
  let notify = () => {};
  let written = () => {};
  const maxWrite = await new Promise((resolve, reject) => {
    bridge.on("exit", (code) => { if (code) { console.error(`bridge exited with ${code}`); process.exit(1); } reject(new Error("bridge closed")); });
    createInterface({ input: bridge.stdout }).on("line", (line) => {
      const [kind, value] = line.split(" ");
      if (kind === "ready") resolve(Number(value));
      else if (kind === "ok") written();
      else if (kind === "n") { console.log(`${new Date().toISOString()} NOTIFY ${value}`); notify(Buffer.from(value, "hex")); }
    });
  });
  const write = (data) => new Promise((resolve) => { written = resolve; bridge.stdin.write(`${Buffer.from(data).toString("hex")}\n`); });
  const printer = new Gb01({ writeControl: write, writeData: write, onNotify: (h) => { notify = h; } }, maxWrite);
  try {
    console.log(`link: ${maxWrite} bytes per write`);
    console.log(await printer.print(packRows(black, width, height), height, intensity));
  } finally {
    bridge.stdin.end();
  }
}
