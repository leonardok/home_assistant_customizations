#!/usr/bin/env python3
"""One-time setup for packages/solar_panels.yaml. Idempotent.

Makes the Forecast.Solar plane read its tilt and azimuth from sensor.solar_panel_tilt and
sensor.solar_panel_azimuth. The angles stored in the plane are copied to the Settings fields
first, so the forecast doesn't change. Peak power is kept.

Restart Home Assistant with the package installed, then run from the HA terminal add-on:
  python3 tools/ha_setup_solar_panels.py
"""
import json
import os
import sys
import time
import urllib.error
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ha_rename_entities as ha  # noqa: E402  (stdlib WebSocket client)

FLOW = "config/config_entries/subentries/flow"
# plane field -> (settings field, sensor read by Forecast.Solar)
ANGLES = {
    "declination": ("input_number.solar_panel_tilt", "sensor.solar_panel_tilt"),
    "azimuth": ("input_number.solar_panel_azimuth", "sensor.solar_panel_azimuth"),
}


def api(method, path, body=None):
    url = f"http://{ha.HOST}:{ha.PORT}{ha.PATH.rsplit('/', 1)[0]}/api/{path}"
    req = urllib.request.Request(
        url, method=method, data=None if body is None else json.dumps(body).encode(),
        headers={"Authorization": f"Bearer {os.environ['SUPERVISOR_TOKEN']}",
                 "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        raise SystemExit(f"FAILED {method} {path}: {e.code} {e.read().decode(errors='replace')}")


def find_plane():
    """Return (entry_id, subentry_id) of the only Forecast.Solar plane."""
    ws = ha.WS()
    ws.recv()
    ws.send({"type": "auth", "access_token": os.environ["SUPERVISOR_TOKEN"]})
    if ws.recv().get("type") != "auth_ok":
        raise SystemExit("Authentication failed")
    entries = ws.call({"type": "config_entries/get", "domain": "forecast_solar"}).get("result") or []
    planes = [(e["entry_id"], s["subentry_id"]) for e in entries
              for s in ws.call({"type": "config_entries/subentries/list",
                                "entry_id": e["entry_id"]}).get("result") or []
              if s["subentry_type"] == "plane"]
    ws.close()
    if len(planes) != 1:
        raise SystemExit(f"Expected one Forecast.Solar plane, found {len(planes)}: nothing changed")
    return planes[0]


def suggested(form):
    return {f["name"]: (f.get("description") or {}).get("suggested_value") for f in form["data_schema"]}


def open_plane_form(plane, source):
    """Start a reconfigure flow. Return (current angle sources, form with the plane values)."""
    first = api("POST", FLOW, {"handler": [plane[0], "plane"], "subentry_id": plane[1]})
    form = api("POST", f"{FLOW}/{first['flow_id']}",
               {"declination_source": source, "azimuth_source": source})
    return suggested(first), form


def is_number(state):
    try:
        float(state)
        return True
    except ValueError:
        return False


def main():
    if not os.environ.get("SUPERVISOR_TOKEN"):
        raise SystemExit("SUPERVISOR_TOKEN not set: run this from the HA terminal add-on")
    states = {s["entity_id"]: s["state"] for s in api("GET", "states")}
    missing = [e for pair in ANGLES.values() for e in pair if e not in states]
    if missing:
        raise SystemExit(f"Not found: {', '.join(missing)}. Restart Home Assistant first")

    plane = find_plane()
    sources, form = open_plane_form(plane, "fixed")
    api("DELETE", f"{FLOW}/{form['flow_id']}")  # only opened to read the current values
    if set(sources.values()) == {"sensor"}:
        print("forecast: already reads the Settings fields")
        return
    if set(sources.values()) != {"fixed"}:
        raise SystemExit(f"Unexpected plane setup {sources}: nothing changed")

    current = suggested(form)
    for key, (field, _) in ANGLES.items():
        value = int(current[key]) % 360  # the plane accepts 360, the field stops at 359
        api("POST", "services/input_number/set_value", {"entity_id": field, "value": value})
        print(f"{field}: {value}")
    for _ in range(20):
        values = [api("GET", f"states/{sensor}")["state"] for _, sensor in ANGLES.values()]
        if all(map(is_number, values)):
            break
        time.sleep(0.5)
    else:
        raise SystemExit(f"The sensors have no value ({values}): forecast not linked")

    _, form = open_plane_form(plane, "sensor")
    result = api("POST", f"{FLOW}/{form['flow_id']}",
                 {"declination_sensor": ANGLES["declination"][1],
                  "azimuth_sensor": ANGLES["azimuth"][1],
                  "modules_power": current["modules_power"]})
    if result.get("reason") != "reconfigure_successful":
        raise SystemExit(f"forecast: FAILED {result}")
    print("forecast: now reads the Settings fields")


if __name__ == "__main__":
    main()
