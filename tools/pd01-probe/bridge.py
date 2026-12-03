"""BLE transport for print_receipt.mjs on a Mac: hex lines in, hex notifications out.

It knows nothing about the protocol; the app's driver does all the talking.
"""
import asyncio
import contextlib
import sys

import probe


async def main() -> None:
    with contextlib.redirect_stdout(sys.stderr):  # stdout carries only the pipe protocol
        client = await probe.connect_printer()
    try:
        await client.start_notify(probe.NOTIFY_UUID, lambda _, data: print(f"n {data.hex()}", flush=True))
        char = probe.characteristic(client, probe.WRITE_UUID)
        print(f"ready {char.max_write_without_response_size}", flush=True)
        while line := await asyncio.to_thread(sys.stdin.readline):
            await client.write_gatt_char(char, bytes.fromhex(line.strip()), response=False)
            print("ok", flush=True)
    finally:
        await client.disconnect()


asyncio.run(main())
