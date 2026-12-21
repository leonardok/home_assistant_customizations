#!/usr/bin/env python3
"""Find and compare Felicity holding registers (read-only, FC3).

  discover   Probe the address space and save every register that answers.
             Phase 1 reads one address every --stride (default 8);
             phase 2 reads every address of each 256-register page with a hit.
             Each hit is re-read (--verify) so replies to HA's polls are dropped.
             Progress is saved to discover_<ts>.json; --resume continues it.
  snapshot   Re-read all registers from a discover map and save their values.
  diff       Show registers whose value differs between two files.
  show       Compact dump of a map or snapshot (runs as v*n, ASCII when printable).

Files go to /config/felicity_scans (not tracked by git).

  python3 tools/modbus_scan.py discover                      # ~15-20 min
  python3 tools/modbus_scan.py discover --resume felicity_scans/discover_*.json
  python3 tools/modbus_scan.py snapshot felicity_scans/map_*.csv --label gen_off
  python3 tools/modbus_scan.py diff felicity_scans/snap_gen_off_*.csv felicity_scans/snap_gen_on_*.csv

Home Assistant keeps polling the same port, so expect a few Modbus errors in
its log while this runs. Nothing is ever written to the inverter.
"""
import argparse
import csv
import json
import os
import random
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


def confirm(fd, slave, addr, times, delay):
    """Re-read a hit. A reply that was really meant for one of Home Assistant's
    polls shows up here as exception 2 (the address does not exist)."""
    for _ in range(times):
        time.sleep(delay + random.uniform(0.05, 0.25))
        v, err = probe(fd, slave, addr)
        if v is None and err and "exception 2" in err:
            return False
        if v is None:  # collision or timeout: one more chance
            time.sleep(0.3)
            v, err = probe(fd, slave, addr)
            if v is None:
                return False
    return True


def save_state(path, state):
    tmp = path + ".tmp"
    with open(tmp, "w") as f:
        json.dump(state, f)
    os.replace(tmp, path)


def report(path, hits, odd_errors, rejected):
    print(f"\n{len(hits)} registers answer. Saved {path}")
    print("Regions:")
    for a, b in regions(hits):
        print(f"  0x{a:04X}-0x{b:04X}  ({a}-{b}, {b - a + 1} regs)")
    if rejected:
        print(f"Rejected as collisions (did not answer again): {len(rejected)}")
    if odd_errors:
        kinds = {}
        for a, e in odd_errors.items():
            kinds.setdefault(e, []).append(a)
        print("Non-standard errors (worth a look):")
        for e, addrs in kinds.items():
            rs = ", ".join(f"0x{a:04X}-0x{b:04X}" for a, b in regions(addrs))
            print(f"  {e} ({len(addrs)}): {rs[:600]}")


def cmd_discover(args, fd):
    if args.resume:
        with open(args.resume) as f:
            st = json.load(f)
        state_path = args.resume
        print(f"Resuming {state_path}", file=sys.stderr)
    else:
        ts = time.strftime("%Y%m%d_%H%M")
        st = {"ts": ts, "start": args.start, "end": args.end, "stride": args.stride,
              "phase1_next": args.start, "hits": {}, "odd": {}, "rejected": [], "pages_done": []}
        state_path = os.path.join(OUT_DIR, f"discover_{ts}.json")
        os.makedirs(OUT_DIR, exist_ok=True)
    hits = {int(k): v for k, v in st["hits"].items()}
    odd = {int(k): v for k, v in st["odd"].items()}
    rejected = set(st["rejected"])

    def checkpoint():
        st["hits"] = {str(k): v for k, v in hits.items()}
        st["odd"] = {str(k): v for k, v in odd.items()}
        st["rejected"] = sorted(rejected)
        save_state(state_path, st)

    def try_addr(addr):
        v, err = probe(fd, args.slave, addr)
        if v is not None:
            if confirm(fd, args.slave, addr, args.verify, args.delay):
                hits[addr] = v
                odd.pop(addr, None)
            else:
                rejected.add(addr)
        elif err and "exception 2" not in err:
            odd[addr] = err
        time.sleep(args.delay)

    try:
        first = st["phase1_next"]
        addrs = list(range(first, st["end"] + 1, st["stride"]))
        total = (st["end"] - st["start"]) // st["stride"] + 1
        t0 = time.monotonic()
        if addrs:
            print(f"Phase 1: {len(addrs)} of {total} reads left, stride {st['stride']}", file=sys.stderr)
        for i, addr in enumerate(addrs):
            try_addr(addr)
            st["phase1_next"] = addr + st["stride"]
            if i % 256 == 0:
                checkpoint()
                el = time.monotonic() - t0
                eta = el / (i + 1) * (len(addrs) - i - 1)
                print(f"  0x{addr:04X}  hits={len(hits)}  rejected={len(rejected)}  eta {eta / 60:.0f} min",
                      file=sys.stderr, flush=True)
        st["phase1_next"] = st["end"] + 1
        checkpoint()

        # Only pages with a confirmed hit get the full scan; timeouts alone do not.
        pages = sorted({a & 0xFF00 for a in hits} - set(st["pages_done"]))
        print(f"Phase 2: full scan of {len(pages)} page(s): {', '.join(f'0x{p:04X}' for p in pages)}",
              file=sys.stderr, flush=True)
        t0 = time.monotonic()
        for n, page in enumerate(pages):
            for addr in range(page, page + 256):
                if addr not in hits:
                    try_addr(addr)
            st["pages_done"].append(page)
            checkpoint()
            el = time.monotonic() - t0
            eta = el / (n + 1) * (len(pages) - n - 1)
            print(f"  page 0x{page:04X} done ({n + 1}/{len(pages)})  hits={len(hits)}  eta {eta / 60:.0f} min",
                  file=sys.stderr, flush=True)
    except KeyboardInterrupt:
        checkpoint()
        print(f"\nInterrupted. Resume with: --resume {state_path}", file=sys.stderr)
        return
    except Exception:
        checkpoint()
        print(f"\nCrashed; progress kept. Resume with: --resume {state_path}", file=sys.stderr)
        raise

    path = save(os.path.join(OUT_DIR, f"map_{st['ts']}.csv"), sorted(hits.items()))
    report(path, hits, odd, rejected)


def read_block(fd, slave, addr, count):
    values, err = read_holding(fd, slave, addr, count, retries=3, timeout=1.0)
    return values, err


def cmd_snapshot(args, fd):
    """Read each contiguous region of the map in blocks of --block registers.
    A block that fails (some firmwares refuse multi-register reads in places)
    is re-read one register at a time."""
    addrs = sorted(load(args.map))
    rows, missing, blocks, fallbacks = [], 0, 0, 0
    t0 = time.monotonic()
    for a, b in regions(addrs):
        for start in range(a, b + 1, args.block):
            count = min(args.block, b + 1 - start)
            values, err = read_block(fd, args.slave, start, count) if count > 1 else (None, "single")
            blocks += 1
            if values is not None:
                rows.extend(zip(range(start, start + count), values))
            else:
                fallbacks += count > 1
                for addr in range(start, start + count):
                    v, _ = probe(fd, args.slave, addr)
                    if v is None:
                        missing += 1
                    else:
                        rows.append((addr, v))
                    time.sleep(args.delay)
            time.sleep(args.delay)
    label = f"{args.label}_" if args.label else ""
    path = save(os.path.join(OUT_DIR, f"snap_{label}{time.strftime('%Y%m%d_%H%M%S')}.csv"), rows)
    print(f"{len(rows)} registers saved to {path} in {time.monotonic() - t0:.0f} s"
          + (f", {fallbacks} block(s) read one by one" if fallbacks else "")
          + (f" ({missing} did not answer)" if missing else ""))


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


def fmt_run(v, n):
    t = str(v - 65536) if v >= 32768 and v > 65000 else str(v)
    return f"{t}*{n}" if n > 1 else t


def ascii_of(values):
    raw = b"".join(bytes(((v >> 8) & 0xFF, v & 0xFF)) for v in values)
    printable = sum(32 <= c < 127 for c in raw)
    if printable < max(4, len(raw) // 2):
        return ""
    return "".join(chr(c) if 32 <= c < 127 else "." for c in raw)


def cmd_show(args):
    """Compact dump: N values per line, runs of the same value as v*count,
    ASCII next to the line when most bytes are printable."""
    data = load(args.file)
    wanted = None
    if args.ranges:
        wanted = set()
        for r in args.ranges:
            a, _, b = r.partition("-")
            wanted.update(range(int(a, 0), int(b or a, 0) + 1))
    addrs = sorted(a for a in data if wanted is None or a in wanted)
    for a, b in regions(addrs):
        vals = [data[x] for x in range(a, b + 1)]
        print(f"# {a}-{b} (0x{a:04X}-0x{b:04X}) {len(vals)} regs, {len(set(vals))} distinct")
        if args.summary and len(vals) > args.summary:
            common = sorted({v: vals.count(v) for v in set(vals)}.items(), key=lambda kv: -kv[1])[:8]
            print("  most common: " + ", ".join(f"{v}x{n}" for v, n in common))
            continue
        for start in range(0, len(vals), args.width):
            chunk = vals[start:start + args.width]
            parts, j = [], 0
            while j < len(chunk):
                k = j
                while k < len(chunk) and chunk[k] == chunk[j]:
                    k += 1
                parts.append(fmt_run(chunk[j], k - j))
                j = k
            text = ascii_of(chunk)
            print(f"{a + start:5d} " + " ".join(parts) + (f"  |{text}|" if text else ""))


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
    d.add_argument("--verify", type=int, default=2, help="re-reads needed to accept a hit")
    d.add_argument("--resume", metavar="STATE_JSON", help="continue an interrupted discover")
    s = sub.add_parser("snapshot")
    s.add_argument("map")
    s.add_argument("--label", default="")
    s.add_argument("--block", type=int, default=32, help="registers per read (1 = one by one)")
    sh = sub.add_parser("show")
    sh.add_argument("file")
    sh.add_argument("ranges", nargs="*", help="FIRST-LAST to limit the dump (decimal or 0x)")
    sh.add_argument("--width", type=int, default=10)
    sh.add_argument("--summary", type=int, default=0, metavar="N",
                    help="for regions longer than N, print only the most common values")
    df = sub.add_parser("diff")
    df.add_argument("a")
    df.add_argument("b")
    args = ap.parse_args()

    if args.cmd == "diff":
        return cmd_diff(args)
    if args.cmd == "show":
        return cmd_show(args)
    fd = open_port(args.port)
    try:
        cmd_discover(args, fd) if args.cmd == "discover" else cmd_snapshot(args, fd)
    finally:
        os.close(fd)


if __name__ == "__main__":
    main()
