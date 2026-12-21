#!/usr/bin/env python3
"""One-time setup for the Now/Trends views (stage 5). Idempotent.

- Registers /local/beach-flow2-card.js as a Lovelace module resource, or moves an existing
  registration to the current ?v= version (lovelace/resources/update) so browsers reload the card.
- Adds the Forecast.Solar config entry as the solar forecast of the Energy
  dashboard's solar source (needed for the future part of "Expected solar").

Run from the HA terminal add-on:  python3 tools/ha_setup_stage5.py
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ha_rename_entities import WS  # noqa: E402  (stdlib WebSocket client)

RESOURCE_URL = "/local/beach-flow2-card.js?v=5"
ONE_DECIMAL = [
    "sensor.solar_energy_today", "sensor.home_energy_today", "sensor.battery_charged_today",
    "sensor.battery_discharged_today", "sensor.solar_unused_today", "sensor.solar_forecast_remaining_today",
]  # bump ?v= on every card change so browsers reload it


def main():
    token = os.environ.get("SUPERVISOR_TOKEN")
    if not token:
        raise SystemExit("SUPERVISOR_TOKEN not set: run this from the HA terminal add-on")
    ws = WS()
    ws.recv()
    ws.send({"type": "auth", "access_token": token})
    if ws.recv().get("type") != "auth_ok":
        raise SystemExit("Authentication failed")

    # 1. Lovelace resource
    resources = ws.call({"type": "lovelace/resources"}).get("result") or []
    existing = [r for r in resources if r["url"].split("?")[0] == RESOURCE_URL.split("?")[0]]
    if not existing:
        r = ws.call({"type": "lovelace/resources/create", "res_type": "module", "url": RESOURCE_URL})
        print("resource: registered" if r.get("success") else f"resource: FAILED {r.get('error')}")
    else:
        for res in existing:
            if res["url"] == RESOURCE_URL and res.get("type") == "module":
                print(f"resource: already registered ({RESOURCE_URL})")
                continue
            # new version of the card: change the URL so every browser / the iPhone app reloads the file
            r = ws.call({"type": "lovelace/resources/update", "resource_id": res["id"],
                         "res_type": "module", "url": RESOURCE_URL})
            print(f"resource: updated {res['url']} -> {RESOURCE_URL}" if r.get("success")
                  else f"resource: FAILED {r.get('error')}")

    # 2. Forecast.Solar in the Energy dashboard
    entries = ws.call({"type": "config_entries/get", "domain": "forecast_solar"}).get("result") or []
    if not entries:
        print("energy forecast: Forecast.Solar is not set up, skipped")
    else:
        entry_ids = [e["entry_id"] for e in entries]
        prefs = ws.call({"type": "energy/get_prefs"}).get("result") or {}
        sources = prefs.get("energy_sources", [])
        solar = [s for s in sources if s.get("type") == "solar"]
        if not solar:
            print("energy forecast: no solar source in the Energy dashboard, skipped")
        else:
            changed = False
            for s in solar:
                current = s.get("config_entry_solar_forecast") or []
                if not set(entry_ids) <= set(current):
                    s["config_entry_solar_forecast"] = sorted(set(current) | set(entry_ids))
                    changed = True
            if not changed:
                print("energy forecast: already linked")
            else:
                r = ws.call({"type": "energy/save_prefs", "energy_sources": sources})
                print("energy forecast: linked" if r.get("success") else f"energy forecast: FAILED {r.get('error')}")
    # 3. One decimal for the compact "Today" tiles
    entries = {e["entity_id"]: e for e in (ws.call({"type": "config/entity_registry/list"}).get("result") or [])}
    for eid in ONE_DECIMAL:
        e = entries.get(eid)
        if not e:
            print(f"precision: {eid} not found yet (restart Home Assistant first)")
            continue
        r = ws.call({"type": "config/entity_registry/update", "entity_id": eid,
                     "options_domain": "sensor", "options": {"display_precision": 1}})
        print(f"precision: {eid} -> 1 decimal" if r.get("success") else f"precision: {eid} FAILED {r.get('error')}")
    ws.close()


if __name__ == "__main__":
    main()
