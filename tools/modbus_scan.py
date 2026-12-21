#!/usr/bin/env python3
"""Find and compare Felicity holding registers (read-only, FC3).

  discover   Probe the address space and save every register that answers.
             Phase 1 reads one address every --stride (default 8);
             phase 2 reads every address of each 256-register page with a hit.
  snapshot   Re-read all registers from a discover map and save their values.
  diff       Show registers whose value differs between two files.

Files go to /config/felicity_scans (not tracked by git).

  python3 tools/modbus_scan.py discover                      # ~15-20 min
  python3 tools/modbus_scan.py snapshot felicity_scans/map_*.csv --label gen_off
  python3 tools/modbus_scan.py diff felicity_scans/snap_gen_off_*.csv felicity_scans/snap_gen_on_*.csv

Home Assistant keeps polling the same port, so expect a few Modbus errors in
its log while this runs. Nothing is ever written to the inverter.
"""
import argparse
import csv
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from modbus_probe import DEFAULT_PORT, open_port, read_holding  # noqa: E402

OUT_DIR = "/config/felicity_scans"


def probe(fd, slave, addr):
    values, err = read_holding(fd, slave, addr, 1, retries=3, timeout=0.6)
    if values is not None:
        return values[0], None
    return None, err


def save(path, rows, header=("address", "hex", "u16", "s16")):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(header)
        for addr, v in rows:
            w.writerow((addr, f"0x{addr:04X}", v, v - 65536 if v >= 32768 else v))
    return path


def load(path):
    with open(path) as f:
        return {int(r["address"]): int(r["u16"]) for r in csv.DictReader(f)}


def regions(addrs):
    out, start, prev = [], None, None
    for a in sorted(addrs):
        if start is None:
            start = prev = a
        elif a == prev + 1:
            prev = a
        else:
            out.append((start, prev))
            start = prev = a
    if start is not None:
        out.append((start, prev))
    return out


def cmd_discover(args, fd):
    ts = time.strftime("%Y%m%d_%H%M")
    hits, odd_errors = {}, {}
    total = (args.end - args.start) // args.stride + 1
    t0 = time.monotonic()
    print(f"Phase 1: {total} reads, stride {args.stride}", file=sys.stderr)
    for i, addr in enumerate(range(args.start, args.end + 1, args.stride)):
        v, err = probe(fd, args.slave, addr)
        if v is not None:
            hits[addr] = v
        elif err and "exception 2" not in err:
            odd_errors[addr] = err
        if i % 512 == 0:
            el = time.monotonic() - t0
            eta = el / (i + 1) * (total - i - 1)
            print(f"  {i}/{total}  0x{addr:04X}  hits={len(hits)}  eta {eta / 60:.0f} min", file=sys.stderr)
        time.sleep(args.delay)

    pages = sorted({a & 0xFF00 for a in hits} | {a & 0xFF00 for a in odd_errors})
    print(f"Phase 2: full scan of {len(pages)} page(s): {', '.join(f'0x{p:04X}' for p in pages)}", file=sys.stderr)
    for page in pages:
        for addr in range(page, page + 256):
            if addr in hits:
                continue
            v, err = probe(fd, args.slave, addr)
            if v is not None:
                hits[addr] = v
            elif err and "exception 2" not in err:
                odd_errors[addr] = err
            time.sleep(args.delay)

    path = save(os.path.join(OUT_DIR, f"map_{ts}.csv"), sorted(hits.items()))
    print(f"\n{len(hits)} registers answer. Saved {path}")
    print("Regions:")
    for a, b in regions(hits):
        print(f"  0x{a:04X}-0x{b:04X}  ({a}-{b}, {b - a + 1} regs)")
    if odd_errors:
        kinds = {}
        for a, e in odd_errors.items():
            kinds.setdefault(e, []).append(a)
        print("Non-standard errors (worth a look):")
        for e, addrs in kinds.items():
            rs = ", ".join(f"0x{a:04X}-0x{b:04X}" for a, b in regions(addrs))
            print(f"  {e}: {rs}")


def cmd_snapshot(args, fd):
    addrs = sorted(load(args.map))
    rows, missing = [], 0
    for addr in addrs:
        v, _ = probe(fd, args.slave, addr)
        if v is None:
            missing += 1
            continue
        rows.append((addr, v))
        time.sleep(args.delay)
    label = f"{args.label}_" if args.label else ""
    path = save(os.path.join(OUT_DIR, f"snap_{label}{time.strftime('%Y%m%d_%H%M%S')}.csv"), rows)
    print(f"{len(rows)} registers saved to {path}" + (f" ({missing} did not answer)" if missing else ""))


def cmd_diff(args):
    a, b = load(args.a), load(args.b)
    changed = [k for k in sorted(set(a) & set(b)) if a[k] != b[k]]
    if not changed:
        print("No differences.")
    for k in changed:
        sa = a[k] - 65536 if a[k] >= 32768 else a[k]
        sb = b[k] - 65536 if b[k] >= 32768 else b[k]
        print(f"{k} 0x{k:04X}: {sa} -> {sb}  (delta {sb - sa})")
    only = sorted(set(a) ^ set(b))
    if only:
        print(f"{len(only)} register(s) present in only one file: "
              + ", ".join(f"0x{x:04X}" for x in only[:20]) + (" ..." if len(only) > 20 else ""))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--port", default=DEFAULT_PORT)
    ap.add_argument("--slave", type=int, default=1)
    ap.add_argument("--delay", type=float, default=0.03, help="pause between reads (s)")
    sub = ap.add_subparsers(dest="cmd", required=True)
    d = sub.add_parser("discover")
    d.add_argument("--start", type=lambda x: int(x, 0), default=0x0000)
    d.add_argument("--end", type=lambda x: int(x, 0), default=0xFFFF)
    d.add_argument("--stride", type=int, default=8)
    s = sub.add_parser("snapshot")
    s.add_argument("map")
    s.add_argument("--label", default="")
    df = sub.add_parser("diff")
    df.add_argument("a")
    df.add_argument("b")
    args = ap.parse_args()

    if args.cmd == "diff":
        return cmd_diff(args)
    fd = open_port(args.port)
    try:
        cmd_discover(args, fd) if args.cmd == "discover" else cmd_snapshot(args, fd)
    finally:
        os.close(fd)


if __name__ == "__main__":
    main()
