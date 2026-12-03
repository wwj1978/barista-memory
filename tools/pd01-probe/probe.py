#!/usr/bin/env python3
"""Standalone BLE probe for the PD01's legacy Cat-Printer protocol."""

from __future__ import annotations

import argparse
import asyncio
from datetime import datetime
import sys
from collections.abc import Callable

from bleak import BleakClient, BleakScanner
from bleak.backends.characteristic import BleakGATTCharacteristic
from bleak.backends.device import BLEDevice
from bleak.exc import BleakError


PRINTER_NAME = "PD01"
SCAN_SECONDS = 8.0
WRITE_UUID = "0000ae01-0000-1000-8000-00805f9b34fb"
NOTIFY_UUID = "0000ae02-0000-1000-8000-00805f9b34fb"
PAPER_WIDTH = 384
BYTES_PER_ROW = PAPER_WIDTH // 8
PATTERN_ROWS = 150
BLACK_BLOCK_ROWS = 40
STRIPE_WIDTH_PX = 20
QUALITY_200_DPI = 0x32
LATTICE_START = bytes.fromhex("aa 55 17 38 44 5f 5f 5f 44 38 2c")
LATTICE_END = bytes.fromhex("aa 55 17 00 00 00 00 00 00 00 17")
DEFAULT_ENERGY = 0x8000
MIN_WRITE_SIZE = 20  # ATT MTU 23 minus the 3-byte header
WRITE_GAP_SECONDS = 0.02
FLOW_PAUSE = bytes.fromhex("51 78 ae 01 01 00 10 70 ff")
FLOW_RESUME = bytes.fromhex("51 78 ae 01 01 00 00 00 ff")


class ProbeError(Exception):
    """Expected probe or device-selection failure."""


def crc8(payload: bytes) -> int:
    crc = 0
    for byte in payload:
        crc ^= byte
        for _ in range(8):
            crc = ((crc << 1) ^ 0x07) & 0xFF if crc & 0x80 else (crc << 1) & 0xFF
    return crc


def frame(command: int, payload: bytes) -> bytes:
    if len(payload) > 0xFF:
        raise ValueError(f"legacy frame payload too large: {len(payload)}")
    header = bytes((0x51, 0x78, command, 0x00, len(payload), 0x00))
    return header + payload + bytes((crc8(payload), 0xFF))


def pattern_row(y: int, bit_order: str = "lsb", invert: bool = False) -> bytes:
    if bit_order not in {"lsb", "msb"}:
        raise ValueError(f"unsupported bit order: {bit_order}")
    row = bytearray(BYTES_PER_ROW)
    for x in range(PAPER_WIDTH):
        black = y < BLACK_BLOCK_ROWS or (x // STRIPE_WIDTH_PX) % 2 == 0
        if black != invert:
            bit = x % 8 if bit_order == "lsb" else 7 - (x % 8)
            row[x // 8] |= 1 << bit
    return bytes(row)


def print_commands(
    rows: list[bytes],
    energy: int,
    speed: int,
    feed_pixels: int,
) -> list[tuple[int, bytes]]:
    """A whole print job, in the order of NaitLee/Cat-Printer's PrinterDriver."""
    return [
        (0xA3, b"\x00"),  # device state
        (0xA3, b"\x00"),  # start printing: byte-identical to the state request
        (0xA4, bytes((QUALITY_200_DPI,))),
        (0xBD, bytes((speed,))),
        (0xAF, energy.to_bytes(2, "little")),
        (0xBE, b"\x01"),  # applies the energy; both references send 01, also for images
        (0xA9, b"\x00"),  # update device
        (0xA6, LATTICE_START),
        *((0xA2, row) for row in rows),
        (0xA6, LATTICE_END),
        (0xBD, b"\x08"),
        (0xA1, feed_pixels.to_bytes(2, "little")),
        (0xA3, b"\x00"),
    ]


def is_target(device: BLEDevice) -> bool:
    name = (device.name or "").strip().casefold()
    return name == PRINTER_NAME.casefold() or name.startswith(PRINTER_NAME.casefold() + "-")


async def scan_for_printer() -> list[BLEDevice]:
    print(f"Scanning for BLE device named {PRINTER_NAME!r} ({SCAN_SECONDS:g}s)...", flush=True)
    devices = await BleakScanner.discover(timeout=SCAN_SECONDS)
    found = [device for device in devices if is_target(device)]
    for device in found:
        print(f"Found: name={device.name!r}, macOS BLE identifier={device.address}")
    if not found:
        print(f"No device named {PRINTER_NAME!r} found.")
    return found


async def connect_printer() -> BleakClient:
    found = await scan_for_printer()
    if not found:
        raise ProbeError("PD01 was not found; make sure it is on and nearby.")
    if len(found) > 1:
        choices = ", ".join(f"{d.name} ({d.address})" for d in found)
        raise ProbeError(f"Found multiple PD01 devices; refusing to choose: {choices}")

    device = found[0]
    client = BleakClient(device, timeout=15.0)
    print(f"Connecting to {device.name!r} ({device.address})...", flush=True)
    await client.connect()
    print("Connected.")
    return client


def characteristic(client: BleakClient, uuid: str) -> BleakGATTCharacteristic:
    result = client.services.get_characteristic(uuid)
    if result is None:
        raise ProbeError(f"Required GATT characteristic {uuid} was not found.")
    return result


def dump_gatt(client: BleakClient) -> None:
    print("GATT services and characteristics:")
    for service in client.services:
        print(f"  Service {service.uuid} ({service.description})")
        for char in service.characteristics:
            props = ", ".join(char.properties) or "(none)"
            max_write = getattr(char, "max_write_without_response_size", None)
            extra = f", max_write_without_response={max_write}" if max_write else ""
            print(f"    Characteristic {char.uuid} ({char.description}): {props}{extra}")


def notification_handler(
    received: list[bytes],
    char_uuid: str,
    flow_resumed: asyncio.Event | None = None,
) -> Callable[[object, bytearray], None]:
    def handle(sender: object, data: bytearray) -> None:
        raw = bytes(data)
        received.append(raw)
        stamp = datetime.now().astimezone().isoformat(timespec="milliseconds")
        print(f"NOTIFY {stamp} sender={sender}: {raw.hex(' ')}", flush=True)
        if char_uuid == NOTIFY_UUID and flow_resumed is not None:
            if raw == FLOW_PAUSE:
                flow_resumed.clear()
                print("FLOW: paused by printer.", flush=True)
            elif raw == FLOW_RESUME:
                flow_resumed.set()
                print("FLOW: resumed by printer.", flush=True)

    return handle


async def subscribe_notifications(
    client: BleakClient,
    flow_resumed: asyncio.Event | None = None,
) -> list[bytes]:
    notify_chars = [
        char
        for service in client.services
        for char in service.characteristics
        if "notify" in char.properties or "indicate" in char.properties
    ]
    if not notify_chars:
        raise ProbeError("No GATT characteristics advertise notify or indicate.")
    received: list[bytes] = []
    for notify_char in notify_chars:
        handler = notification_handler(received, notify_char.uuid, flow_resumed)
        await client.start_notify(notify_char, handler)
        print(f"Subscribed to {notify_char.uuid}; logging every notification.", flush=True)
    return received


async def write_frame(
    client: BleakClient,
    command: int,
    payload: bytes,
    flow_resumed: asyncio.Event | None = None,
) -> None:
    write_char = characteristic(client, WRITE_UUID)
    if not ({"write", "write-without-response"} & set(write_char.properties)):
        raise ProbeError(f"{WRITE_UUID} is not writable: {write_char.properties}")
    use_response = "write-without-response" not in write_char.properties
    packet = frame(command, payload)
    print(f"TX: {packet.hex(' ')}", flush=True)
    # A write without response longer than the link allows is not split for us
    # and can vanish silently: a row frame is 56 bytes, a feed frame only 10.
    size = len(packet)
    if not use_response:
        size = getattr(write_char, "max_write_without_response_size", None) or MIN_WRITE_SIZE
    for start in range(0, len(packet), size):
        if flow_resumed is not None:
            await flow_resumed.wait()
        await client.write_gatt_char(write_char, packet[start : start + size], response=use_response)
        await asyncio.sleep(WRITE_GAP_SECONDS)


async def collect_notifications(seconds: float, received: list[bytes]) -> None:
    await asyncio.sleep(seconds)
    if not received:
        print(f"No notifications received in {seconds:g}s.")


async def run_scan() -> None:
    found = await scan_for_printer()
    if not found:
        raise ProbeError("PD01 was not found.")


async def run_gatt() -> None:
    client = await connect_printer()
    try:
        dump_gatt(client)
    finally:
        await client.disconnect()


async def run_status() -> None:
    client = await connect_printer()
    try:
        dump_gatt(client)
        received = await subscribe_notifications(client)
        print("Sending legacy device-state request (command 0xA3, payload 00).")
        await write_frame(client, 0xA3, b"\x00")
        await collect_notifications(5.0, received)
    finally:
        await client.disconnect()


async def run_feed(pixels: int) -> None:
    client = await connect_printer()
    try:
        dump_gatt(client)
        received = await subscribe_notifications(client)
        print(f"Feeding {pixels} dot(s) using legacy command 0xA1.")
        await write_frame(client, 0xA1, pixels.to_bytes(2, "little"))
        await collect_notifications(3.0, received)
    finally:
        await client.disconnect()


async def run_pattern(
    energy: int,
    speed: int,
    feed_pixels: int,
    bit_order: str,
    invert: bool,
) -> None:
    client = await connect_printer()
    try:
        dump_gatt(client)
        flow_resumed = asyncio.Event()
        flow_resumed.set()
        received = await subscribe_notifications(client, flow_resumed)
        print(
            f"Printing {PATTERN_ROWS} rows (first {BLACK_BLOCK_ROWS} solid black), "
            f"energy=0x{energy:04x}, speed={speed}, bit-order={bit_order}, invert={invert}."
        )
        rows = [pattern_row(y, bit_order, invert) for y in range(PATTERN_ROWS)]
        for command, payload in print_commands(rows, energy, speed, feed_pixels):
            await write_frame(client, command, payload, flow_resumed)
        await collect_notifications(5.0, received)
    finally:
        await client.disconnect()


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("scan", help="scan for the PD01 by advertised name")
    commands.add_parser("gatt", help="connect and list every GATT service and characteristic")
    commands.add_parser("status", help="send the legacy device-state request and log notifications")

    feed = commands.add_parser("feed", help="feed a small amount of paper")
    feed.add_argument("--pixels", type=int, default=24, help="paper-feed distance in dots (default: 24)")
    feed.add_argument("--confirm", action="store_true", help="confirm intentional paper movement")

    pattern = commands.add_parser("pattern", help="print a 384-dot-wide stripe test")
    pattern.add_argument(
        "--energy",
        type=lambda value: int(value, 0),
        default=DEFAULT_ENERGY,
        help="thermal energy, 0x0000-0xffff (default: 0x8000)",
    )
    pattern.add_argument("--speed", type=int, default=32, help="printing speed (default: 32)")
    pattern.add_argument(
        "--feed-pixels",
        type=int,
        default=120,
        help="paper feed after pattern in dots (default: 120)",
    )
    pattern.add_argument(
        "--bit-order",
        choices=("lsb", "msb"),
        default="lsb",
        help="pixel bit order within each byte (default: lsb)",
    )
    pattern.add_argument("--invert", action="store_true", help="invert black and white in the test pattern")
    pattern.add_argument("--confirm", action="store_true", help="confirm intentional printing")
    return parser


async def dispatch(args: argparse.Namespace) -> None:
    if args.command == "scan":
        await run_scan()
    elif args.command == "gatt":
        await run_gatt()
    elif args.command == "status":
        await run_status()
    elif args.command == "feed":
        if not args.confirm:
            raise ProbeError("Paper movement requires --confirm.")
        if not 1 <= args.pixels <= 128:
            raise ProbeError("--pixels must be between 1 and 128.")
        await run_feed(args.pixels)
    elif args.command == "pattern":
        if not args.confirm:
            raise ProbeError("Printing requires --confirm.")
        if not 0 <= args.energy <= 0xFFFF:
            raise ProbeError("--energy must be between 0 and 0xffff.")
        if not 1 <= args.speed <= 0xFF:
            raise ProbeError("--speed must be between 1 and 255.")
        if not 0 <= args.feed_pixels <= 0xFFFF:
            raise ProbeError("--feed-pixels must be between 0 and 0xffff.")
        await run_pattern(args.energy, args.speed, args.feed_pixels, args.bit_order, args.invert)


def main() -> int:
    args = build_parser().parse_args()
    try:
        asyncio.run(dispatch(args))
    except (BleakError, ProbeError) as error:
        print(f"probe error: {error}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("Interrupted.", file=sys.stderr)
        return 130
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
