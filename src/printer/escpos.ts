/**
 * ESC/POS receipt printers with the raster command GS v 0 (SNBC BTP-R580II,
 * and most 58/80 mm printers of that class), reached through a device file
 * such as /dev/usb/lp0 — the kernel's usblp driver — instead of Bluetooth.
 * Image rows are packed MSB first (the left pixel is the high bit), the
 * opposite of the cat printers in mxw01.ts and gb01.ts.
 */
import { open } from "node:fs/promises";
import { constants } from "node:fs";
import type { PrinterStatus } from "./mxw01.js";

/** 80 mm paper at 203 dpi: 72 mm of print width. A 58 mm printer is 384. */
export const ESCPOS_DEFAULT_WIDTH_PX = 576;
/** Rows per GS v 0 command: long receipts arrive in bands, which small printer buffers survive. */
const BAND_ROWS = 128;
const WRITE_TIMEOUT_MS = 90_000;

const ESC = 0x1b;
const GS = 0x1d;

export function packRowsMsb(black: Uint8Array, width: number, height: number): Uint8Array {
  if (width % 8 !== 0) throw new Error(`raster width must be a multiple of 8, got ${width}`);
  const bytes = width / 8;
  const out = new Uint8Array(bytes * height);
  for (let y = 0; y < height; y++) {
    for (let bx = 0; bx < bytes; bx++) {
      let v = 0;
      for (let bit = 0; bit < 8; bit++) if (black[y * width + bx * 8 + bit]) v |= 0x80 >> bit;
      out[y * bytes + bx] = v;
    }
  }
  return out;
}

/** The whole print job: reset, the image in bands, then the cut. */
export function printJob(rows: Uint8Array, widthBytes: number, lineCount: number, cut = true): Uint8Array[] {
  const job: Uint8Array[] = [Uint8Array.of(ESC, 0x40)]; // ESC @: initialise
  for (let y = 0; y < lineCount; y += BAND_ROWS) {
    const n = Math.min(BAND_ROWS, lineCount - y);
    const header = Uint8Array.of(GS, 0x76, 0x30, 0x00, widthBytes & 0xff, widthBytes >> 8, n & 0xff, n >> 8); // GS v 0, normal density
    const band = rows.subarray(y * widthBytes, (y + n) * widthBytes);
    const chunk = new Uint8Array(header.length + band.length);
    chunk.set(header, 0);
    chunk.set(band, header.length);
    job.push(chunk);
  }
  // GS V 66 0: feed to the cutting position, then a partial cut. A printer without a cutter ignores it.
  if (cut) job.push(Uint8Array.of(GS, 0x56, 0x42, 0x00));
  return job;
}

/**
 * Open for writing only, and never with O_CREAT: if the device node is
 * missing, this must fail instead of leaving a regular file in /dev.
 */
export async function writeToDevice(path: string, job: Uint8Array[], timeoutMs = WRITE_TIMEOUT_MS): Promise<void> {
  const file = await open(path, constants.O_WRONLY);
  let timer: NodeJS.Timeout | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${path}: no progress for ${timeoutMs} ms (printer off, offline or out of paper?)`)), timeoutMs);
    });
    const write = (async () => { for (const chunk of job) await file.writeFile(chunk); })();
    // After a timeout the pending write may still finish, so the file is closed by it, not here.
    await Promise.race([write, timeout]);
    await file.close();
  } catch (error) {
    await file.close().catch(() => {});
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** Without a way to ask the printer, "ready" means the device can be opened. */
export async function deviceStatus(path: string): Promise<PrinterStatus> {
  const file = await open(path, constants.O_WRONLY);
  await file.close();
  return { raw: path, battery: null, temperature: null, ready: true, error_code: null };
}
