// beach-range-card v1: a day in detail, several days in aggregate. Plain JS, no HACS.
//   one day picked      -> shows `day_card` (any Lovelace card), untouched
//   several days picked -> one small chart per metric, one under the other with the same dates:
//                          shaded area = lowest to highest value of each day, line = daily average
// The window comes from the energy date picker with the same `collection_key`.
// Hover or tap a day to read its values.
//
// Data: long-term statistics (min, mean, max), hourly up to 62 days and daily beyond that. Hourly
// lets a single false battery reading be left out without losing the day.
//
//   type: custom:beach-range-card
//   collection_key: energy_trends
//   day_card: { ...card config... }
//   metrics:
//     - entity: sensor.battery_state_of_charge
//       name: Battery
//       color: "#4caf50"
//       percent: true                             # fixed 0-100 scale, false readings left out
//       limit: sensor.back_to_utility_soc         # optional dashed line
//       limit_name: Generator starts
//     - entity: sensor.battery_power
//       name: Battery power
//       color: "#f06292"
//       note: + charging, − discharging           # optional

const HOURLY_MAX_DAYS = 62;
const REFETCH_MS = 3600000;
const PAD = { left: 44, right: 10 };
const HEAD = 34, GAP = 14, AXIS = 24;

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const minus = (s) => s.replace("-", "−");
const dayLabel = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short" });
const dayFull = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });
const keyMs = (key) => Date.parse(`${key}T00:00:00Z`);

function scaleFor(lo, hi) {
  const span = Math.max(hi, 0) - Math.min(lo, 0) || 1;
  const mag = 10 ** Math.floor(Math.log10(span / 4));
  const step = [1, 2, 5, 10].map((f) => f * mag).find((s) => s >= (span / 4) * 0.999);
  const bottom = Math.floor(Math.min(lo, 0) / step) * step, top = Math.ceil(Math.max(hi, 0) / step) * step;
  const ticks = [];
  for (let v = bottom; v <= top + step / 2; v += step) ticks.push(v);
  return { bottom, top, ticks };
}

class BeachRangeCard extends HTMLElement {
  setConfig(config) {
    if (!config.collection_key || !config.day_card || !Array.isArray(config.metrics) || !config.metrics.length) {
      throw new Error("beach-range-card: 'collection_key', 'day_card' and 'metrics' are required");
    }
    this._config = config;
    if (!this.shadowRoot) this.attachShadow({ mode: "open" });
    this._mode = undefined;
    this._days = undefined;
    if (this._start) this._apply();
  }

  set hass(hass) {
    this._hass = hass;
    if (this._child) this._child.hass = hass;
    this._subscribe();
    if (this._mode !== "range") return;
    const limits = this._limits();
    if (this._days && limits !== this._drawnLimits) this._render();
    if (this._fetchedAt && Date.now() - this._fetchedAt > REFETCH_MS && document.visibilityState !== "hidden") this._load();
  }

  connectedCallback() {
    this._ro = new ResizeObserver(() => {
      if (this._mode === "range" && this._days && this.offsetWidth && this.offsetWidth !== this._drawnWidth) this._render();
    });
    this._ro.observe(this);
    this._subscribe();
  }

  disconnectedCallback() {
    if (this._ro) this._ro.disconnect();
    if (this._unsub) this._unsub();
    this._unsub = undefined;
    clearTimeout(this._wait);
    this._wait = undefined;
  }

  getCardSize() { return 8; }
  getGridOptions() { return { columns: "full", rows: "auto", min_columns: 6 }; }

  // The picker creates the collection, maybe after this card: wait for it
  _subscribe() {
    if (this._unsub || this._wait || !this._hass || !this._config || !this.isConnected) return;
    const c = this._hass.connection[`_${this._config.collection_key}`];
    if (!c) {
      this._wait = setTimeout(() => { this._wait = undefined; this._subscribe(); }, 200);
      return;
    }
    const update = () => {
      if (!c.start) return;
      const start = c.start.getTime(), end = (c.end || new Date()).getTime();
      if (start === this._start && end === this._end) return;
      this._start = start;
      this._end = end;
      this._apply();
    };
    this._unsub = c.subscribe(update);
    update();
  }

  _apply() {
    const mode = (this._end - this._start) / 86400000 > 1.1 ? "range" : "day";
    this._selected = null;
    if (mode === "day") {
      this._token = undefined; // a request still running is for a window no longer shown
      if (this._mode !== "day") this._showDay();
    } else {
      if (this._mode !== "range") {
        this._child = undefined;
        this._days = undefined;
        this.shadowRoot.innerHTML = `<ha-card><div style="min-height:300px"></div></ha-card>`;
      }
      this._load();
    }
    this._mode = mode;
  }

  async _showDay() {
    const helpers = await window.loadCardHelpers();
    if (this._mode !== "day") return;
    const child = helpers.createCardElement(this._config.day_card);
    child.hass = this._hass;
    this._child = child;
    this.shadowRoot.replaceChildren(child);
  }

  // ------------------------------------------------------------------ data
  _dayKey(ms) {
    if (!this._fmt) {
      this._fmt = new Intl.DateTimeFormat("en-CA", { timeZone: this._hass.config.time_zone, year: "numeric", month: "2-digit", day: "2-digit" });
    }
    return this._fmt.format(ms);
  }

  async _load() {
    const token = (this._token = {});
    const { _start: start, _end: end } = this;
    this._fetchedAt = Date.now();
    const period = (end - start) / 86400000 <= HOURLY_MAX_DAYS ? "hour" : "day";
    const metrics = this._config.metrics;
    let res;
    try {
      res = await this._hass.callWS({ type: "recorder/statistics_during_period", period,
        start_time: new Date(start).toISOString(), end_time: new Date(end).toISOString(),
        statistic_ids: metrics.map((m) => m.entity), types: ["min", "mean", "max"], units: { power: "W" } });
    } catch (e) {
      if (token !== this._token) return;
      console.warn("beach-range-card: statistics request failed", e);
      this._fetchedAt = Date.now() - REFETCH_MS + 60000; // again in a minute
      this._days = undefined;
      this.shadowRoot.innerHTML = `<ha-card><p style="padding:16px;margin:0">Could not load the history. Trying again in a minute.</p></ha-card>`;
      return;
    }
    if (token !== this._token) return;
    this._days = [];
    const last = this._dayKey(end);
    for (let ms = keyMs(this._dayKey(start)); ms <= keyMs(last); ms += 86400000) this._days.push(new Date(ms).toISOString().slice(0, 10));
    this._data = metrics.map((m) => {
      const byDay = new Map(), total = { min: Infinity, max: -Infinity, sum: 0, n: 0 };
      for (const r of res[m.entity] || []) {
        if (r.min == null || r.max == null || r.mean == null) continue;
        // False readings: above 100 %, or a battery that loses half its charge within the hour
        if (m.percent && (r.max > 100 || (period === "hour" && r.mean - r.min > 50))) continue;
        const key = this._dayKey(r.start);
        if (!byDay.has(key)) byDay.set(key, { min: Infinity, max: -Infinity, sum: 0, n: 0 });
        for (const b of [byDay.get(key), total]) {
          b.min = Math.min(b.min, r.min);
          b.max = Math.max(b.max, r.max);
          b.sum += r.mean;
          b.n += 1;
        }
      }
      return { byDay, total };
    });
    this._render();
  }

  // ------------------------------------------------------------------ drawing
  _limits() {
    return this._config.metrics.map((m) => (m.limit && this._hass.states[m.limit] ? this._hass.states[m.limit].state : "")).join("|");
  }
  _value(m, v) {
    if (m.percent) return `${Math.round(v)} %`;
    return minus(Math.abs(v) >= 1000 ? `${(v / 1000).toFixed(1)} kW` : `${Math.round(v)} W`);
  }
  _summary(m, b) {
    if (!b || !b.n) return "no data";
    return `avg ${this._value(m, b.sum / b.n)} · ${this._value(m, b.min)} to ${this._value(m, b.max)}`;
  }

  _render() {
    const width = this.offsetWidth;
    if (!width) return; // the ResizeObserver draws it when it becomes visible
    this._drawnWidth = width;
    this._drawnLimits = this._limits();
    const days = this._days, n = days.length;
    const plotW = width - 2 - PAD.left - PAD.right;
    const slot = plotW / n;
    const x = (i) => PAD.left + (i + 0.5) * slot;
    const f = (v) => v.toFixed(1);
    let y0 = 0, out = "";
    this._config.metrics.forEach((m, k) => {
      const { byDay, total } = this._data[k];
      const h = m.percent ? 110 : 84;
      const top = y0 + HEAD;
      const scale = m.percent ? { bottom: 0, top: 100, ticks: [0, 50, 100] } : scaleFor(total.n ? total.min : 0, total.n ? total.max : 1);
      const y = (v) => top + h - ((v - scale.bottom) / (scale.top - scale.bottom)) * h;
      out += `<text class="name" x="14" y="${y0 + 20}">${esc(m.name)}${m.note && width > 560 ? `<tspan class="note" dx="8">${esc(m.note)}</tspan>` : ""}</text>
        <text class="sum" data-k="${k}" x="${width - 2 - PAD.right}" y="${y0 + 20}"></text>`;
      for (const t of scale.ticks) {
        const label = m.percent ? `${t}` : minus(`${+(t / 1000).toFixed(2)}`);
        out += `<line class="${t === 0 && scale.bottom < 0 ? "zero" : "grid"}" x1="${PAD.left}" x2="${PAD.left + plotW}" y1="${f(y(t))}" y2="${f(y(t))}"/>
          <text class="tick" x="${PAD.left - 8}" y="${f(y(t) + 4)}">${label}${t === scale.top ? (m.percent ? " %" : " kW") : ""}</text>`;
      }
      // Runs of consecutive days with data; a gap breaks the area and the line
      const runs = [];
      let run = null;
      days.forEach((d, i) => {
        const b = byDay.get(d);
        if (!b) { run = null; return; }
        if (!run) runs.push((run = []));
        run.push({ i, b, avg: b.sum / b.n });
      });
      for (const r of runs) {
        if (r.length === 1) {
          const { i, b } = r[0], w = Math.min(slot * 0.5, 24);
          out += `<rect fill="${m.color}" fill-opacity=".28" x="${f(x(i) - w / 2)}" width="${f(w)}" y="${f(y(b.max))}" height="${f(Math.max(1, y(b.min) - y(b.max)))}"/>`;
        } else {
          const up = r.map((p) => `${f(x(p.i))},${f(y(p.b.max))}`), down = r.map((p) => `${f(x(p.i))},${f(y(p.b.min))}`).reverse();
          out += `<polygon fill="${m.color}" fill-opacity=".28" points="${up.concat(down).join(" ")}"/>
            <polyline fill="none" stroke="${m.color}" stroke-width="2" stroke-linejoin="round" points="${r.map((p) => `${f(x(p.i))},${f(y(p.avg))}`).join(" ")}"/>`;
        }
        if (slot >= 12 || r.length === 1) for (const p of r) out += `<circle fill="${m.color}" r="3" cx="${f(x(p.i))}" cy="${f(y(p.avg))}"/>`;
      }
      const limit = m.limit && this._hass.states[m.limit] ? parseFloat(this._hass.states[m.limit].state) : NaN;
      if (!isNaN(limit)) {
        out += `<line class="limit" x1="${PAD.left}" x2="${PAD.left + plotW}" y1="${f(y(limit))}" y2="${f(y(limit))}"/>
          <text class="limit-name" x="${PAD.left + 4}" y="${f(y(limit) - 4)}">${esc(m.limit_name || "")} ${Math.round(limit)}${m.percent ? " %" : ""}</text>`;
      }
      y0 = top + h + GAP;
    });
    const every = Math.max(1, Math.ceil(52 / slot));
    for (let i = 0; i < n; i += every) out += `<text class="date" x="${f(Math.min(x(i), width - 22))}" y="${y0 + 6}">${dayLabel.format(keyMs(days[i]))}</text>`;
    const height = y0 + AXIS - 8;
    this.shadowRoot.innerHTML = `
      <style>
        ha-card { padding: 10px 0 6px; overflow: hidden; }
        .key { display: flex; flex-wrap: wrap; gap: 2px 14px; padding: 0 14px 4px; font-size: 12px; line-height: 18px; color: var(--secondary-text-color); }
        .key b { color: var(--primary-text-color); font-weight: 500; }
        .key i { display: inline-block; width: 16px; margin-right: 6px; vertical-align: middle; background: var(--secondary-text-color); }
        .area { height: 10px; opacity: .4; } .avg { height: 2px; }
        svg { display: block; touch-action: pan-y; font-family: inherit; }
        text { fill: var(--secondary-text-color); font-size: 11px; }
        .name { fill: var(--primary-text-color); font-size: 14px; font-weight: 500; }
        .note { fill: var(--secondary-text-color); font-size: 11px; font-weight: 400; }
        .sum { fill: var(--primary-text-color); font-size: 12px; text-anchor: end; }
        .tick { text-anchor: end; } .date { text-anchor: middle; }
        .grid { stroke: var(--divider-color); } .zero { stroke: var(--secondary-text-color); }
        .limit { stroke: #EF5350; stroke-dasharray: 5 4; }
        .limit-name { fill: var(--primary-text-color); }
        .cursor { stroke: var(--primary-text-color); stroke-opacity: .6; }
      </style>
      <ha-card>
        <div class="key"><b class="when"></b><span><i class="area"></i>daily min to max</span><span><i class="avg"></i>daily average</span></div>
        <svg width="${width - 2}" height="${height}" viewBox="0 0 ${width - 2} ${height}" role="img" aria-label="Daily minimum, average and maximum per metric">
          ${out}<line class="cursor" y1="${HEAD}" y2="${y0 - GAP}" visibility="hidden"/>
        </svg>
      </ha-card>`;
    const svg = this.shadowRoot.querySelector("svg");
    const pick = (e) => {
      const i = Math.floor((e.clientX - svg.getBoundingClientRect().left - PAD.left) / slot);
      this._select(i >= 0 && i < n ? i : null, x);
    };
    svg.addEventListener("pointermove", (e) => { if (e.pointerType === "mouse") pick(e); });
    svg.addEventListener("click", pick);
    svg.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") this._select(null, x); });
    this._select(this._selected, x);
  }

  // Selected day, or the whole window: only the texts and the cursor change
  _select(i, x) {
    if (i != null && i >= this._days.length) i = null;
    this._selected = i;
    const root = this.shadowRoot, days = this._days, day = i == null ? null : days[i];
    root.querySelector(".when").textContent = day ? dayFull.format(keyMs(day))
      : `${dayLabel.format(keyMs(days[0]))} – ${dayLabel.format(keyMs(days[days.length - 1]))}`;
    root.querySelectorAll(".sum").forEach((el) => {
      const k = Number(el.dataset.k), d = this._data[k];
      el.textContent = this._summary(this._config.metrics[k], day ? d.byDay.get(day) : d.total);
    });
    const cur = root.querySelector(".cursor");
    cur.setAttribute("visibility", day ? "visible" : "hidden");
    if (day) { cur.setAttribute("x1", x(i)); cur.setAttribute("x2", x(i)); }
  }
}

if (!customElements.get("beach-range-card")) customElements.define("beach-range-card", BeachRangeCard);
window.customCards = window.customCards || [];
window.customCards.push({ type: "beach-range-card", name: "Beach range card", description: "One day in detail; several days as daily min-max bands with the average" });
