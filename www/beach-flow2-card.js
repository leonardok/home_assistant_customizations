// beach-flow2-card: real-time power flow for the off-grid beach house (Phase 1 of design.md v4).
// A NEW card next to beach-flow-card.js (which stays unchanged).
//
//   Top row: Solar | Battery | Home      Bottom: Gen (centred)      No grid node (off-grid house).
//
//   type: custom:beach-flow2-card
//   solar: sensor.solar_power                    # W
//   battery: sensor.battery_power                # W, positive = charging (invert_battery: true if opposite)
//   battery_soc: sensor.battery_state_of_charge  # %
//   home: sensor.home_power                      # W
//   gen_running: binary_sensor.generator_running # optional
//   gen_voltage: sensor.ac_input_voltage         # optional, shown as "ON · 221 V"
//   online: binary_sensor.inverter_communication # optional, off = card dimmed + "Inverter offline"
//   battery_full: binary_sensor.battery_full     # optional, on = "limited" under the solar value
//   soc_cutoff: sensor.battery_cut_off_soc       # optional SOC limits for the ring colour (defaults 5/25/30)
//   soc_gen_start: sensor.back_to_utility_soc
//   soc_gen_stop: sensor.back_to_battery_soc
//   last_soc: sensor.battery_soc_last_known      # optional, its updated_at attribute is the "last data" time
//
// Battery convention (same everywhere in the new views): value without sign + "Charging" (pink) /
// "Discharging" (teal) / "Idle" (grey). On a narrow card the word becomes the battery-arrow icon.

const C = {
  solar: "#FF9800",
  solarLimited: "#FFCC80",
  home: "#42A5F5",
  charge: "#F06292",
  discharge: "#4DB6AC",
  gen: "#9575CD",
  grey: "var(--secondary-text-color, #9e9e9e)",
  ringOff: "#5a5a5a",
  socGood: "#66BB6A",
  socLow: "#FDD835",
  socGen: "#EF5350",
  socCut: "#B71C1C",
};

class BeachFlow2Card extends HTMLElement {
  setConfig(config) {
    for (const k of ["solar", "battery", "home"]) {
      if (!config[k]) throw new Error(`beach-flow2-card: '${k}' is required`);
    }
    this._config = config;
    if (!this.shadowRoot) this.attachShadow({ mode: "open" });
    this._last = undefined;
  }

  set hass(hass) {
    this._hass = hass;
    const c = this._config;
    const ids = [c.solar, c.battery, c.home, c.battery_soc, c.gen_running, c.gen_voltage, c.online,
      c.battery_full, c.soc_cutoff, c.soc_gen_start, c.soc_gen_stop, c.last_soc];
    const key = ids.map((e) => (e && hass.states[e] ? hass.states[e].state : "")).join("|");
    if (key === this._last) return;
    this._last = key;
    this._render();
  }

  connectedCallback() {
    // re-render when the card crosses the 360 px width (word "Discharging" vs arrow icon)
    if (this._ro || typeof ResizeObserver === "undefined") return;
    this._ro = new ResizeObserver(() => {
      if (this._hass && this._config && this._isNarrow() !== this._narrow) this._render();
    });
    this._ro.observe(this);
  }

  disconnectedCallback() {
    if (this._ro) this._ro.disconnect();
    this._ro = undefined;
  }

  getCardSize() { return 5; }
  getGridOptions() { return { columns: 12, rows: 5, min_rows: 4 }; }
  static getStubConfig() {
    return { solar: "sensor.solar_power", battery: "sensor.battery_power", battery_soc: "sensor.battery_state_of_charge", home: "sensor.home_power" };
  }

  _st(id) { return id && this._hass ? this._hass.states[id] : undefined; }

  _num(id, fallback = NaN) {
    const st = this._st(id);
    const v = st ? parseFloat(st.state) : NaN;
    return isNaN(v) ? fallback : v;
  }

  _on(id) { const st = this._st(id); return !!st && st.state === "on"; }

  _isNarrow() { return (this.offsetWidth || 400) < 360; }

  _fmt(w) {
    if (isNaN(w)) return "—";
    const a = Math.abs(w);
    if (a >= 1000) return `${parseFloat((a / 1000).toFixed(2))} kW`;
    return `${Math.round(a)} W`;
  }

  _dur(w) { return Math.max(0.8, 3.5 - (Math.abs(w) / 2500) * 2.7).toFixed(2); }

  _flow(path, w, color, forceOn = false) {
    const on = forceOn || w > 5;
    const dot = on
      ? `<circle r="4.5" fill="${color}"><animateMotion dur="${forceOn && !(w > 5) ? "2.5" : this._dur(w)}s" repeatCount="indefinite" path="${path}"/></circle>`
      : "";
    return `<path d="${path}" fill="none" stroke="${color}" stroke-width="2" opacity="${on ? 1 : 0.18}"/>${dot}`;
  }

  _socColor(soc) {
    const c = this._config;
    const cut = this._num(c.soc_cutoff, 5);
    const stop = this._num(c.soc_gen_stop, 30);
    if (isNaN(soc)) return C.ringOff;
    if (soc <= cut) return C.socCut;
    if (soc < stop) return C.socGen;
    if (soc < 50) return C.socLow;
    return C.socGood;
  }

  _node(x, y, size, ring, inner, label, labelY, { dim = false, entity = "", labelColor = "" } = {}) {
    const op = dim ? "opacity:0.35;" : "";
    const lc = labelColor ? `color:${labelColor};` : "";
    return `
      <div class="ring" style="left:${x}%;top:${y}%;width:${size}%;background:${ring};${op}"></div>
      <div class="node" data-entity="${entity}" style="left:${x}%;top:${y}%;width:calc(${size}% - 6px);${op}">${inner}</div>
      <span class="label" style="left:${x}%;top:${labelY}%;${op}${lc}">${label}</span>`;
  }

  _lastData() {
    const c = this._config;
    const ls = this._st(c.last_soc);
    let t = ls && ls.attributes && ls.attributes.updated_at ? new Date(ls.attributes.updated_at) : null;
    if (!t || isNaN(t)) {
      const on = this._st(c.online);
      t = on ? new Date(on.last_changed) : null;
    }
    if (!t || isNaN(t)) return "";
    return `${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`;
  }

  _render() {
    if (!this._config || !this._hass || !this.shadowRoot) return;
    const c = this._config;
    this._narrow = this._isNarrow();
    const narrow = this._narrow;

    const onlineSt = this._st(c.online);
    const offline = c.online ? !(onlineSt && onlineSt.state === "on") : false;

    const s = Math.max(0, this._num(c.solar, 0));
    let b = this._num(c.battery, 0);
    if (c.invert_battery) b = -b;
    const h = Math.max(0, this._num(c.home, 0));
    const socRaw = c.battery_soc ? this._num(c.battery_soc) : NaN;
    const soc = isNaN(socRaw) ? NaN : Math.round(socRaw);
    const full = this._on(c.battery_full);
    const genOn = this._on(c.gen_running);
    const genV = this._num(c.gen_voltage);

    // who feeds what (generator power is not measured yet: the gen share is the remainder)
    const s2b = Math.min(Math.max(b, 0), s);
    const s2h = Math.max(0, Math.min(s - s2b, h));
    const b2h = Math.max(0, -b);
    const g2b = genOn ? Math.max(0, Math.max(b, 0) - s2b) : 0;
    const g2h = genOn ? Math.max(0, h - s2h - b2h) : 0;

    const batColor = b > 20 ? C.charge : b < -20 ? C.discharge : C.grey;
    const batWord = b > 20 ? "Charging" : b < -20 ? "Discharging" : "Idle";
    const batArrowIcon = b > 20 ? "mdi:battery-arrow-up" : b < -20 ? "mdi:battery-arrow-down" : "mdi:battery";

    // home ring: share of each source feeding the home; grey at 0 W
    let homeRing = C.ringOff;
    const tot = s2h + b2h + g2h;
    if (h > 5 && tot > 0) {
      const p1 = (s2h / tot) * 100, p2 = p1 + (b2h / tot) * 100;
      homeRing = `conic-gradient(${C.solar} 0 ${p1}%, ${C.discharge} ${p1}% ${p2}%, ${C.gen} ${p2}% 100%)`;
    } else if (h > 5) {
      homeRing = C.home;
    }
    const solarRing = s > 5 ? C.solar : C.ringOff;
    const socRing = this._socColor(soc);

    // canvas 400 x 285: Solar (60,115) Battery (200,115) Home (340,115) r=40; Gen (200,229) r=30
    const pSH = "M 88 87 C 140 -15, 260 -15, 312 87";
    const pSB = "M 100 115 L 160 115";
    const pBH = "M 240 115 L 300 115";
    const pGB = "M 200 199 L 200 155";
    const pGH = "M 226 214 C 270 205, 312 180, 328 152";

    const icon = (i, color) => `<ha-icon icon="${i}"${color ? ` style="color:${color}"` : ""}></ha-icon>`;
    const val = (txt, color, cls = "val") => `<span class="${cls}"${color ? ` style="color:${color}"` : ""}>${txt}</span>`;

    // shown values: "—" when the sensor has no number (the flows above use 0 instead)
    const show = (id, v) => (isNaN(this._num(id)) ? "—" : this._fmt(v));
    const solarInner = icon("mdi:solar-power-variant") + val(show(c.solar, s))
      + (full && s > 5 ? val("limited", C.solarLimited, "tag") : "");
    const batIcon = isNaN(soc) ? "mdi:battery-unknown" : soc >= 95 ? "mdi:battery" : `mdi:battery-${Math.max(10, Math.round(soc / 10) * 10)}`;
    const batInner = (isNaN(soc) ? "" : `<span class="soc">${soc} %</span>`) + icon(batIcon)
      + (narrow ? `<span class="val" style="color:${batColor}">${icon(batArrowIcon, batColor)}${show(c.battery, b)}</span>` : val(show(c.battery, b), batColor));
    const homeInner = icon("mdi:home") + val(show(c.home, h));
    // generator power is not measured yet: "ON" inside, input voltage in the label, power "—"
    const genInner = icon("mdi:engine") + (genOn ? val("ON", C.gen, "tag") + val("—", "", "tag") : val("off", "", "tag"));
    const genLabel = genOn && !isNaN(genV) ? `Gen · ${Math.round(genV)} V` : "Gen";
    const word = narrow || offline || isNaN(this._num(c.battery)) ? "" : `<span class="word" style="color:${batColor}">${icon(batArrowIcon, batColor)}${batWord}</span>`;

    const offlineBox = offline
      ? `<div class="offline"><ha-icon icon="mdi:lan-disconnect"></ha-icon><span>Inverter offline${this._lastData() ? ` · last data ${this._lastData()}` : ""}</span></div>`
      : "";

    this.shadowRoot.innerHTML = `
      <style>
        :host { display: block; }
        ha-card { display: block; padding: 8px 12px 10px; position: relative; }
        .wrap { position: relative; width: 100%; aspect-ratio: 400 / 285; }
        .wrap.dim { opacity: 0.35; }
        svg { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
        .node { position: absolute; transform: translate(-50%, -50%); aspect-ratio: 1;
                display: flex; flex-direction: column; align-items: center; justify-content: center;
                border-radius: 50%; box-sizing: border-box; cursor: pointer; text-align: center;
                background: var(--card-background-color, #1c1c1c); line-height: 1.15; }
        .ring { position: absolute; transform: translate(-50%, -50%); aspect-ratio: 1; border-radius: 50%; }
        .label { position: absolute; transform: translate(-50%, -50%); font-size: 13px; color: var(--secondary-text-color); white-space: nowrap; }
        .word { position: absolute; left: 50%; top: 62.5%; transform: translate(-50%, -50%); font-size: 12px; white-space: nowrap;
                display: flex; align-items: center; gap: 2px; --mdc-icon-size: 14px; padding: 0 4px;
                background: var(--card-background-color, #1c1c1c); }
        .word ha-icon { --mdc-icon-size: 14px; }
        .val { font-size: clamp(10px, 3.2vw, 14px); color: var(--primary-text-color); white-space: nowrap; display: flex; align-items: center; }
        .val ha-icon { --mdc-icon-size: 13px; }
        .tag { font-size: clamp(9px, 2.6vw, 11px); color: var(--primary-text-color); white-space: nowrap; }
        .soc { font-size: clamp(10px, 2.8vw, 12px); color: var(--primary-text-color); }
        ha-icon { --mdc-icon-size: clamp(15px, 4.6vw, 22px); color: var(--primary-text-color); }
        .offline { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; gap: 8px;
                   font-size: 14px; color: var(--primary-text-color); text-align: center; padding: 0 16px; }
        .offline ha-icon { color: var(--error-color, #db4437); }
      </style>
      <ha-card>
        <div class="wrap${offline ? " dim" : ""}">
          <svg viewBox="0 0 400 285" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
            ${this._flow(pSH, offline ? 0 : s2h, C.solar)}
            ${this._flow(pSB, offline ? 0 : s2b, C.charge)}
            ${this._flow(pBH, offline ? 0 : b2h, C.discharge)}
            ${this._flow(pGB, offline ? 0 : g2b, C.gen, !offline && genOn && g2b > 0)}
            ${this._flow(pGH, offline ? 0 : g2h, C.gen, !offline && genOn)}
          </svg>
          ${this._node(15, 40.35, 20, solarRing, solarInner, "Solar", 22.5, { entity: c.solar })}
          ${this._node(50, 40.35, 20, socRing, batInner, "Battery", 22.5, { entity: c.battery_soc || c.battery })}
          ${this._node(85, 40.35, 20, homeRing, homeInner, "Home", 22.5, { entity: c.home })}
          ${word}
          ${this._node(50, 80.35, 15, C.gen, genInner, genLabel, 97, { dim: !genOn, entity: c.gen_running || "", labelColor: genOn ? C.gen : "" })}
        </div>
        ${offlineBox}
      </ha-card>`;

    this.shadowRoot.querySelectorAll(".node").forEach((el) => {
      if (!el.dataset.entity) return;
      el.addEventListener("click", () => {
        const ev = new Event("hass-more-info", { bubbles: true, composed: true });
        ev.detail = { entityId: el.dataset.entity };
        this.dispatchEvent(ev);
      });
    });
  }
}

if (!customElements.get("beach-flow2-card")) {
  customElements.define("beach-flow2-card", BeachFlow2Card);
}
window.customCards = window.customCards || [];
window.customCards.push({
  type: "beach-flow2-card",
  name: "Beach flow 2 card",
  description: "Off-grid power flow: Solar / Battery / Home / Generator, battery direction without signs, SOC ring by inverter limits",
});
