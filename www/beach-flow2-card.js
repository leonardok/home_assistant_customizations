// beach-flow2-card v7: "Live health hub" for the off-grid beach house (design.md §12).
// A NEW card next to beach-flow-card.js (which stays unchanged). Plain JS, no HACS.
//
// The card is the first card of the Now view and answers "is the system healthy?" on its own:
//   HEADER  most important message (problem, or "All systems normal") + tonight's verdict chip;
//           second line: second problem. Info such as "battery full, solar unused" sits below the flow.
//   FLOW    Solar | Battery | Home on top, Gen centred below (no grid node: off-grid house).
//   VITALS  chips under the flow on a phone; a "System health" panel beside the flow when the
//           card is at least `wide_breakpoint` px wide.
// Quiet when everything is fine: strong colour only for what needs attention.
//
//   type: custom:beach-flow2-card
//   solar: sensor.solar_power                    # W
//   battery: sensor.battery_power                # W, positive = charging (invert_battery: true if opposite)
//   battery_soc: sensor.battery_state_of_charge  # %
//   home: sensor.home_power                      # W
//   # all keys below are optional: without one, its signal is not shown
//   gen_running: binary_sensor.generator_running
//   gen_voltage: sensor.generator_voltage
//   gen_power: sensor.generator_port_power       # W delivered by the generator (GEN port)
//   gen_runtime: sensor.generator_runtime_today  # h
//   online: binary_sensor.inverter_communication
//   last_soc: sensor.battery_soc_last_known      # attribute updated_at = time of the last inverter data
//   battery_full: binary_sensor.battery_full
//   full_since: sensor.battery_full_since
//   spare_power: sensor.solar_spare_power        # W of solar left unused (Forecast.Solar)
//   soc_cutoff / soc_gen_start / soc_gen_stop: inverter SOC limits (defaults 5 / 25 / 30)
//   fault / fault_text: binary_sensor.inverter_fault / sensor.inverter_fault_description
//   bms_link / bms_charge_stopped / bms_discharge_stopped / bms_soc / soh
//   load_pct: sensor.inverter_load_percentage
//   mode: sensor.inverter_mode
//   normal_modes: [Battery, Line, Charging, Bypass]
//   projection: sensor.battery_soc_projected_sunrise   # night projection / day preview (attributes)
//   last_night_drain: sensor.last_night_drain
//   temps: [{entity, name, warn, crit}, ...]
//   thresholds: {load_warn: 70, load_crit: 90, soh_warn: 90, soh_crit: 80, bms_soc_delta: 5, spare_min: 500, stale_min: 10}
//   wide_breakpoint: 760

const C = {
  solar: "#FF9800",
  expected: "#FFCC80",
  home: "#42A5F5",
  charge: "#F06292",
  discharge: "#4DB6AC",
  gen: "#9575CD",
  grey: "var(--secondary-text-color, #9e9e9e)",
  ringOff: "#5a5a5a",
  ok: "#66BB6A",
  yellow: "#FDD835",
  warn: "#FFA000",
  error: "#EF5350",
  cut: "#B71C1C",
};
const LEVEL_COLOR = { error: C.error, warning: C.warn, success: C.ok, ok: C.ok };
const LEVEL_ICON = { error: "mdi:alert-octagon", warning: "mdi:alert", success: "mdi:white-balance-sunny", ok: "mdi:check-circle" };
const DEFAULT_THRESHOLDS = { load_warn: 70, load_crit: 90, soh_warn: 90, soh_crit: 80, bms_soc_delta: 5, spare_min: 500, stale_min: 10 };
const PROJ_ATTRS = ["mode", "best", "generator_at", "cutoff_at", "takeover", "preview", "preview_generator_at",
  "rate_low_w", "rate_high_w", "preview_from", "acs_in_load"];

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

class BeachFlow2Card extends HTMLElement {
  setConfig(config) {
    for (const k of ["solar", "battery", "home"]) {
      if (!config[k]) throw new Error(`beach-flow2-card: '${k}' is required`);
    }
    this._config = { normal_modes: ["Battery", "Line", "Charging", "Bypass"], wide_breakpoint: 760, ...config };
    this._th = { ...DEFAULT_THRESHOLDS, ...(config.thresholds || {}) };
    if (!this.shadowRoot) this.attachShadow({ mode: "open" });
    this._last = undefined;
  }

  _entityIds() {
    const c = this._config;
    const ids = [c.solar, c.battery, c.home, c.battery_soc, c.gen_running, c.gen_voltage, c.gen_power, c.gen_runtime, c.online,
      c.last_soc, c.battery_full, c.full_since, c.spare_power, c.soc_cutoff, c.soc_gen_start, c.soc_gen_stop,
      c.fault, c.fault_text, c.bms_link, c.bms_charge_stopped, c.bms_discharge_stopped, c.bms_soc, c.soh,
      c.load_pct, c.mode, c.projection, c.last_night_drain];
    for (const t of c.temps || []) ids.push(t.entity);
    return ids.filter(Boolean);
  }

  set hass(hass) {
    this._hass = hass;
    const parts = this._entityIds().map((e) => (hass.states[e] ? hass.states[e].state : ""));
    const p = this._config.projection && hass.states[this._config.projection];
    if (p) parts.push(...PROJ_ATTRS.map((a) => String(p.attributes[a])));
    const ls = this._config.last_soc && hass.states[this._config.last_soc];
    if (ls) parts.push(String(ls.attributes.updated_at));
    const key = parts.join("|");
    if (key === this._last) return;
    this._last = key;
    this._render();
  }

  connectedCallback() {
    if (!this._ro && typeof ResizeObserver !== "undefined") {
      this._ro = new ResizeObserver(() => {
        if (!this._hass || !this._config) return;
        if (this._isNarrow() !== this._narrow || this._isWide() !== this._wide) this._render();
      });
      this._ro.observe(this);
    }
    // relative times ("(14 min)") and the stale-data test move on even without new states
    if (!this._timer) this._timer = setInterval(() => this._hass && this._render(), 60000);
  }

  disconnectedCallback() {
    if (this._ro) this._ro.disconnect();
    this._ro = undefined;
    if (this._timer) clearInterval(this._timer);
    this._timer = undefined;
  }

  getCardSize() { return 7; }
  getGridOptions() { return { columns: "full", rows: "auto" }; }
  static getStubConfig() {
    return { solar: "sensor.solar_power", battery: "sensor.battery_power", battery_soc: "sensor.battery_state_of_charge", home: "sensor.home_power" };
  }

  // ------------------------------------------------------------------ helpers
  _st(id) { return id && this._hass ? this._hass.states[id] : undefined; }
  _num(id, fallback = NaN) {
    const st = this._st(id);
    const v = st ? parseFloat(st.state) : NaN;
    return isNaN(v) ? fallback : v;
  }
  _on(id) { const st = this._st(id); return !!st && st.state === "on"; }
  _off(id) { const st = this._st(id); return !!st && st.state === "off"; }
  _width() { return this.offsetWidth || (this.parentElement && this.parentElement.offsetWidth) || 400; }
  _isNarrow() { return this._width() < 360; }
  _isWide() { return this._width() >= (this._config.wide_breakpoint || 760); }

  _fmt(w) {
    if (isNaN(w)) return "—";
    const a = Math.abs(w);
    if (a >= 1000) return `${parseFloat((a / 1000).toFixed(2))} kW`;
    return `${Math.round(a)} W`;
  }
  _kw1(w) { return `${(Math.abs(w) / 1000).toFixed(1)} kW`; }
  _hm(d) {
    const t = d instanceof Date ? d : new Date(d);
    if (!d || isNaN(t)) return "—";
    return `${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`;
  }
  _mins(d) { return Math.max(0, Math.round((Date.now() - new Date(d).getTime()) / 60000)); }
  _dur(w) { return Math.max(0.8, 3.5 - (Math.abs(w) / 2500) * 2.7).toFixed(2); }
  _icon(i, color, size) {
    const st = [color ? `color:${color}` : "", size ? `--mdc-icon-size:${size}px` : ""].filter(Boolean).join(";");
    return `<ha-icon icon="${i}"${st ? ` style="${st}"` : ""}></ha-icon>`;
  }

  _flow(path, w, color, forceOn = false) {
    const on = forceOn || w > 5;
    const dot = on
      ? `<circle r="4.5" fill="${color}"><animateMotion dur="${forceOn && !(w > 5) ? "2.5" : this._dur(w)}s" repeatCount="indefinite" path="${path}"/></circle>`
      : "";
    return `<path d="${path}" fill="none" stroke="${color}" stroke-width="2" opacity="${on ? 1 : 0.18}"/>${dot}`;
  }

  _socColor(soc) {
    const c = this._config;
    if (isNaN(soc)) return C.ringOff;
    if (soc <= this._num(c.soc_cutoff, 5)) return C.cut;
    if (soc < this._num(c.soc_gen_stop, 30)) return C.error;
    if (soc < 50) return C.yellow;
    return C.ok;
  }

  _node(x, y, size, ring, inner, label, labelY, { dim = false, entity = "", labelColor = "" } = {}) {
    const op = dim ? "opacity:0.35;" : "";
    const lc = labelColor ? `color:${labelColor};` : "";
    return `
      <div class="ring" style="left:${x}%;top:${y}%;width:${size}%;background:${ring};${op}"></div>
      <div class="node" data-entity="${entity}" style="left:${x}%;top:${y}%;width:calc(${size}% - 6px);${op}">${inner}</div>
      <span class="label" style="left:${x}%;top:${labelY}%;${op}${lc}">${label}</span>`;
  }

  _lastDataTime() {
    // Newest update among the fast-polled power sensors (they change every few seconds while
    // the inverter answers). SOC alone can sit at the same value for hours, so it is only a fallback.
    const c = this._config;
    const times = [];
    for (const e of [c.solar, c.battery, c.home]) {
      const st = this._st(e);
      if (st && st.last_updated && !["unavailable", "unknown"].includes(st.state)) times.push(new Date(st.last_updated));
    }
    const ls = this._st(c.last_soc);
    if (ls && ls.attributes && ls.attributes.updated_at) times.push(new Date(ls.attributes.updated_at));
    const valid = times.filter((t) => !isNaN(t));
    return valid.length ? new Date(Math.max(...valid)) : null;
  }

  // ------------------------------------------------------------------ health model
  _model() {
    const c = this._config;
    const m = {};
    const onlineSt = this._st(c.online);
    m.offline = c.online ? !(onlineSt && onlineSt.state === "on") : false;
    m.offlineSince = onlineSt ? onlineSt.last_changed : null;
    m.lastData = this._lastDataTime();
    m.stale = !m.offline && !!m.lastData && this._mins(m.lastData) > this._th.stale_min;
    m.soc = this._num(c.battery_soc);
    m.lastSoc = this._num(c.last_soc);
    m.genStart = this._num(c.soc_gen_start, 25);
    // gen_running has a 30 s start delay: measured power shows the generator at once
    m.genW = Math.abs(this._num(c.gen_power));
    m.genOn = this._on(c.gen_running) || m.genW > 20;
    m.genV = this._num(c.gen_voltage);
    m.genMin = Math.round(this._num(c.gen_runtime, 0) * 60);
    m.full = this._on(c.battery_full);
    const fs = this._st(c.full_since);
    const fsd = fs ? new Date(fs.state) : null;
    m.fullSince = fsd && !isNaN(fsd) ? fsd : null;
    m.spare = this._num(c.spare_power);
    m.fault = this._on(c.fault);
    m.faultText = this._st(c.fault_text) ? this._st(c.fault_text).state : "";
    m.bmsOff = this._off(c.bms_link);
    m.bmsSince = this._st(c.bms_link) ? this._st(c.bms_link).last_changed : null;
    // A full LiFePO4 bank is expected to have charging blocked by the BMS: only flag it below 98 %.
    m.chgStop = this._on(c.bms_charge_stopped) && !(m.soc !== null && m.soc !== undefined && !isNaN(m.soc) && m.soc >= 98);
    m.disStop = this._on(c.bms_discharge_stopped);
    m.bmsSoc = this._num(c.bms_soc);
    m.soh = this._num(c.soh);
    m.load = this._num(c.load_pct);
    const modeSt = this._st(c.mode);
    m.mode = modeSt && !["unknown", "unavailable"].includes(modeSt.state) ? modeSt.state : null;
    m.modeAbnormal = !!m.mode && !(c.normal_modes || []).includes(m.mode);
    m.temps = (c.temps || []).map((t) => {
      const v = this._num(t.entity);
      const sev = isNaN(v) ? 0 : v >= t.crit ? 2 : v >= t.warn ? 1 : 0;
      return { ...t, v, sev };
    });
    const valid = m.temps.filter((t) => !isNaN(t.v));
    m.worstTemp = valid.length ? valid.slice().sort((a, b) => b.sev - a.sev || b.v - a.v)[0] : null;
    const p = this._st(c.projection);
    m.proj = p && p.state !== "unavailable" ? { state: parseFloat(p.state), a: p.attributes || {} } : null;
    m.lnd = this._num(c.last_night_drain);
    return m;
  }

  _problems(m) {
    const c = this._config, th = this._th, out = [];
    const add = (level, text, entity) => out.push({ level, text, entity });
    if (m.offline) {
      const since = m.offlineSince ? ` since ${this._hm(m.offlineSince)} (${this._mins(m.offlineSince)} min)` : "";
      const last = !isNaN(m.lastSoc) && m.lastData ? ` · last SOC ${Math.round(m.lastSoc)} % at ${this._hm(m.lastData)}` : "";
      add("error", `Inverter offline${since}${last}`, c.online);
      return out; // everything else is unavailable as a consequence
    }
    if (m.stale) {
      add("warning", `No new data since ${this._hm(m.lastData)} (${this._mins(m.lastData)} min)`, c.last_soc);
      return out;
    }
    if (m.fault) add("error", `Inverter fault: ${m.faultText || "see inverter"}`, c.fault);
    const a = m.proj ? m.proj.a : {};
    if (m.proj && a.mode === "night" && a.cutoff_at && !m.genOn &&
        (!a.takeover || new Date(a.cutoff_at) < new Date(a.takeover))) {
      add("error", `Power off ≈ ${this._hm(a.cutoff_at)} if no generator`, c.projection);
    }
    if (!isNaN(m.soc) && m.soc <= m.genStart && !m.genOn) {
      add("warning", `Battery in generator zone (${Math.round(m.soc)} %) · start the generator`, c.battery_soc);
    }
    if (m.bmsOff) {
      add("warning", `Battery BMS not communicating${m.bmsSince ? ` since ${this._hm(m.bmsSince)}` : ""}`, c.bms_link);
    } else {
      if (m.chgStop) add("warning", "BMS stopped charging", c.bms_charge_stopped);
      if (m.disStop) add("warning", "BMS stopped discharging", c.bms_discharge_stopped);
    }
    for (const sev of [2, 1]) {
      for (const t of m.temps.filter((x) => x.sev === sev).sort((x, y) => y.v - x.v)) {
        add(sev === 2 ? "error" : "warning", `${t.name} hot: ${Math.round(t.v)} °C`, t.entity);
      }
    }
    if (!isNaN(m.load) && m.load >= th.load_crit) add("error", `Inverter load ${Math.round(m.load)} %`, c.load_pct);
    else if (!isNaN(m.load) && m.load >= th.load_warn) add("warning", `Inverter load ${Math.round(m.load)} %`, c.load_pct);
    if (!m.bmsOff && !isNaN(m.soh)) {
      if (m.soh < th.soh_crit) add("error", `Battery health ${Math.round(m.soh)} %`, c.soh);
      else if (m.soh < th.soh_warn) add("warning", `Battery health ${Math.round(m.soh)} %`, c.soh);
    }
    if (m.modeAbnormal) add("warning", `Inverter mode: ${m.mode}`, c.mode);
    return out;
  }

  _opportunity(m) {
    if (m.offline || m.stale || !m.full) return null;
    const since = m.fullSince ? ` since ${this._hm(m.fullSince)}` : "";
    if (!isNaN(m.spare) && m.spare >= this._th.spare_min) {
      return { level: "success", text: `Battery full${since} · ≈ ${this._kw1(m.spare)} unused — good time for AC or pool pump`, entity: this._config.spare_power };
    }
    return { level: "success", text: `Battery full${since} · solar is being limited — good time for heavy loads`, entity: this._config.battery_full };
  }

  _verdict(m) {
    const genSoc = m.genStart;
    const grade = (v) => (v >= genSoc + 15 ? ["OK", "ok"] : ["Tight", "tight"]);
    if (m.offline || !m.proj) return { text: "Tonight —", cls: "grey" };
    const a = m.proj.a;
    if (a.mode === "night") {
      if (a.generator_at) return { text: `Generator ≈ ${this._hm(a.generator_at)}`, cls: "error" };
      if (isNaN(m.proj.state)) return { text: "Tonight —", cls: "grey" };
      const [w, cls] = grade(m.proj.state);
      return { text: `≈ ${m.proj.state} % at sunrise · ${w}`, cls };
    }
    if (a.preview_generator_at) return { text: `Tonight: generator ≈ ${this._hm(a.preview_generator_at)}`, cls: "error" };
    if (a.preview === null || a.preview === undefined || a.preview === "") return { text: "Tonight —", cls: "grey" };
    const [w, cls] = grade(Number(a.preview));
    return { text: `Tonight ≈ ${a.preview} % · ${w}`, cls };
  }

  _tonightPanel(m) {
    if (m.offline || !m.proj) return "—";
    const a = m.proj.a;
    if (a.mode === "night") {
      if (a.generator_at) {
        return `Generator ≈ ${this._hm(a.generator_at)}${a.cutoff_at ? ` · power off ≈ ${this._hm(a.cutoff_at)} if no generator` : ""}`;
      }
      const best = Number(a.best);
      const range = !isNaN(best) && best !== m.proj.state ? ` · range ${m.proj.state}–${best} %` : "";
      return `≈ ${m.proj.state} % at sunrise (${this._hm(a.takeover)})${range}`;
    }
    if (a.preview_generator_at) return `Generator needed ≈ ${this._hm(a.preview_generator_at)} if like last night`;
    if (a.preview === null || a.preview === undefined || a.preview === "") return "Preview after the first night";
    return `Preview ≈ ${a.preview} % at sunrise${isNaN(m.lnd) ? "" : ` · if like last night (${Math.round(m.lnd)} W)`}`;
  }

  // ------------------------------------------------------------------ render
  _render() {
    if (!this._config || !this._hass || !this.shadowRoot) return;
    const c = this._config, th = this._th;
    this._narrow = this._isNarrow();
    this._wide = this._isWide();
    const narrow = this._narrow, wide = this._wide;
    const m = this._model();
    const offline = m.offline;

    // ---------- header
    const probs = this._problems(m);
    const opp = probs.length < 2 ? this._opportunity(m) : null;
    const first = probs[0] || { level: "ok", text: "All systems normal", entity: "" };
    const second = probs[1];
    const more = probs.length > 2 ? probs.length - 2 : 0;
    const verdict = this._verdict(m);
    const line = (p, extra = "") => {
      const col = LEVEL_COLOR[p.level];
      const cls = p.level === "ok" ? "msg ok" : "msg lvl";
      const bg = p.level === "ok" ? "" : ` style="--lvl:${col}"`;
      return `<div class="${cls}"${bg} data-entity="${p.entity || ""}">${this._icon(LEVEL_ICON[p.level], col, 18)}<span>${esc(p.text)}${extra}</span></div>`;
    };
    const header = `
      <div class="header">
        <div class="hrow">${line(first)}<span class="verdict ${verdict.cls}" data-entity="${c.projection || ""}">${esc(verdict.text)}</span></div>
        ${second ? `<div class="hrow">${line(second, more ? ` <span class="more">+${more} more</span>` : "")}</div>` : ""}
      </div>`;
    // Informational messages (e.g. "battery full, solar unused") go below the flow, never above it.
    const below = opp ? `<div class="below">${line(opp)}</div>` : "";

    // ---------- flow
    const s = Math.max(0, this._num(c.solar, 0));
    let b = this._num(c.battery, 0);
    if (c.invert_battery) b = -b;
    const h = Math.max(0, this._num(c.home, 0));
    const soc = isNaN(m.soc) ? NaN : Math.round(m.soc);

    const s2b = Math.min(Math.max(b, 0), s);
    const s2h = Math.max(0, Math.min(s - s2b, h));
    const b2h = Math.max(0, -b);
    // Generator: whatever solar (and the battery) do not cover, limited to the measured power.
    // No reading while it runs (e.g. wired to the AC input): show the estimate, marked with ≈.
    const genMeasured = m.genW > 20;
    const genMax = genMeasured ? m.genW : Infinity;
    const g2b = m.genOn ? Math.min(Math.max(0, Math.max(b, 0) - s2b), genMax) : 0;
    const g2h = m.genOn ? Math.min(Math.max(0, h - s2h - b2h), genMax - g2b) : 0;
    const short = (w) => (w >= 1000 ? this._kw1(w) : this._fmt(w));
    const genTxt = genMeasured ? short(m.genW) : g2b + g2h > 20 ? `≈ ${short(g2b + g2h)}` : "ON";

    const batColor = b > 20 ? C.charge : b < -20 ? C.discharge : C.grey;
    const batWord = b > 20 ? "Charging" : b < -20 ? "Discharging" : "Idle";
    const batArrow = b > 20 ? "mdi:battery-arrow-up" : b < -20 ? "mdi:battery-arrow-down" : "mdi:battery";

    let homeRing = C.ringOff;
    const tot = s2h + b2h + g2h;
    if (!offline && h > 5 && tot > 0) {
      const p1 = (s2h / tot) * 100, p2 = p1 + (b2h / tot) * 100;
      homeRing = `conic-gradient(${C.solar} 0 ${p1}%, ${C.discharge} ${p1}% ${p2}%, ${C.gen} ${p2}% 100%)`;
    } else if (!offline && h > 5) homeRing = C.home;
    const solarRing = !offline && s > 5 ? C.solar : C.ringOff;
    const socShown = offline ? (isNaN(m.lastSoc) ? NaN : Math.round(m.lastSoc)) : soc;
    const socRing = offline ? C.ringOff : this._socColor(soc);

    const pSH = "M 88 87 C 140 -15, 260 -15, 312 87";
    const pSB = "M 100 115 L 160 115";
    const pBH = "M 240 115 L 300 115";
    const pGB = "M 200 199 L 200 155";
    const pGH = "M 226 214 C 270 205, 312 180, 328 152";

    const val = (txt, color, cls = "val") => `<span class="${cls}"${color ? ` style="color:${color}"` : ""}>${txt}</span>`;
    const show = (id, v) => (offline || isNaN(this._num(id)) ? "—" : this._fmt(v));

    const solarInner = this._icon("mdi:solar-power-variant") + val(show(c.solar, s));
    const batIcon = isNaN(socShown) ? "mdi:battery-unknown" : socShown >= 95 ? "mdi:battery" : `mdi:battery-${Math.max(10, Math.round(socShown / 10) * 10)}`;
    const batInner = (isNaN(socShown) ? "" : `<span class="soc">${socShown} %</span>`) + this._icon(batIcon)
      + (offline ? val("last", "", "tag")
        : narrow ? `<span class="val" style="color:${batColor}">${this._icon(batArrow, batColor, 13)}${show(c.battery, b)}</span>`
          : val(show(c.battery, b), batColor));
    const homeInner = this._icon("mdi:home") + val(show(c.home, h));
    const genInner = this._icon("mdi:engine") + (offline ? val("—", "", "tag")
      : m.genOn ? val(genTxt, C.gen, "tag") : val("off", "", "tag"));
    const genLabel = m.genOn && !offline
      ? `Gen${isNaN(m.genV) ? "" : ` · ${Math.round(m.genV)} V`}${c.gen_runtime ? ` · ${m.genMin} min` : ""}` : "Gen";

    // one-line sub-texts under the top nodes (between the nodes and Gen)
    const subs = [];
    if (!offline && m.full && s > 5) {
      const t = !isNaN(m.spare) && m.spare >= th.spare_min ? `≈ ${this._kw1(m.spare)} unused` : "limited";
      subs.push(`<span class="sub" style="left:15%;color:${C.expected}">${t}</span>`);
    }
    if (!offline && !isNaN(this._num(c.battery))) {
      const extra = [];
      if (!m.bmsOff && m.chgStop) extra.push(`<span style="color:${C.warn}">Charge stopped</span>`);
      if (!m.bmsOff && m.disStop) extra.push(`<span style="color:${C.warn}">Discharge stopped</span>`);
      if (!m.bmsOff && !isNaN(m.bmsSoc) && !isNaN(soc) && Math.abs(m.bmsSoc - soc) > th.bms_soc_delta) {
        extra.push(`<span style="color:${C.warn}">BMS ${Math.round(m.bmsSoc)} %</span>`);
      }
      const word = narrow ? "" : `${this._icon(batArrow, batColor, 14)}<span style="color:${batColor}">${batWord}</span>`;
      const parts = [word, ...extra].filter(Boolean);
      if (parts.length) subs.push(`<span class="sub" style="left:50%">${parts.join('<span class="dot">·</span>')}</span>`);
    }
    if (!offline && !isNaN(m.load) && m.load >= th.load_warn) {
      subs.push(`<span class="sub" style="left:85%;color:${m.load >= th.load_crit ? C.error : C.warn}">Load ${Math.round(m.load)} %</span>`);
    }
    const batLabel = !offline && m.full && m.fullSince ? `Battery · full since ${this._hm(m.fullSince)}` : "Battery";

    const flow = `
      <div class="wrap${offline ? " dim" : ""}">
        <svg viewBox="0 0 400 285" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
          ${this._flow(pSH, offline ? 0 : s2h, C.solar)}
          ${this._flow(pSB, offline ? 0 : s2b, C.charge)}
          ${this._flow(pBH, offline ? 0 : b2h, C.discharge)}
          ${this._flow(pGB, offline ? 0 : g2b, C.gen, !offline && m.genOn && g2b > 0)}
          ${this._flow(pGH, offline ? 0 : g2h, C.gen, !offline && m.genOn && g2b + g2h <= 5)}
        </svg>
        ${this._node(15, 40.35, 20, solarRing, solarInner, "Solar", 22.5, { entity: c.solar })}
        ${this._node(50, 40.35, 20, socRing, batInner, batLabel, 22.5, { entity: c.battery_soc || c.battery })}
        ${this._node(85, 40.35, 20, homeRing, homeInner, "Home", 22.5, { entity: c.home })}
        ${subs.join("")}
        ${this._node(50, 80.35, 18, C.gen, genInner, genLabel, 97, { dim: !m.genOn || offline, entity: c.gen_power || c.gen_running || "", labelColor: m.genOn && !offline ? C.gen : "" })}
      </div>
      ${offline ? `<div class="offline">${this._icon("mdi:lan-disconnect", C.error)}<span>Inverter offline${m.lastData ? ` · last data ${this._hm(m.lastData)}` : ""}</span></div>` : ""}`;

    // ---------- vitals: chips (phone) or panel (wide)
    const dash = "—";
    const sevColor = (sev) => (sev === 2 ? C.error : sev === 1 ? C.warn : "");
    let vitals;
    if (!wide) {
      const chips = [];
      const chip = (html, entity, color = "") =>
        chips.push(`<span class="chip" data-entity="${entity || ""}"${color ? ` style="color:${color}"` : ""}>${html}</span>`);
      if (c.online) {
        chip(offline ? `${this._icon("mdi:close-circle", C.error, 15)}Inverter` : `${this._icon("mdi:check-circle", m.stale ? C.warn : C.ok, 14)}Inverter`,
          c.online, offline ? C.error : "");
      }
      if (c.bms_link) {
        chip(offline ? `BMS ${dash}` : m.bmsOff ? `${this._icon("mdi:close-circle", C.warn, 15)}BMS`
          : `${this._icon("mdi:check-circle", C.ok, 15)}BMS`, c.bms_link, m.bmsOff && !offline ? C.warn : "");
      }
      if (c.load_pct) {
        const col = offline || isNaN(m.load) ? "" : m.load >= th.load_crit ? C.error : m.load >= th.load_warn ? C.warn : "";
        chip(`Load ${offline || isNaN(m.load) ? dash : Math.round(m.load)} %`, c.load_pct, col);
      }
      if (m.temps.length) {
        const t = m.worstTemp;
        if (offline || !t) chip(`${dash} °C`, (c.temps[0] || {}).entity);
        else chip(t.sev ? `${esc(t.name)} ${Math.round(t.v)} °C` : `${Math.round(t.v)} °C`, t.entity, sevColor(t.sev));
      }
      if (c.soh) {
        const bad = offline || isNaN(m.soh) || m.bmsOff;
        const col = bad ? "" : m.soh < th.soh_crit ? C.error : m.soh < th.soh_warn ? C.warn : "";
        chip(`SoH ${bad ? dash : Math.round(m.soh)} %`, c.soh, col);
      }
      if (!offline && m.modeAbnormal) chip(`Mode ${esc(m.mode)}`, c.mode, C.warn);
      vitals = `<div class="vitals">${chips.join("")}</div>`;
    } else {
      const rows = [];
      const row = (label, html, entity) => rows.push(`<div class="prow" data-entity="${entity || ""}"><span class="pl">${label}</span><span class="pv">${html}</span></div>`);
      const col = (txt, color) => (color ? `<span style="color:${color}">${txt}</span>` : txt);
      if (offline) {
        row("Inverter", col(`Offline${m.offlineSince ? ` since ${this._hm(m.offlineSince)}` : ""}${m.lastData ? ` · last data ${this._hm(m.lastData)}` : ""}`, C.error), c.online);
        row("Faults", dash, c.fault);
        row("Battery BMS", dash, c.bms_link);
        if (m.temps.length) row("Temperatures", dash, (c.temps[0] || {}).entity);
        if (c.gen_running) row("Generator", dash, c.gen_running);
        if (c.projection) row("Tonight", dash, c.projection);
      } else {
        const loadTxt = isNaN(m.load) ? "" : ` · load ${col(`${Math.round(m.load)} %`, m.load >= th.load_crit ? C.error : m.load >= th.load_warn ? C.warn : "")}`;
        const modeTxt = m.mode ? ` · ${col(`${esc(m.mode)} mode`, m.modeAbnormal ? C.warn : "")}` : "";
        row("Inverter", `${m.stale ? col("Stale data", C.warn) : "Online"}${modeTxt}${loadTxt}`, c.online);
        row("Faults", m.fault ? col(esc(m.faultText || "Fault"), C.error) : "None", c.fault);
        if (c.bms_link || c.soh || c.bms_soc) {
          const parts = [m.bmsOff ? col("Not communicating", C.warn) : "Online"];
          if (!m.bmsOff && !isNaN(m.soh)) parts.push(col(`SoH ${Math.round(m.soh)} %`, m.soh < th.soh_crit ? C.error : m.soh < th.soh_warn ? C.warn : ""));
          if (!m.bmsOff && !isNaN(m.bmsSoc)) parts.push(`BMS SOC ${Math.round(m.bmsSoc)} %`);
          if (!m.bmsOff && m.chgStop) parts.push(col("charge stopped", C.warn));
          if (!m.bmsOff && m.disStop) parts.push(col("discharge stopped", C.warn));
          row("Battery BMS", parts.join(" · "), c.bms_link);
        }
        if (m.temps.length) {
          const tt = m.temps.map((t) => col(`${esc(t.name)} ${isNaN(t.v) ? dash : Math.round(t.v)}`, sevColor(t.sev))).join(" · ");
          row("Temperatures", `${tt} °C`, m.worstTemp ? m.worstTemp.entity : "");
        }
        if (c.gen_running) {
          row("Generator", m.genOn ? col(`ON${genMeasured ? ` · ${this._fmt(m.genW)}` : ""}${isNaN(m.genV) ? "" : ` · ${Math.round(m.genV)} V`} · ${m.genMin} min today`, C.gen) : `Off · ${m.genMin} min today`, c.gen_running);
        }
        if (c.projection) row("Tonight", esc(this._tonightPanel(m)), c.projection);
      }
      vitals = `<div class="panel"><div class="ptitle">System health</div>${rows.join("")}</div>`;
    }

    // keep numbers and units together ("26 %" never breaks between the two)
    const nb = (x) => x.replace(/(\d|—) (%|°C|kW|W|V|min)\b/g, "$1\u00a0$2").replace(/(\d|—) (%|°C)/g, "$1\u00a0$2");
    this.shadowRoot.innerHTML = `
      <style>
        :host { display: block; }
        ha-card { display: block; padding: 12px 14px 12px; position: relative; overflow: hidden; }
        ha-icon { --mdc-icon-size: clamp(15px, 4.6vw, 22px); color: var(--primary-text-color); flex: none; }
        .header { display: flex; flex-direction: column; gap: 6px; margin-bottom: 4px; }
        .below { margin-top: 8px; }
        .hrow { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; justify-content: space-between; }
        .msg { display: flex; align-items: center; gap: 8px; font-size: 14px; line-height: 20px; min-width: 0; flex: 1 1 200px;
               color: var(--primary-text-color); cursor: pointer; }
        .msg.ok { color: var(--secondary-text-color); }
        .msg.lvl { padding: 6px 10px; border-radius: 8px; background: color-mix(in srgb, var(--lvl) 15%, transparent); }
        .msg ha-icon { --mdc-icon-size: 18px; }
        .more { color: var(--secondary-text-color); white-space: nowrap; }
        .verdict { margin-left: auto; padding: 4px 12px; border-radius: 14px; font-size: 13px; font-weight: 600; white-space: nowrap; cursor: pointer; }
        .verdict.ok { background: ${C.ok}; color: #0b2a0d; }
        .verdict.tight { background: ${C.yellow}; color: #2b2400; }
        .verdict.error { background: ${C.error}; color: #fff; }
        .verdict.grey { background: rgba(127,127,127,.25); color: var(--secondary-text-color); }
        .body { display: flex; gap: 20px; align-items: center; }
        .body.wide .flowbox { flex: 1 1 520px; max-width: 520px; }
        .body:not(.wide) { flex-direction: column; align-items: stretch; gap: 4px; }
        .flowbox { position: relative; }
        .wrap { position: relative; width: 100%; aspect-ratio: 400 / 285; }
        .wrap.dim { opacity: 0.35; }
        .wrap > svg { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
        .node { position: absolute; transform: translate(-50%, -50%); aspect-ratio: 1;
                display: flex; flex-direction: column; align-items: center; justify-content: center;
                border-radius: 50%; box-sizing: border-box; cursor: pointer; text-align: center;
                background: var(--card-background-color, #1c1c1c); line-height: 1.15; }
        .ring { position: absolute; transform: translate(-50%, -50%); aspect-ratio: 1; border-radius: 50%; }
        .label { position: absolute; transform: translate(-50%, -50%); font-size: 13px; color: var(--secondary-text-color); white-space: nowrap; }
        .sub { position: absolute; top: 62.5%; transform: translate(-50%, -50%); font-size: 12px; white-space: nowrap;
               display: flex; align-items: center; gap: 3px; padding: 0 4px; background: var(--card-background-color, #1c1c1c); }
        .sub ha-icon { --mdc-icon-size: 14px; }
        .sub .dot { color: var(--secondary-text-color); margin: 0 2px; }
        .val { font-size: clamp(10px, 3.2vw, 14px); color: var(--primary-text-color); white-space: nowrap; display: flex; align-items: center; }
        .val ha-icon { --mdc-icon-size: 13px; }
        .tag { font-size: clamp(9px, 2.6vw, 11px); color: var(--primary-text-color); white-space: nowrap; }
        .soc { font-size: clamp(10px, 2.8vw, 12px); color: var(--primary-text-color); }
        .offline { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; gap: 8px;
                   font-size: 14px; color: var(--primary-text-color); text-align: center; padding: 0 16px; pointer-events: none; }
        .vitals { display: flex; flex-wrap: wrap; gap: 5px; padding-top: 8px; border-top: 1px solid var(--divider-color, rgba(225,225,225,.12)); }
        .chip { display: inline-flex; align-items: center; gap: 3px; font-size: 12px; color: var(--secondary-text-color);
                padding: 3px 7px; border-radius: 12px; border: 1px solid var(--divider-color, rgba(225,225,225,.12)); cursor: pointer; white-space: nowrap; }
        .chip ha-icon { --mdc-icon-size: 14px; }
        .panel { flex: 1 1 320px; min-width: 0; border-left: 1px solid var(--divider-color, rgba(225,225,225,.12)); padding-left: 20px; }
        .ptitle { font-size: 14px; font-weight: 500; color: var(--primary-text-color); margin-bottom: 6px; }
        .prow { display: grid; grid-template-columns: 110px 1fr; gap: 10px; font-size: 13px; line-height: 18px; padding: 5px 0;
                border-bottom: 1px solid var(--divider-color, rgba(225,225,225,.08)); cursor: pointer; }
        .prow:last-child { border-bottom: none; }
        .pl { color: var(--secondary-text-color); }
        .pv { color: var(--primary-text-color); }
      </style>
      <ha-card>
        ${nb(header)}
        <div class="body${wide ? " wide" : ""}">
          <div class="flowbox">${nb(flow)}</div>
          ${nb(vitals)}
        </div>
        ${nb(below)}
      </ha-card>`;

    this.shadowRoot.querySelectorAll("[data-entity]").forEach((el) => {
      if (!el.dataset.entity) return;
      el.addEventListener("click", (e) => {
        e.stopPropagation();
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
  name: "Beach flow 2 card (health hub)",
  description: "Off-grid power flow with system health: status header, tonight's verdict, Solar / Battery / Home / Generator, vitals",
});
