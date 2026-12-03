import asyncio
import unittest

import probe


class PatternTests(unittest.TestCase):
    def test_rows_are_48_bytes_and_first_40_are_solid_black(self):
        for bit_order in ("lsb", "msb"):
            for y in range(probe.BLACK_BLOCK_ROWS):
                self.assertEqual(probe.pattern_row(y, bit_order), b"\xff" * 48)
            self.assertEqual(probe.pattern_row(0, bit_order, invert=True), b"\x00" * 48)
            self.assertEqual(len(probe.pattern_row(40, bit_order)), 48)
        self.assertEqual(probe.PATTERN_ROWS, 150)

    def test_stripes_exercise_both_bit_orders_and_inversion(self):
        lsb = probe.pattern_row(probe.BLACK_BLOCK_ROWS, "lsb")
        msb = probe.pattern_row(probe.BLACK_BLOCK_ROWS, "msb")
        inverted = probe.pattern_row(probe.BLACK_BLOCK_ROWS, "lsb", invert=True)

        self.assertNotEqual(lsb, msb)
        self.assertEqual(inverted, bytes(value ^ 0xFF for value in lsb))


class ProtocolTests(unittest.TestCase):
    def test_quality_energy_and_image_mode_frames(self):
        self.assertEqual(
            probe.frame(0xA4, bytes((probe.QUALITY_200_DPI,))),
            bytes.fromhex("51 78 a4 00 01 00 32 9e ff"),
        )
        self.assertEqual(
            probe.frame(0xAF, (0x3000).to_bytes(2, "little")),
            bytes.fromhex("51 78 af 00 02 00 00 30 90 ff"),
        )
        self.assertEqual(probe.frame(0xBE, b"\x01"), bytes.fromhex("51 78 be 00 01 00 01 07 ff"))

    def test_print_job_order(self):
        rows = [probe.pattern_row(0), probe.pattern_row(probe.BLACK_BLOCK_ROWS)]
        job = probe.print_commands(rows, 0x4000, 32, 120)

        self.assertEqual(
            [command for command, _ in job],
            [0xA3, 0xA3, 0xA4, 0xBD, 0xAF, 0xBE, 0xA9, 0xA6,
             0xA2, 0xA2, 0xA6, 0xBD, 0xA1, 0xA3],
        )
        self.assertEqual(job[4], (0xAF, b"\x00\x40"))
        self.assertEqual(job[5], (0xBE, b"\x01"))
        self.assertEqual([payload for command, payload in job if command == 0xA2], rows)
        self.assertEqual(
            probe.frame(0xA6, probe.LATTICE_START)[-2:], bytes((0xA1, 0xFF))
        )
        self.assertEqual(probe.frame(0xA6, probe.LATTICE_END)[-2:], bytes((0x11, 0xFF)))

    def test_long_frames_are_split_to_the_link_write_size(self):
        class Char:
            properties = ["write-without-response"]

            def __init__(self, size):
                self.max_write_without_response_size = size

        class Client:
            def __init__(self, size):
                self.writes = []
                self.services = self
                self.char = Char(size)

            def get_characteristic(self, uuid):
                return self.char

            async def write_gatt_char(self, char, data, response):
                self.writes.append(bytes(data))

        row = probe.pattern_row(0)
        for size, lengths in ((20, [20, 20, 16]), (182, [56])):
            client = Client(size)
            asyncio.run(probe.write_frame(client, 0xA2, row))
            self.assertEqual([len(w) for w in client.writes], lengths)
            self.assertEqual(b"".join(client.writes), probe.frame(0xA2, row))

    def test_ae02_pause_and_resume_control_row_flow(self):
        async def check_flow():
            flow_resumed = asyncio.Event()
            flow_resumed.set()
            received = []
            handler = probe.notification_handler(received, probe.NOTIFY_UUID, flow_resumed)

            handler(None, bytearray(probe.FLOW_PAUSE))
            self.assertFalse(flow_resumed.is_set())
            handler(None, bytearray(probe.FLOW_RESUME))
            self.assertTrue(flow_resumed.is_set())
            self.assertEqual(received, [probe.FLOW_PAUSE, probe.FLOW_RESUME])

        asyncio.run(check_flow())


if __name__ == "__main__":
    unittest.main()
