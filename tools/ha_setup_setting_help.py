#!/usr/bin/env python3
"""Registers /local/setting-help.js (explanations in the setting dialogs) as a Lovelace module
resource, or moves an existing registration to the current ?v= version. Idempotent, no restart.

Run from the HA terminal add-on:  python3 tools/ha_setup_setting_help.py
Then reload the page, or close and reopen the app.
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ha_rename_entities import WS  # noqa: E402  (stdlib WebSocket client)

RESOURCE_URL = "/local/setting-help.js?v=1"  # bump ?v= on every change so browsers reload it


def main():
    token = os.environ.get("SUPERVISOR_TOKEN")
    if not token:
        raise SystemExit("SUPERVISOR_TOKEN not set: run this from the HA terminal add-on")
    ws = WS()
    ws.recv()
    ws.send({"type": "auth", "access_token": token})
    if ws.recv().get("type") != "auth_ok":
        raise SystemExit("Authentication failed")

    listed = ws.call({"type": "lovelace/resources"})
    if not listed.get("success"):
        raise SystemExit(f"FAILED to list the resources: {listed.get('error')}")
    current = next((r for r in listed["result"]
                    if r["url"].split("?")[0] == RESOURCE_URL.split("?")[0]), None)
    if current and current["url"] == RESOURCE_URL:
        print(f"already registered ({RESOURCE_URL})")
    else:
        msg = {"res_type": "module", "url": RESOURCE_URL}
        if current:
            msg |= {"type": "lovelace/resources/update", "resource_id": current["id"]}
        else:
            msg |= {"type": "lovelace/resources/create"}
        r = ws.call(msg)
        if not r.get("success"):
            raise SystemExit(f"FAILED: {r.get('error')}")
        print(f"registered {RESOURCE_URL}")
    ws.close()


if __name__ == "__main__":
    main()
