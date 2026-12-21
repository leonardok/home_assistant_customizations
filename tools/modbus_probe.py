#!/usr/bin/env python3
"""Read holding registers (Modbus RTU, FC3) straight from the serial port.

Stdlib only. Home Assistant keeps the port open too, so a reply can collide
with one of its polls: each read is retried and checked by CRC. Read-only:
this script never writes to the inverter.

  python3 tools/modbus_probe.py 4500:13 4502 4509 4362
  python3 tools/modbus_probe.py --port /dev/ttyUSB0 --slave 1 0x1194:13
  python3 tools/modbus_probe.py --compact 4495-4515     # one line per register
"""
import argparse
import os
import select
import struct
import termios
import time
import tty

DEFAULT_PORT = "/dev/serial/by-id/usb-FTDI_FT232R_USB_UART_A51F755Z-if00-port0"
EXCEPTIONS = {1: "illegal function", 2: "illegal data address", 3: "illegal data value",
              4: "device failure", 6: "device busy"}


def crc16(data: bytes) -> int:
    crc = 0xFFFF
    for b in data:
        crc ^= b
        for _ in range(8):
            crc = (crc >> 1) ^ 0xA001 if crc & 1 else crc >> 1
    return crc


def open_port(path, baud=termios.B9600):
    fd = os.open(path, os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK)
    tty.setraw(fd)
    attrs = termios.tcgetattr(fd)
    attrs[2] = (attrs[2] & ~(termios.PARENB | termios.CSTOPB | termios.CSIZE)) | termios.CS8 | termios.CLOCAL | termios.CREAD
    attrs[4] = attrs[5] = baud
    termios.tcsetattr(fd, termios.TCSANOW, attrs)
    return fd


def read_frame(fd, expected_len, timeout):
    buf, deadline = b"", time.monotonic() + timeout
    while time.monotonic() < deadline:
        r, _, _ = select.select([fd], [], [], 0.05)
        if r:
            # Home Assistant has the same port open: it can drain the bytes
            # between select() and read(), which raises EAGAIN here.
            try:
                chunk = os.read(fd, 256)
            except (BlockingIOError, InterruptedError):
                continue
            if not chunk:
                continue
            buf += chunk
            if len(buf) >= 5 and buf[1] & 0x80:  # exception reply is always 5 bytes
                return buf[:5]
            if len(buf) >= expected_len:
                return buf[:expected_len]
    return buf


def read_holding(fd, slave, address, count, retries=4, timeout=1.0):
    req = struct.pack(">BBHH", slave, 3, address, count)
    req += struct.pack("<H", crc16(req))
    expected = 5 + 2 * count
    last = "no reply"
    for attempt in range(retries):
        termios.tcflush(fd, termios.TCIOFLUSH)
        os.write(fd, req)
        resp = read_frame(fd, expected, timeout)
        if len(resp) < 5:
            last = f"no/short reply ({len(resp)} bytes)"
        elif crc16(resp[:-2]) != struct.unpack("<H", resp[-2:])[0]:
            last = "bad CRC (probably collided with an HA poll)"
        elif resp[0] != slave:
            last = f"reply from another slave id {resp[0]}"
        elif resp[1] == 0x83:
            return None, f"Modbus exception {resp[2]} ({EXCEPTIONS.get(resp[2], '?')})"
        elif resp[1] == 3 and resp[2] == 2 * count:
            return struct.unpack(f">{count}H", resp[3:3 + 2 * count]), None
        else:
            last = f"unexpected reply {resp.hex()}"
        time.sleep(0.3 + 0.2 * attempt)
    return None, last


def parse_targets(items):
    """ADDR, ADDR:COUNT (one block read) or FIRST-LAST (one read per register)."""
    for t in items:
        if "-" in t:
            first, last = (int(x, 0) for x in t.split("-", 1))
            for a in range(first, last + 1):
                yield a, 1
        else:
            addr, _, cnt = t.partition(":")
            yield int(addr, 0), int(cnt or 1)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("targets", nargs="+", help="ADDRESS, ADDRESS:COUNT or FIRST-LAST (decimal or 0x hex)")
    ap.add_argument("--compact", action="store_true", help="one line per read")
    ap.add_argument("--port", default=DEFAULT_PORT)
    ap.add_argument("--slave", type=int, default=1)
    args = ap.parse_args()

    fd = open_port(args.port)
    try:
        for addr, count in parse_targets(args.targets):
            values, err = read_holding(fd, args.slave, addr, count)
            if args.compact:
                shown = err if err else " ".join(
                    f"{v}" if v < 32768 else f"{v}({v - 65536})" for v in values)
                print(f"{addr} 0x{addr:04X}: {shown}")
                time.sleep(0.1)
                continue
            if err:
                print(f"{addr} (0x{addr:04X}) x{count}: ERROR {err}")
                continue
            print(f"{addr} (0x{addr:04X}) x{count}:")
            for i, v in enumerate(values):
                s = v - 65536 if v >= 32768 else v
                print(f"  {addr + i:5d} 0x{addr + i:04X}  u={v:5d}  s={s:6d}")
            time.sleep(0.2)
    finally:
        os.close(fd)


if __name__ == "__main__":
    main()
