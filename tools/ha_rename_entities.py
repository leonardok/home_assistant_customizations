#!/usr/bin/env python3
"""Rename Home Assistant entity IDs through the WebSocket API (stdlib only).

Renaming through the entity registry lets the recorder move history and
long-term statistics to the new ID.

Run from the HA terminal add-on (uses $SUPERVISOR_TOKEN):
  python3 tools/ha_rename_entities.py tools/rename_map.json           # dry run
  python3 tools/ha_rename_entities.py tools/rename_map.json --apply   # rename
"""
import base64
import glob
import json
import os
import socket
import struct
import sys

HOST, PORT, PATH = "supervisor", 80, "/core/websocket"


class WS:
    def __init__(self):
        self.sock = socket.create_connection((HOST, PORT), timeout=30)
        key = base64.b64encode(os.urandom(16)).decode()
        req = (
            f"GET {PATH} HTTP/1.1\r\nHost: {HOST}\r\nUpgrade: websocket\r\n"
            f"Connection: Upgrade\r\nSec-WebSocket-Key: {key}\r\n"
            "Sec-WebSocket-Version: 13\r\n\r\n"
        )
        self.sock.sendall(req.encode())
        head = b""
        while b"\r\n\r\n" not in head:
            chunk = self.sock.recv(1)
            if not chunk:
                raise SystemExit("WebSocket handshake failed: connection closed")
            head += chunk
        if b" 101 " not in head.split(b"\r\n", 1)[0]:
            raise SystemExit("WebSocket handshake failed: " + head.decode(errors="replace"))
        self.next_id = 1

    def _recv_exact(self, n):
        buf = b""
        while len(buf) < n:
            chunk = self.sock.recv(n - len(buf))
            if not chunk:
                raise SystemExit("Connection closed by Home Assistant")
            buf += chunk
        return buf

    def send(self, obj):
        data = json.dumps(obj).encode()
        header = bytearray([0x81])
        n = len(data)
        if n < 126:
            header.append(0x80 | n)
        elif n < 65536:
            header.append(0x80 | 126)
            header += struct.pack(">H", n)
        else:
            header.append(0x80 | 127)
            header += struct.pack(">Q", n)
        mask = os.urandom(4)
        header += mask
        self.sock.sendall(bytes(header) + bytes(b ^ mask[i % 4] for i, b in enumerate(data)))

    def recv(self):
        payload = b""
        while True:
            b1, b2 = self._recv_exact(2)
            opcode, n = b1 & 0x0F, b2 & 0x7F
            if n == 126:
                n = struct.unpack(">H", self._recv_exact(2))[0]
            elif n == 127:
                n = struct.unpack(">Q", self._recv_exact(8))[0]
            mask = self._recv_exact(4) if b2 & 0x80 else None
            data = self._recv_exact(n)
            if mask:
                data = bytes(b ^ mask[i % 4] for i, b in enumerate(data))
            if opcode == 0x8:
                raise SystemExit("Home Assistant closed the connection")
            if opcode == 0x9:  # ping -> pong
                self.sock.sendall(bytes([0x8A, 0x80 | len(data)]) + b"\0\0\0\0" + data)
                continue
            payload += data
            if b1 & 0x80:
                return json.loads(payload)

    def close(self):
        try:
            self.sock.sendall(bytes([0x88, 0x80]) + os.urandom(4))
        finally:
            self.sock.close()

    def call(self, msg):
        msg = dict(msg, id=self.next_id)
        self.next_id += 1
        self.send(msg)
        while True:
            r = self.recv()
            if r.get("id") == msg["id"] and r.get("type") == "result":
                return r


def main():
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    mapping = json.load(open(sys.argv[1]))
    apply = "--apply" in sys.argv
    token = os.environ.get("SUPERVISOR_TOKEN")
    if not token:
        raise SystemExit("SUPERVISOR_TOKEN not set: run this from the HA terminal add-on")

    ws = WS()
    if ws.recv().get("type") != "auth_required":
        raise SystemExit("Unexpected greeting from Home Assistant")
    ws.send({"type": "auth", "access_token": token})
    auth = ws.recv()
    if auth.get("type") != "auth_ok":
        raise SystemExit(f"Authentication failed: {auth}")

    entries = ws.call({"type": "config/entity_registry/list"})["result"]
    existing = {e["entity_id"] for e in entries}

    todo, problems = [], 0
    for old, new in mapping.items():
        if old not in existing and new in existing:
            print(f"  done     {old} -> {new}")
        elif old not in existing:
            print(f"  MISSING  {old} (not in registry)")
            problems += 1
        elif new in existing:
            print(f"  CONFLICT {new} already exists")
            problems += 1
        else:
            print(f"  rename   {old} -> {new}")
            todo.append((old, new))

    # Energy dashboard preferences
    prefs = ws.call({"type": "energy/get_prefs"})
    prefs_json = json.dumps(prefs.get("result") or {})
    energy_hits = [old for old in mapping if f'"{old}"' in prefs_json]
    print(f"\nEnergy dashboard references to old IDs: {energy_hits or 'none'}")

    # Storage-mode dashboards (UI-edited) are only reported, not changed
    for path in sorted(glob.glob("/config/.storage/lovelace*")):
        text = open(path).read()
        hits = [old for old in mapping if old in text]
        if hits:
            print(f"UI dashboard {os.path.basename(path)} still uses: {', '.join(hits)}")

    if problems:
        print(f"\n{problems} problem(s) above: nothing was changed.")
        ws.close()
        return 1
    if not apply:
        print(f"\nDry run: {len(todo)} entity rename(s) pending. Re-run with --apply.")
        ws.close()
        return 0

    for old, new in todo:
        r = ws.call({"type": "config/entity_registry/update", "entity_id": old, "new_entity_id": new})
        print(("  ok    " if r.get("success") else "  FAIL  ") + f"{old} -> {new}"
              + ("" if r.get("success") else f"  {r.get('error')}"))

    if energy_hits:
        for old in energy_hits:
            prefs_json = prefs_json.replace(f'"{old}"', f'"{mapping[old]}"')
        new_prefs = json.loads(prefs_json)
        r = ws.call(dict({"type": "energy/save_prefs"}, **new_prefs))
        print("Energy dashboard updated" if r.get("success") else f"Energy dashboard update FAILED: {r.get('error')}")
    ws.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
