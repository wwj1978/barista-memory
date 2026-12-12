import type { DatabaseSync } from "node:sqlite";
import { config } from "../config.js";
import { getSetting, setSetting } from "../settings.js";
import { asLang, type Lang } from "../lang.js";
import { renderShotReceipt, renderTestReceipt, renderNoteReceipt, checkNote, receiptOptions, rasterise, type Note, type Receipt, type ReceiptOptions } from "../receipt.js";
import { connect, scan, bluetoothAvailable, type FoundDevice } from "./bluez.js";
import { Mxw01, packRows, CONTROL_UUID, DATA_UUID, NOTIFY_UUID, DEFAULT_INTENSITY, type PrinterStatus } from "./mxw01.js";
import { Gb01 } from "./gb01.js";
import { packRowsMsb, printJob as escposJob, writeToDevice, deviceStatus } from "./escpos.js";

/**
 * The receipt printer as the rest of the code sees it: settings, one print
 * at a time, and a status line. The transport is BlueZ over D-Bus, so
 * nothing here works on a host without Bluetooth — and it says so instead
 * of failing obscurely.
 */

export interface PrinterSettings {
  mac: string;
  /** Device file of an ESC/POS printer; when set, it is used and Bluetooth is not. */
  device: string;
  print_each_shot: boolean;
  intensity: number;
  lang: Lang;
  receipt: ReceiptOptions;
}

export function printerSettings(db: DatabaseSync): PrinterSettings {
  return {
    mac: getSetting(db, "printer_mac", config.printerMac).toUpperCase(),
    device: getSetting(db, "printer_device", config.printerDevice).trim(),
    print_each_shot: getSetting(db, "print_each_shot", "0") === "1",
    intensity: Number(getSetting(db, "print_intensity", String(DEFAULT_INTENSITY))),
    lang: asLang(getSetting(db, "receipt_lang", config.lang), config.lang),
    receipt: receiptOptions(db),
  };
}

type SettingsChange = Partial<{
  mac: string | null; device: string | null; print_each_shot: boolean; intensity: number; lang: string;
  cafe_name: string; cafe_tagline: string; thanks: string; greetings: string; web_url: string; show_chart: boolean; show_qr: boolean; auto_caption: boolean;
}>;

export function updatePrinterSettings(db: DatabaseSync, change: SettingsChange): PrinterSettings {
  const text = (key: string, value: string | undefined) => { if (value !== undefined) setSetting(db, key, value.trim() || null); };
  text("cafe_name", change.cafe_name);
  text("cafe_tagline", change.cafe_tagline);
  text("receipt_thanks", change.thanks);
  text("receipt_greetings", change.greetings);
  text("web_url", change.web_url);
  if (change.show_chart !== undefined) setSetting(db, "receipt_chart", change.show_chart ? "1" : "0");
  if (change.show_qr !== undefined) setSetting(db, "receipt_qr", change.show_qr ? "1" : "0");
  if (change.auto_caption !== undefined) setSetting(db, "receipt_auto_caption", change.auto_caption ? "1" : "0");
  if (change.mac !== undefined) setSetting(db, "printer_mac", change.mac ? change.mac.trim().toUpperCase() : null);
  if (change.device !== undefined) setSetting(db, "printer_device", change.device ? change.device.trim() : null);
  if (change.print_each_shot !== undefined) setSetting(db, "print_each_shot", change.print_each_shot ? "1" : "0");
  if (change.intensity !== undefined) setSetting(db, "print_intensity", String(Math.max(0, Math.min(255, Math.round(change.intensity)))));
  if (change.lang !== undefined) setSetting(db, "receipt_lang", asLang(change.lang, config.lang));
  return printerSettings(db);
}

export type PrintResult =
  | { ok: true; lines: number; completed: boolean }
  | { ok: false; code: "NO_PRINTER" | "NO_BLUETOOTH" | "BUSY" | "NOT_FOUND" | "BAD_NOTE" | "PRINT_FAILED"; message: string };

let busy = false;

/** These speak the older protocol of gb01.ts; any other name is an MXW01. */
const GB01_NAMES = /^(pd01|gb0[1-3]|gt01)/i;

export function usesGb01(name: string | null): boolean {
  return GB01_NAMES.test(name?.trim() ?? "");
}

/** connect() makes three attempts of its own, so one retry here is six in all. */
const ABORT_RETRIES = 1;
const ABORT_PAUSE_MS = 2000;
/** For all attempts together; the margin to 30 s covers cleanup after the last. */
const CONNECT_BUDGET_MS = 27_000;

/**
 * BlueZ drops a connection attempt with le-connection-abort-by-local now and
 * then, and a later one goes through. Wraps connecting only: repeating
 * anything after data was sent could print a receipt twice.
 */
export async function retryAborted<T>(open: () => Promise<T>, deadline = Infinity, pauseMs = ABORT_PAUSE_MS): Promise<T> {
  for (let retry = 0; ; retry++) {
    try {
      return await open();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const late = Date.now() + pauseMs >= deadline;
      if (retry >= ABORT_RETRIES || late || !message.includes("le-connection-abort-by-local")) throw error;
      console.error(`printer: connection aborted, retry ${retry + 1}/${ABORT_RETRIES}`);
      await new Promise((r) => setTimeout(r, pauseMs));
    }
  }
}

async function withPrinter<T>(mac: string, fn: (printer: Mxw01 | Gb01) => Promise<T>, open = () => connect(mac)): Promise<T> {
  const link = await open();
  try {
    const gb01 = usesGb01(link.name);
    const [control, notify] = await Promise.all([link.characteristic(CONTROL_UUID), link.characteristic(NOTIFY_UUID)]);
    // Only the MXW01 has a separate characteristic for image data.
    const data = gb01 ? control : await link.characteristic(DATA_UUID);
    let handler: ((d: Uint8Array) => void) | null = null;
    const transport = {
      writeControl: (d: Uint8Array) => control.write(d, false),
      writeData: (d: Uint8Array) => data.write(d, false),
      onNotify: (h: (d: Uint8Array) => void) => { handler = h; },
    };
    const printer = gb01 ? new Gb01(transport, await control.maxWrite()) : new Mxw01(transport);
    await notify.notify((d) => handler?.(d));
    return await fn(printer);
  } finally {
    await link.disconnect();
  }
}

/** An ESC/POS printer on a device file: the receipt is drawn again at the paper's width, not stretched. */
async function printEscPos(device: string, receipt: Receipt): Promise<PrintResult> {
  if (busy) return { ok: false, code: "BUSY", message: "A print is already running" };
  busy = true;
  try {
    const wide = await rasterise(receipt.svg, config.printerWidthPx);
    const { black, width, height } = wide.raster;
    const rows = packRowsMsb(black, width, height);
    await writeToDevice(device, escposJob(rows, width / 8, height));
    // The kernel took every byte; the printer cannot be asked whether it finished.
    return { ok: true, lines: height, completed: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`printer: ${device}: ${message}`);
    return { ok: false, code: "PRINT_FAILED", message };
  } finally {
    busy = false;
  }
}

async function printReceipt(db: DatabaseSync, receipt: Receipt): Promise<PrintResult> {
  const settings = printerSettings(db);
  if (settings.device) return printEscPos(settings.device, receipt);
  if (!settings.mac) return { ok: false, code: "NO_PRINTER", message: "No printer address set" };
  if (!(await bluetoothAvailable())) return { ok: false, code: "NO_BLUETOOTH", message: "No Bluetooth adapter reachable (BlueZ over D-Bus)" };
  if (busy) return { ok: false, code: "BUSY", message: "A print is already running" };
  busy = true;
  try {
    const rows = packRows(receipt.raster.black, receipt.raster.width, receipt.raster.height);
    const result = await withPrinter(settings.mac, (p) => p.print(rows, receipt.raster.height, settings.intensity), () => {
      const deadline = Date.now() + CONNECT_BUDGET_MS;
      return retryAborted(() => connect(settings.mac, undefined, deadline), deadline);
    });
    return { ok: true, ...result };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // Into the service log too: an add-on user sees that, not the API reply.
    console.error(`printer: ${settings.mac}: ${message}`);
    return { ok: false, code: "PRINT_FAILED", message };
  } finally {
    busy = false;
  }
}

export async function printShot(db: DatabaseSync, shotId: number): Promise<PrintResult> {
  const receipt = await renderShotReceipt(db, shotId, printerSettings(db).lang);
  if (!receipt) return { ok: false, code: "NOT_FOUND", message: `No archived shot ${shotId}` };
  return printReceipt(db, receipt);
}

export async function printTest(db: DatabaseSync): Promise<PrintResult> {
  return printReceipt(db, await renderTestReceipt(printerSettings(db).lang, db));
}

/** A shopping list or a message for the household, on the receipt printer. */
export async function printNote(db: DatabaseSync, input: Note): Promise<PrintResult> {
  const checked = checkNote(input);
  if (!checked.ok) return { ok: false, code: "BAD_NOTE", message: checked.message };
  return printReceipt(db, await renderNoteReceipt(checked.note));
}

export async function printerStatus(db: DatabaseSync): Promise<{ ok: true; status: PrinterStatus } | { ok: false; code: string; message: string }> {
  const settings = printerSettings(db);
  if (settings.device) {
    try {
      return { ok: true, status: await deviceStatus(settings.device) };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { ok: false, code: "UNREACHABLE", message };
    }
  }
  if (!settings.mac) return { ok: false, code: "NO_PRINTER", message: "No printer address set" };
  if (!(await bluetoothAvailable())) return { ok: false, code: "NO_BLUETOOTH", message: "No Bluetooth adapter reachable" };
  if (busy) return { ok: false, code: "BUSY", message: "A print is running" };
  busy = true;
  try {
    // One attempt: this answers a button in the UI, which must come back
    // within the ingress proxy's patience; printing itself keeps retrying.
    return { ok: true, status: await withPrinter(settings.mac, (p) => p.status(), () => connect(settings.mac, 1)) };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`printer: ${settings.mac}: ${message}`);
    return { ok: false, code: "UNREACHABLE", message };
  } finally {
    busy = false;
  }
}

/** Nearby Bluetooth devices, printers first. */
export async function findPrinters(seconds = 8): Promise<{ bluetooth: boolean; devices: FoundDevice[] }> {
  if (!(await bluetoothAvailable())) return { bluetooth: false, devices: [] };
  const devices = await scan(seconds);
  return { bluetooth: true, devices: [...devices.filter((d) => d.printer_like), ...devices.filter((d) => !d.printer_like)] };
}
