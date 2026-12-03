# PD01 protocol probe

Small, standalone BLE diagnostic for the PD01. It scans by advertised name;
macOS supplies a temporary BLE identifier, so no hardware address is needed.
Only one subcommand runs per invocation.

## Setup on macOS

```sh
cd tools/pd01-probe
./setup.sh
```

Allow Bluetooth access for the terminal app if macOS asks. Then run one step
at a time:

```sh
.venv/bin/python probe.py scan
.venv/bin/python probe.py gatt
.venv/bin/python probe.py status
.venv/bin/python probe.py feed --pixels 24 --confirm
.venv/bin/python probe.py pattern --confirm
.venv/bin/python probe.py pattern --bit-order msb --invert --energy 0x8000 --confirm
```

`status` subscribes to the legacy Cat-Printer notification characteristic and
sends the `0xA3` device-state request. `feed` sends a bounded paper-feed
request (24 dots by default). `pattern` follows NaitLee's GB01/PD01 command order, prints exactly
150 rows (40 solid-black rows followed by 20-dot vertical stripes), then feeds
120 dots. It defaults to energy `0x8000`, speed 32 and LSB-first pixel bits;
`--bit-order` and `--invert` allow testing the alternative raster encodings.
While sending rows it pauses when `ae02` reports the Cat-Printer flow-pause
frame and resumes on the corresponding flow-resume frame.

The 200-DPI setting is sent as `A4 32` (payload `0x32`), not `A4 33`: both
protocol references encode the value as decimal 50. `BE 01` follows the energy:
both references send it there, for images too (rbaron/catprinter also defines
`BE 00`/`BE 01` as image/text mode, but does not send `BE 00` when printing).
Energy is 16-bit little-endian per NaitLee/Cat-Printer; rbaron encodes it
big-endian, which makes no difference at its default `0xffff`.

The order is `A3 A3 A4 BD AF BE A9`, then `A6` start, one `A2` per row, `A6`
end, `BD 08`, `A1`, `A3`. Frames longer than the link's write-without-response
size are split across several writes; compare `max_write_without_response` in
the `gatt` output with the 56 bytes of a row frame. The feed and print
commands require `--confirm`; they are separate invocations and are never run
by `scan`, `gatt`, or `status`.

## Results (2026-12-03, on the Mac)

The PD01 prints with this sequence, LSB-first, speed 32. Stripes are black
with clean edges at both `0x4000` and `0x8000`. The full-width solid block is
grey at `0x4000`, darker at `0x8000` but still lighter than the stripes.
Not tried: a slower speed (`--speed 48`), energy above `0x8000`.

`ae01` accepts 245-byte writes on this Mac, so frame splitting was not why an
earlier attempt fed blank paper. Which of the later changes fixed it (`BE 01`,
command order, `A9`, energy) was not isolated.

For a later integration: Barista already has a power setting,
`print_intensity` (0-255, default `0x5d`, `src/printer/index.ts`), built for
the MXW01. PD01 energy is 16-bit (`0x0000`-`0xffff`), so the stored value
cannot be passed through unchanged.

## A real receipt through the app's driver

The first receipt, at energy `0x8000`, was legible but faint; `0xc000` was
chosen and is what the app's default `print_intensity` (93) now gives a PD01.

`print_receipt.mjs` renders a made-up shot with the app's renderer and sends it
with `src/printer/gb01.ts`; `bridge.py` stands in for BlueZ. Run
`npm run build` in the repository root first.

```sh
node --no-warnings print_receipt.mjs /tmp/receipt.png          # preview only
node --no-warnings print_receipt.mjs /tmp/receipt.png --print  # uses paper
node --no-warnings print_receipt.mjs /tmp/receipt.png --print 174  # stronger (default is 93)
```

All received notifications are logged as raw hexadecimal bytes. The legacy
frame layout and command values follow the CC0 protocol reference in
[NaitLee/Cat-Printer](https://github.com/NaitLee/Cat-Printer/blob/main/printer_lib/commander.py)
and [rbaron/catprinter](https://github.com/rbaron/catprinter/blob/main/catprinter/cmds.py).
