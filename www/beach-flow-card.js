// beach-flow-card v2: horizontal real-time power flow for Home Assistant
// Top row: Solar | Battery | Home   Bottom row: Grid | Gen (optional, shown dimmed until configured)
//   type: custom:beach-flow-card
//   solar: sensor.solar_potencia
//   battery: sensor.felicity_bateria_potencia   # W, positive = charging (invert_battery: true if opposite)
//   battery_soc: sensor.felicity_bateria_soc
//   home: sensor.felicity_carga_potencia_ativa
//   grid: sensor.xxx   # optional, W imported
//   gen: sensor.yyy    # optional, W from generator
class BeachFlowCard extends HTMLElement {
  setConfig(config) {
    for (const k of ["solar", "battery", "home"]) {
      if (!config[k]) throw new Error(`beach-flow-card: '${k}' is required`);
    }
    this._config = config;
    if (!this.shadowRoot) this.attachShadow({ mode: "open" });
  }

  set hass(hass) {
    this._hass = hass;
    const c = this._config;
    const key = [c.solar, c.battery, c.home, c.battery_soc, c.grid, c.gen]
      .map((e) => (e && hass.states[e] ? hass.states[e].state : "")).join("|");
    if (key === this._last) return;
    this._last = key;
    this._render();
  }

  getCardSize() { return 5; }
  getGridOptions() { return { columns: 12, rows: 5, min_rows: 4 }; }

  _num(id) {
    const st = id && this._hass.states[id];
    const v = st ? parseFloat(st.state) : NaN;
    return isNaN(v) ? 0 : v;
  }

  _fmt(w) {
    const a = Math.abs(w);
    return a >= 1000 ? (a / 1000).toFixed(1) + " kW" : Math.round(a) + " W";
  }

  _dur(w) {
    return Math.max(0.8, 3.5 - (Math.abs(w) / 2500) * 2.7).toFixed(2);
  }

  _flow(path, w, color, show = true) {
    if (!show) return "";
    const on = w > 5;
    const dot = on
      ? `<circle r="4.5" fill="${color}"><animateMotion dur="${this._dur(w)}s" repeatCount="indefinite" path="${path}"/></circle>`
      : "";
    return `<path d="${path}" fill="none" stroke="${color}" stroke-width="2" opacity="${on ? 1 : 0.18}"/>${dot}`;
  }
  _node(x, y, size, color, entity, inner, label, labelY, dim) {
    const op = dim ? "opacity:0.35;" : "";
    return `
      <div class="ring" style="left:${x}%; top:${y}%; width:${size}%; background:${color}; ${op}"></div>
      <div class="node" data-entity="${entity || ""}" style="left:${x}%; top:${y}%; width:calc(${size}% - 6px); ${op}">${inner}</div>
      <span class="label" style="left:${x}%; top:${labelY}%; ${op}">${label}</span>`;
  }

  _render() {
    const c = this._config;
    const s = Math.max(0, this._num(c.solar));
    let b = this._num(c.battery);
    if (c.invert_battery) b = -b;
    const h = Math.max(0, this._num(c.home));
    const g = Math.max(0, this._num(c.grid));
    const n = Math.max(0, this._num(c.gen));
    const soc = c.battery_soc ? Math.round(this._num(c.battery_soc)) : null;

    // who feeds what
    const s2b = Math.min(Math.max(b, 0), s);
    const acB = Math.max(b, 0) - s2b;
    const s2h = Math.max(0, Math.min(s - s2b, h));
    const b2h = Math.max(0, -b);
    const acH = Math.max(0, h - s2h - b2h);
    const ac = g + n;
    const gs = ac > 0 ? g / ac : 0;
    const ns = ac > 0 ? n / ac : 0;
    const g2b = acB * gs, n2b = acB * ns, g2h = acH * gs, n2h = acH * ns;

    const cs = "var(--energy-solar-color, #ff9800)";
    const cin = "var(--energy-battery-in-color, #f06292)";
    const cout = "var(--energy-battery-out-color, #4db6ac)";
    const cg = "var(--energy-grid-consumption-color, #488fc2)";
    const cn = "#9575cd";
    const grey = "var(--secondary-text-color, #9e9e9e)";
    const batColor = b > 5 ? cin : b < -5 ? cout : grey;
    const batArrow = b > 5 ? "↓" : b < -5 ? "↑" : "";

    // home ring: share of each source feeding the home
    const tot = s2h + b2h + g2h + n2h;
    let homeRing = cs;
    if (tot > 0) {
      const p1 = (s2h / tot) * 100, p2 = p1 + (b2h / tot) * 100, p3 = p2 + (g2h / tot) * 100;
      homeRing = `conic-gradient(${cs} 0 ${p1}%, ${cout} ${p1}% ${p2}%, ${cg} ${p2}% ${p3}%, ${cn} ${p3}% 100%)`;
    }

    // canvas 400 x 285: Solar (60,115) Battery (200,115) Home (340,115) r=40; Grid (130,225) Gen (270,225) r=30
    const pSH = "M 88 87 C 140 -15, 260 -15, 312 87";
    const pSB = "M 100 115 L 160 115";
    const pBH = "M 240 115 L 300 115";
    const pGB = "M 151 204 C 160 180, 165 160, 172 143";
    const pGH = "M 160 225 C 220 180, 280 175, 313 143";
    const pNB = "M 249 204 C 240 180, 235 160, 228 143";
    const pNH = "M 291 204 C 310 185, 330 175, 336 155";

    const hasG = !!c.grid, hasN = !!c.gen;
    const icon = (i) => `<ha-icon icon="${i}"></ha-icon>`;
    const val = (w, on, color, sm) => `<span class="val${sm ? " sm" : ""}"${color ? ` style="color:${color}"` : ""}>${on ? w : "—"}</span>`;

    this.shadowRoot.innerHTML = `
      <style>
        ha-card { display: block; padding: 8px 12px 10px; }
        .wrap { position: relative; width: 100%; aspect-ratio: 400 / 285; }
        svg { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
        .node { position: absolute; transform: translate(-50%, -50%); aspect-ratio: 1;
                display: flex; flex-direction: column; align-items: center; justify-content: center;
                border-radius: 50%; box-sizing: border-box; cursor: pointer; text-align: center;
                background: var(--card-background-color, #1c1c1c); line-height: 1.15; }
        .ring { position: absolute; transform: translate(-50%, -50%); aspect-ratio: 1; border-radius: 50%; }
        .label { position: absolute; transform: translate(-50%, -50%); font-size: 13px; color: var(--secondary-text-color); white-space: nowrap; }
        .val { font-size: clamp(10px, 3.2vw, 14px); color: var(--primary-text-color); }
        .val.sm { font-size: clamp(9px, 2.6vw, 12px); }
        .soc { font-size: clamp(10px, 2.8vw, 12px); color: var(--primary-text-color); }
        ha-icon { --mdc-icon-size: clamp(15px, 4.6vw, 22px); color: var(--primary-text-color); }
      </style>
      <ha-card>
        <div class="wrap">
          <svg viewBox="0 0 400 285" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
            ${this._flow(pSH, s2h, cs)}
            ${this._flow(pSB, s2b, cin)}
            ${this._flow(pBH, b2h, cout)}
            ${this._flow(pGB, g2b, cg, hasG)}
            ${this._flow(pGH, g2h, cg, hasG)}
            ${this._flow(pNB, n2b, cn, hasN)}
            ${this._flow(pNH, n2h, cn, hasN)}
          </svg>
          ${this._node(15, 40.35, 20, cs, c.solar, icon("mdi:solar-power-variant") + val(this._fmt(s), true), "Solar", 22.5)}
          ${this._node(50, 40.35, 20, batColor, c.battery_soc || c.battery,
              (soc !== null ? `<span class="soc">${soc} %</span>` : "") +
              icon("mdi:battery" + (soc !== null ? (soc >= 95 ? "" : "-" + Math.max(10, Math.round(soc / 10) * 10)) : "")) +
              val(batArrow + this._fmt(b), true, batColor), "Battery", 22.5)}
          ${this._node(85, 40.35, 20, homeRing, c.home, icon("mdi:home") + val(this._fmt(h), true), "Home", 22.5)}
          ${this._node(32.5, 78.95, 15, cg, c.grid, icon("mdi:transmission-tower") + val(this._fmt(g), hasG, null, true), "Grid", 95, !hasG)}
          ${this._node(67.5, 78.95, 15, cn, c.gen, icon("mdi:engine") + val(this._fmt(n), hasN, null, true), "Gen", 95, !hasN)}
        </div>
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

customElements.define("beach-flow-card", BeachFlowCard);
window.customCards = window.customCards || [];
window.customCards.push({ type: "beach-flow-card", name: "Beach flow card", description: "Horizontal real-time Solar / Battery / Home / Grid / Gen power flow" });
