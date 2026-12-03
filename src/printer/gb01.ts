/**
 * The older "Cat-Printer" protocol (PD01, GB01, GT01), as verified on a PD01
 * with tools/pd01-probe/probe.py; the two must send the same bytes. Frames:
 * 51 78 | id | direction | len LE | payload | crc8(payload) | FF. Everything,
 * image rows included, goes to the control characteristic. Rows are packed as
 * for the MXW01 (packRows): 48 bytes per line, LSB first, 1 = black.
 */
import { crc8, DEFAULT_INTENSITY, PRINTER_WIDTH_BYTES, type PrinterLink, type PrinterStatus } from "./mxw01.js";

const CMD = { FEED: 0xa1, ROW: 0xa2, STATE: 0xa3, QUALITY: 0xa4, LATTICE: 0xa6, UPDATE: 0xa9, FLOW: 0xae, ENERGY: 0xaf, SPEED: 0xbd, APPLY_ENERGY: 0xbe } as const;
const QUALITY_200_DPI = 0x32;
const LATTICE_START = [0xaa, 0x55, 0x17, 0x38, 0x44, 0x5f, 0x5f, 0x5f, 0x44, 0x38, 0x2c];
const LATTICE_END = [0xaa, 0x55, 0x17, 0, 0, 0, 0, 0, 0, 0, 0x17];
const PRINT_SPEED = 32; // higher is slower
const FEED_SPEED = 8;
const FEED_AFTER_PX = 120;
/** What the default print_intensity becomes. A receipt at 0x8000 was legible but faint on a PD01. */
const DEFAULT_ENERGY = 0xc000;
/** Set in the state reply's first byte while the printer is still working. */
const STATE_BUSY = 0x80;

/**
 * One print_intensity setting (0-255) serves both protocols; this one takes a
 * 16-bit energy. Two straight lines, so the default lands on DEFAULT_ENERGY
 * and the top of the field still reaches 0xffff.
 */
export function energyFromIntensity(intensity: number): number {
  const i = Math.max(0, Math.min(255, intensity));
  if (i <= DEFAULT_INTENSITY) return Math.round((i * DEFAULT_ENERGY) / DEFAULT_INTENSITY);
  return Math.round(DEFAULT_ENERGY + ((i - DEFAULT_INTENSITY) * (0xffff - DEFAULT_ENERGY)) / (255 - DEFAULT_INTENSITY));
}

export function frame(id: number, payload: ArrayLike<number>): Uint8Array {
  if (payload.length > 0xff) throw new Error(`frame payload too large: ${payload.length}`);
  const out = new Uint8Array(payload.length + 8);
  out.set([0x51, 0x78, id, 0x00, payload.length, 0x00], 0);
  out.set(payload, 6);
  out[payload.length + 6] = crc8(out.subarray(6, 6 + payload.length));
  out[payload.length + 7] = 0xff;
  return out;
}

/** Lattice end, feed speed, feed, state: what printJob puts after the last row. */
const FRAMES_AFTER_IMAGE = 4;

/** A whole print job, frame by frame. */
export function printJob(rows: Uint8Array, energy: number): Uint8Array[] {
  const state = () => frame(CMD.STATE, [0]);
  const lines: Uint8Array[] = [];
  for (let off = 0; off < rows.length; off += PRINTER_WIDTH_BYTES) lines.push(frame(CMD.ROW, rows.subarray(off, off + PRINTER_WIDTH_BYTES)));
  return [
    state(),
    state(), // "start printing" is byte-identical to the state request
    frame(CMD.QUALITY, [QUALITY_200_DPI]),
    frame(CMD.SPEED, [PRINT_SPEED]),
    frame(CMD.ENERGY, [energy & 0xff, energy >> 8]),
    frame(CMD.APPLY_ENERGY, [1]),
    frame(CMD.UPDATE, [0]),
    frame(CMD.LATTICE, LATTICE_START),
    ...lines,
    frame(CMD.LATTICE, LATTICE_END),
    frame(CMD.SPEED, [FEED_SPEED]),
    frame(CMD.FEED, [FEED_AFTER_PX & 0xff, FEED_AFTER_PX >> 8]),
    state(),
  ];
}

export interface Gb01Timing {
  /** Pause after each BLE write, so the printer's buffer keeps up. */
  gapMs: number;
  replyTimeoutMs: number;
  /** Longest a flow pause may last before the job is given up. */
  pauseTimeoutMs: number;
  /** How long to wait, after the last frame, for the printer to stop being busy. */
  completeTimeoutMs: number;
  pollMs: number;
}

const TIMING: Gb01Timing = { gapMs: 20, replyTimeoutMs: 7000, pauseTimeoutMs: 30_000, completeTimeoutMs: 60_000, pollMs: 1000 };

export class Gb01 {
  private paused = false;
  private onResume: (() => void) | null = null;
  private onState: ((flags: number) => void) | null = null;
  private timing: Gb01Timing;

  /** `maxWrite` is what one write without response may carry on this link. */
  constructor(private link: PrinterLink, private maxWrite = 20, timing: Partial<Gb01Timing> = {}) {
    this.timing = { ...TIMING, ...timing };
    link.onNotify((data) => {
      if (data.length < 7 || data[0] !== 0x51 || data[1] !== 0x78) return;
      if (data[2] === CMD.FLOW) {
        this.paused = data[6] !== 0;
        if (!this.paused) this.onResume?.();
      } else if (data[2] === CMD.STATE) this.onState?.(data[6]);
    });
  }

  private resumed(): Promise<void> {
    if (!this.paused) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.onResume = null; reject(new Error(`printer paused the data for over ${this.timing.pauseTimeoutMs} ms`)); }, this.timing.pauseTimeoutMs);
      this.onResume = () => { clearTimeout(timer); this.onResume = null; resolve(); };
    });
  }

  /** The printer takes a byte stream, so a frame may span several writes. */
  private async send(data: Uint8Array): Promise<void> {
    for (let off = 0; off < data.length; off += this.maxWrite) {
      await this.resumed();
      await this.link.writeControl(data.subarray(off, off + this.maxWrite));
      await new Promise((r) => setTimeout(r, this.timing.gapMs));
    }
  }

  /** Send a state request and return the flags of the reply, or null. */
  private async ask(request: Uint8Array): Promise<number | null> {
    let timer: NodeJS.Timeout | undefined;
    const reply = new Promise<number | null>((resolve) => {
      timer = setTimeout(() => resolve(null), this.timing.replyTimeoutMs);
      this.onState = resolve;
    });
    try {
      await this.send(request);
      return await reply;
    } finally {
      clearTimeout(timer);
      this.onState = null;
    }
  }

  async status(): Promise<PrinterStatus> {
    const flags = await this.ask(frame(CMD.STATE, [0]));
    if (flags === null) throw new Error(`printer did not answer the state request within ${this.timing.replyTimeoutMs} ms`);
    // Battery and temperature are not decoded: their bytes are not known.
    return { raw: flags.toString(16).padStart(2, "0"), battery: null, temperature: null, ready: flags === 0, error_code: flags };
  }

  async print(rows: Uint8Array, lineCount: number, intensity = DEFAULT_INTENSITY): Promise<{ lines: number; completed: boolean }> {
    const [first, ...rest] = printJob(rows.subarray(0, lineCount * PRINTER_WIDTH_BYTES), energyFromIntensity(intensity));
    // The job opens with a state request; its answer says whether to go on.
    const flags = await this.ask(first);
    if (flags === null) throw new Error("printer did not answer the state request");
    if (flags & ~STATE_BUSY) throw new Error(`printer not ready (state 0x${flags.toString(16)}; paper? lid? battery?)`);
    const imageEnd = rest.length - FRAMES_AFTER_IMAGE;
    for (const f of rest.slice(0, imageEnd)) await this.send(f);

    // The whole image is with the printer now. A failure from here on must
    // not report the print as failed: the caller would print it a second time.
    try {
      for (const f of rest.slice(imageEnd)) await this.send(f);
      // Disconnecting while it still prints could cut the receipt short.
      const deadline = Date.now() + this.timing.completeTimeoutMs;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, this.timing.pollMs));
        const now = await this.ask(frame(CMD.STATE, [0]));
        if (now !== null && !(now & STATE_BUSY)) return { lines: lineCount, completed: true };
      }
    } catch (error) {
      console.error(`printer: image sent, completion not confirmed: ${error instanceof Error ? error.message : error}`);
    }
    return { lines: lineCount, completed: false };
  }
}
