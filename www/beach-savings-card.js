// beach-savings-card v1: estimate of the money saved by the solar system. Plain JS, no HACS.
//
//   covered kWh = max(0, home energy - generator energy)     for each period shown
//   savings     = covered kWh x tariff
// "What the utility would have charged for the solar energy the house used". The current tariff
// applies to the whole history, so changing it recalculates everything (no new request needed).
//
// Data: long-term statistics. Home = daily `change` (kWh); generator = hourly `mean` (W), floored
// at 0 and summed, because a daily mean x 24 is wrong for days with missing hours.
// Days are grouped and labelled in the server's time zone (hass.config.time_zone).
// Light on the Raspberry Pi: one full request per page load, shared by all instances; after that
// only the last two days, at most every 5 minutes, only while visible, and only when a newer
// hour can exist.
//
//   type: custom:beach-savings-card
//   # all keys are optional
//   home_energy: sensor.home_energy_consumed        # kWh, total_increasing
//   generator_power: sensor.generator_port_power    # W
//   tariff: input_number.electricity_tariff         # BRL/kWh, tap to edit
//   currency: BRL
//   default_period: day                             # day | month
//   wide_breakpoint: 760                            # px: numbers beside the chart from this width

const COLOR = "#FF9800"; // solar, same as the Now and Trends views
const REFRESH_MS = 5 * 60000;
const HOUR_MS = 3600000;
const HISTORY_START = "2020-01-01T00:00:00.000Z"; // before any recording: "everything there is"
const PERIODS = {
  day: { label: "Days", noun: "day", now: "Today", max: 30, min: 7, labelPx: 54 },
  month: { label: "Months", noun: "month", now: "This month", max: 12, min: 6, labelPx: 34 },
  year: { label: "Years", noun: "year", now: "This year", max: 30, min: 6, labelPx: 42 },
};
const KEY_LEN = { day: 10, month: 7, year: 4 }; // "2026-12-28" cut to its period

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

// ------------------------------------------------------------------ statistics (shared cache)
// Survives leaving and reopening the view: Home Assistant builds the card again each time.
const stores = new Map();
const storeFor = (home, gen) => {
  const id = `${home}|${gen}`;
  if (!stores.has(id)) stores.set(id, { home, gen, homeRows: null, genRows: [], fetchedAt: 0, triedAt: 0, error: false, promise: null });
  return stores.get(id);
};

function fetchStats(store, hass) {
  if (store.promise) return store.promise;
  store.triedAt = Date.now();
  // Refresh: from the start of the day before the last one, so a late hour is still picked up
  const rows = store.homeRows;
  const from = rows && rows.length ? rows[Math.max(0, rows.length - 2)].start : null;
  const start_time = from === null ? HISTORY_START : new Date(from).toISOString();
  const ask = (id, period, type, units) =>
    hass.callWS({ type: "recorder/statistics_during_period", start_time, period, statistic_ids: [id], types: [type], units })
      .then((res) => (res && res[id]) || []);
  const merge = (old, fresh) => (from === null ? fresh : old.filter((r) => r.start < from).concat(fresh));
  store.promise = Promise.all([
    ask(store.home, "day", "change", { energy: "kWh" }),
    ask(store.gen, "hour", "mean", { power: "W" }),
  ]).then(([home, gen]) => {
    store.homeRows = merge(store.homeRows, home);
    store.genRows = merge(store.genRows, gen);
    store.fetchedAt = Date.now();
    store.error = false;
  }).catch((e) => {
    store.error = true;
    console.warn("beach-savings-card: statistics request failed", e);
  }).finally(() => { store.promise = null; });
  return store.promise;
}

// ------------------------------------------------------------------ calendar keys (no browser time zone)
const keyDate = (key) => new Date(`${key}${"0000-01-01".slice(key.length)}T00:00:00Z`);
const shiftKey = (key, period, n) => {
  const d = keyDate(key);
  if (period === "day") d.setUTCDate(d.getUTCDate() + n);
  else if (period === "month") d.setUTCMonth(d.getUTCMonth() + n);
  else d.setUTCFullYear(d.getUTCFullYear() + n);
  return d.toISOString().slice(0, KEY_LEN[period]);
};
// Dates are in English like the rest of the dashboard; numbers follow the user's language.
const dateFmt = (o) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", ...o });
const DATE = {
  long: dateFmt({ day: "numeric", month: "long", year: "numeric" }),
  axis: { day: dateFmt({ day: "numeric", month: "short" }), month: dateFmt({ month: "short" }), year: dateFmt({ year: "numeric" }) },
  full: { day: dateFmt({ weekday: "short", day: "numeric", month: "short" }), month: dateFmt({ month: "long", year: "numeric" }), year: dateFmt({ year: "numeric" }) },
};

function niceScale(max) {
  if (!(max > 0)) return { top: 1, ticks: [0, 1], step: 1 };
  const raw = max / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((f) => f * mag).find((s) => s >= raw * 0.999);
  const n = Math.max(1, Math.ceil(max / step - 1e-9));
  return { top: n * step, step, ticks: Array.from({ length: n + 1 }, (_, i) => i * step) };
}

class BeachSavingsCard extends HTMLElement {
  setConfig(config) {
    this._config = {
      home_energy: "sensor.home_energy_consumed",
      generator_power: "sensor.generator_port_power",
      tariff: "input_number.electricity_tariff",
      currency: "BRL",
      default_period: "day",
      wide_breakpoint: 760,
      ...config,
    };
    const c = this._config;
    for (const k of ["home_energy", "generator_power", "tariff"]) {
      if (typeof c[k] !== "string" || !c[k].includes(".")) throw new Error(`beach-savings-card: '${k}' must be an entity id`);
    }
    if (!["day", "month"].includes(c.default_period)) throw new Error("beach-savings-card: 'default_period' must be day or month");
    try {
      new Intl.NumberFormat("en", { style: "currency", currency: c.currency });
    } catch (e) {
      throw new Error("beach-savings-card: 'currency' must be a code such as BRL");
    }
    if (!this.shadowRoot) this.attachShadow({ mode: "open" });
    this._store = storeFor(c.home_energy, c.generator_power);
    this._period = c.default_period;
    this._selected = null; // null = the latest bar
    this._picked = false; // the other bars only fade once the person picks one
    this._last = undefined;
    this._agg = undefined;
    if (this._hass) this.hass = this._hass;
  }

  set hass(hass) {
    this._hass = hass;
    if (!this._config) return;
    // Colours come from CSS variables, so a theme change needs no render
    const st = hass.states[this._config.tariff];
    const key = [st ? st.state : "missing", this._lang(), this._tz()].join("|");
    if (key !== this._last) {
      this._last = key;
      this._makeFormats();
      this._render();
    }
    if (!this._store.fetchedAt && !this._store.triedAt) this._tick();
    else if (this._store.promise) this._follow();
  }

  connectedCallback() {
    if (!this._ro && typeof ResizeObserver !== "undefined") {
      this._ro = new ResizeObserver(() => {
        if (this._hass && this._layoutKey() !== this._layout) this._render();
      });
      this._ro.observe(this);
    }
    if (!this._onVisible) {
      this._onVisible = () => this._tick();
      document.addEventListener("visibilitychange", this._onVisible);
    }
    if (!this._timer) this._timer = setInterval(() => this._tick(), 60000);
    this._tick();
  }

  disconnectedCallback() {
    if (this._ro) this._ro.disconnect();
    this._ro = undefined;
    if (this._onVisible) document.removeEventListener("visibilitychange", this._onVisible);
    this._onVisible = undefined;
    if (this._timer) clearInterval(this._timer);
    this._timer = undefined;
  }

  getCardSize() { return 9; }
  getGridOptions() { return { columns: "full", rows: "auto", min_columns: 6 }; }
  static getStubConfig() { return {}; }

  // ------------------------------------------------------------------ data
  _tick() {
    if (!this._hass || !this._config || !this.isConnected || document.visibilityState === "hidden") return;
    const s = this._store, now = Date.now();
    if (this._renderedDay && this._renderedDay !== this._dayKey(now)) this._render(); // midnight
    if (s.promise) { this._follow(); return; }
    if (now - s.triedAt < REFRESH_MS) return;
    // Statistics are written once an hour: nothing to ask while the last full hour is already here
    const last = s.genRows[s.genRows.length - 1];
    const upToDate = !s.error && last && last.start + HOUR_MS >= Math.floor(now / HOUR_MS) * HOUR_MS;
    if (!upToDate) this._load();
  }

  _load() {
    fetchStats(this._store, this._hass);
    this._follow();
  }

  // Render once when the running request ends (it may have been started by another instance)
  _follow() {
    const p = this._store.promise;
    if (!p || p === this._following) return;
    this._following = p;
    p.then(() => {
      if (this._following !== p) return;
      this._following = undefined;
      if (this.isConnected) this._render();
    });
  }

  _tz() { return (this._hass.config && this._hass.config.time_zone) || "America/Fortaleza"; }
  _lang() { return (this._hass.locale && this._hass.locale.language) || "en"; }

  _dayKey(ms) {
    const tz = this._tz();
    if (!this._dayFmt || this._dayFmtTz !== tz) {
      this._dayFmtTz = tz;
      this._dayFmt = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
    }
    const p = {};
    for (const x of this._dayFmt.formatToParts(ms)) p[x.type] = x.value;
    return `${p.year}-${p.month}-${p.day}`;
  }

  // kWh per day, month, year and in total. Cached until new rows arrive or the time zone changes.
  _aggregate() {
    const s = this._store, tz = this._tz();
    if (!s.homeRows) return null;
    if (this._agg && this._agg.rows === s.homeRows && this._agg.tz === tz) return this._agg;
    const a = { rows: s.homeRows, tz, day: new Map(), month: new Map(), year: new Map(), total: { home: 0, gen: 0 }, first: null, hasGen: s.genRows.length > 0 };
    const add = (ms, field, kwh) => {
      const key = this._dayKey(ms);
      for (const period of ["day", "month", "year"]) {
        const k = key.slice(0, KEY_LEN[period]);
        let b = a[period].get(k);
        if (!b) {
          if (field === "gen") continue; // no home data for that period: nothing to subtract from
          a[period].set(k, (b = { home: 0, gen: 0 }));
        }
        b[field] += kwh;
      }
      a.total[field] += kwh;
    };
    for (const r of s.homeRows) {
      if (typeof r.change !== "number") continue;
      if (!a.first) a.first = this._dayKey(r.start);
      add(r.start, "home", r.change);
    }
    for (const r of s.genRows) if (r.mean > 0) add(r.start, "gen", r.mean / 1000);
    this._agg = a;
    return a;
  }

  _tariff() {
    const st = this._hass.states[this._config.tariff];
    const v = st ? parseFloat(st.state) : NaN;
    return v > 0 && isFinite(v) ? v : null;
  }

  // The bars: every calendar slot from the first recorded one (or the window start) to now
  _bars(a, tariff, today) {
    const p = this._period, spec = PERIODS[p], len = KEY_LEN[p];
    const end = today.slice(0, len), first = a.first.slice(0, len);
    let key = shiftKey(end, p, 1 - spec.max);
    if (key < first) key = first;
    const bars = [];
    for (; key <= end; key = shiftKey(key, p, 1)) {
      const b = a[p].get(key);
      const kwh = b ? covered(b) : null;
      bars.push({ key, kwh, gen: b ? b.gen : 0, money: b ? kwh * tariff : null, current: key === end });
    }
    return bars;
  }

  // ------------------------------------------------------------------ formats
  _makeFormats() {
    const make = (o) => {
      try { return new Intl.NumberFormat(this._lang(), o); } catch (e) { return new Intl.NumberFormat("en", o); }
    };
    const cur = (o) => make({ style: "currency", currency: this._config.currency, ...o });
    const digits = (min, max = min) => ({ minimumFractionDigits: min, maximumFractionDigits: max });
    this._f = {
      cents: cur(digits(2)), whole: cur(digits(0)), rate: cur(digits(2, 3)),
      compact: cur({ notation: "compact", ...digits(0, 1) }), kwh: make(digits(0, 1)), kwhSmall: make(digits(0, 2)),
    };
  }
  // It is an estimate: cents say nothing from a thousand up
  _money(v) { return (v >= 999.995 ? this._f.whole : this._f.cents).format(v); }
  _kwh(v) { return `${(v < 10 ? this._f.kwhSmall : this._f.kwh).format(v)}\u00a0kWh`; }

  // ------------------------------------------------------------------ layout
  _width() { return this.offsetWidth || (this.parentElement && this.parentElement.offsetWidth) || 390; }
  _isWide() { return this._width() >= this._config.wide_breakpoint; }
  _plotWidth() {
    const w = this._width();
    return Math.max(160, (this._isWide() ? w - 48 - 300 - 40 : w - 32) - 56);
  }
  _labelStep(slots) { return Math.max(1, Math.ceil(PERIODS[this._period].labelPx / (this._plotWidth() / slots))); }
  _layoutKey() { return `${this._isWide()}|${this._slots ? this._labelStep(this._slots) : 0}`; }

  // ------------------------------------------------------------------ render
  _render() {
    if (!this._config || !this._hass || !this.shadowRoot) return;
    const focused = this.shadowRoot.activeElement && this.shadowRoot.activeElement.dataset.focus;
    const today = this._dayKey(Date.now());
    this._renderedDay = today;
    this._slots = 0;
    const s = this._store, tariff = this._tariff(), a = this._aggregate();
    const hasData = !!(a && a.first);

    let main, busy = false;
    if (!tariff) main = this._setTariff(hasData ? a : null);
    else if (hasData) main = this._summary(a, tariff, today) + this._chart(a, tariff, today);
    else if (a) main = this._message("No energy history yet", "The first figure appears about an hour after recording starts.");
    else if (s.error && !s.promise) main = this._message("Could not load the energy history", "Home Assistant did not answer the request.", "Try again");
    else { main = this._skeleton(); busy = true; }

    const wide = this._isWide();
    this._layout = this._layoutKey();
    this.shadowRoot.innerHTML = `
      <style>${STYLE}</style>
      <ha-card>
        <div class="card${wide ? " wide" : ""}${tariff && (hasData || busy) ? " split" : ""}" aria-busy="${busy}">
          ${main}
          ${tariff ? this._footer(tariff, a) : ""}
        </div>
      </ha-card>`;
    this._bind();
    if (focused) {
      const el = this.shadowRoot.querySelector(`[data-focus="${CSS.escape(focused)}"]`);
      if (el) el.focus({ preventScroll: true });
    }
  }

  _summary(a, tariff, today) {
    const stat = (label, b) => `
      <div class="stat">
        <dt>${label}</dt>
        <dd>${b ? esc(this._money(covered(b) * tariff)) : `<span class="none">No data yet</span>`}</dd>
      </div>`;
    return `
      <section class="sum">
        <h2>Estimated savings</h2>
        <div class="hero">${esc(this._money(covered(a.total) * tariff))}</div>
        <div class="since">since ${DATE.long.format(keyDate(a.first))}</div>
        <dl class="stats">
          ${stat("Today", a.day.get(today))}
          ${stat("This month", a.month.get(today.slice(0, 7)))}
        </dl>
      </section>`;
  }

  _chart(a, tariff, today) {
    // Years only appear once the 12 month bars no longer cover the whole history
    const older = a.first.slice(0, 7) < shiftKey(today.slice(0, 7), "month", 1 - PERIODS.month.max);
    const periods = older ? ["day", "month", "year"] : ["day", "month"];
    if (!periods.includes(this._period)) this._period = "month";
    const spec = PERIODS[this._period];
    const bars = this._bars(a, tariff, today);
    if (!bars.some((b) => b.key === this._selected)) this._selected = null;
    this._barList = bars;
    const slots = Math.max(bars.length, spec.min);
    this._slots = slots;
    const step = this._labelStep(slots);
    const scale = niceScale(Math.max(...bars.map((b) => b.money || 0)));
    const f = scale.top >= 10000 ? this._f.compact : Number.isInteger(scale.step) ? this._f.whole : this._f.cents;
    const ticks = scale.ticks.map((t) => ({ pos: (t / scale.top) * 100, text: esc(f.format(t)) }));
    const longest = ticks.reduce((m, t) => (t.text.length > m.length ? t.text : m), "");
    const sel = this._selectedIndex();
    const seg = periods.map((p) => `
      <button type="button" data-period="${p}" data-focus="period-${p}" aria-pressed="${p === this._period}"><span>${PERIODS[p].label}</span></button>`).join("");
    const cols = bars.map((b, i) => {
      const h = b.money ? `max(2px, ${((b.money / scale.top) * 100).toFixed(2)}%)` : "0";
      // A label wider than its slot would stick out on the right: the last one ends at the edge
      const last = i === slots - 1 && step > 1 ? " end" : "";
      const label = (bars.length - 1 - i) % step === 0 ? `<span class="x${last}">${DATE.axis[this._period].format(keyDate(b.key))}</span>` : "";
      return `<button type="button" class="col" data-i="${i}" data-focus="bar-${b.key}" tabindex="${i === sel ? 0 : -1}" aria-pressed="${i === sel}"
        aria-label="${esc(this._describe(b).join(", "))}"><span class="bar" style="height:${h}"></span>${label}</button>`;
    }).join("");
    return `
      <section class="chart" aria-label="Savings over time">
        <div class="chead">
          <div class="readout">${this._readout(bars[sel])}</div>
          <div class="seg" role="group" aria-label="Show savings by">${seg}</div>
        </div>
        <div class="plot${slots > 20 ? " dense" : ""}">
          <div class="yaxis" aria-hidden="true"><span class="sizer">${longest}</span>${ticks.map((t) => `<span class="y" style="bottom:${t.pos}%">${t.text}</span>`).join("")}</div>
          <div class="area">
            ${ticks.map((t) => `<i class="grid${t.pos ? "" : " base"}" style="bottom:${t.pos}%"></i>`).join("")}
            <div class="cols${this._picked ? " picked" : ""}" role="group" aria-label="Savings by ${spec.noun}, use the arrow keys" style="grid-template-columns:repeat(${slots},minmax(0,1fr))">${cols}</div>
          </div>
        </div>
      </section>`;
  }

  _selectedIndex() {
    const i = this._barList.findIndex((b) => b.key === this._selected);
    return i < 0 ? this._barList.length - 1 : i;
  }

  // [period, amount, energy]
  _describe(b) {
    const name = b.current ? `${PERIODS[this._period].now} so far` : DATE.full[this._period].format(keyDate(b.key)).replace(",", "");
    if (b.money === null) return [name, b.current ? "No data yet" : "No data", b.current ? "Updated once an hour" : "Nothing recorded"];
    const gen = b.gen >= 0.005 ? `, generator ${this._kwh(b.gen)} not counted` : "";
    return [name, this._money(b.money), `${this._kwh(b.kwh)} from solar${gen}`];
  }

  _readout(b) {
    const [name, money, energy] = this._describe(b);
    return `<div class="rname">${esc(name)}</div><div class="rmoney">${esc(money)}</div><div class="renergy">${esc(energy)}</div>`;
  }

  _footer(tariff, a) {
    const s = this._store;
    const notes = [];
    if (a && a.first && !a.hasGen) notes.push("No generator history was found, so nothing was subtracted.");
    const stale = s.error && !s.promise && a
      ? `<div class="stale"><span>Could not update. These figures may be out of date.</span><button type="button" class="btn" data-retry data-focus="retry">Try again</button></div>` : "";
    return `
      <section class="foot">
        ${stale}
        <button type="button" class="tariff" data-tariff data-focus="tariff">
          <span class="tl">Electricity tariff<small>Applied to the whole history</small></span>
          <span class="tv">${esc(this._f.rate.format(tariff))}<small>/kWh</small></span>
          <ha-icon icon="mdi:pencil" aria-hidden="true"></ha-icon>
          <span class="sr">Edit</span>
        </button>
        <p class="note">Estimate: home energy minus generator energy, ×\u00a0tariff.${notes.map((n) => ` ${n}`).join("")}</p>
      </section>`;
  }

  _setTariff(a) {
    const id = this._config.tariff;
    const exists = !!this._hass.states[id];
    const known = a ? `<p>${esc(this._kwh(covered(a.total)))} of solar energy used since ${DATE.long.format(keyDate(a.first))} is already recorded.</p>` : "";
    return `
      <section class="msg">
        <h2>Estimated savings</h2>
        <div class="mtitle">Set the tariff</div>
        <p>${exists ? "Enter the price of one kWh from an electricity bill to see how much solar has saved."
    : `The tariff helper ${esc(id)} was not found in Home Assistant.`}</p>
        ${known}
        ${exists ? `<button type="button" class="btn" data-tariff data-focus="tariff">Set the tariff</button>` : ""}
      </section>`;
  }

  _message(title, text, retry) {
    return `
      <section class="msg" role="status">
        <h2>Estimated savings</h2>
        <div class="mtitle">${title}</div>
        <p>${text}</p>
        ${retry ? `<button type="button" class="btn" data-retry data-focus="retry">${retry}</button>` : ""}
      </section>`;
  }

  _skeleton() {
    return `
      <section class="sum">
        <h2>Estimated savings</h2>
        <div class="hero"><i class="sk" style="width:190px"></i></div>
        <div class="since" role="status">Loading the energy history</div>
        <dl class="stats">
          <div class="stat"><dt>Today</dt><dd><i class="sk" style="width:80px"></i></dd></div>
          <div class="stat"><dt>This month</dt><dd><i class="sk" style="width:80px"></i></dd></div>
        </dl>
      </section>
      <section class="chart"><div class="sk block"></div></section>`;
  }

  // ------------------------------------------------------------------ interaction
  _bind() {
    const root = this.shadowRoot;
    root.querySelectorAll("[data-tariff]").forEach((el) => el.addEventListener("click", () => {
      const ev = new Event("hass-more-info", { bubbles: true, composed: true });
      ev.detail = { entityId: this._config.tariff };
      this.dispatchEvent(ev);
    }));
    root.querySelectorAll("[data-retry]").forEach((el) => el.addEventListener("click", () => {
      this._load();
      this._render();
    }));
    root.querySelectorAll("[data-period]").forEach((el) => el.addEventListener("click", () => {
      this._period = el.dataset.period;
      this._selected = null;
      this._picked = false;
      this._render();
    }));
    const cols = root.querySelector(".cols");
    if (!cols) return;
    // Bars are thin on a phone: the whole column height reacts, and a finger can slide across.
    // The nearest bar is found from x, so the empty slots after the last bar select it too.
    const pick = (e) => {
      const r = cols.getBoundingClientRect();
      this._select(Math.floor(((e.clientX - r.left) / r.width) * this._slots));
    };
    cols.addEventListener("pointermove", (e) => { if (e.pointerType === "mouse" || e.buttons) pick(e); });
    cols.addEventListener("click", (e) => { if (e.detail) pick(e); }); // detail 0: keyboard or screen reader
    cols.addEventListener("focusin", (e) => { if (e.target.dataset.i && e.target.matches(":focus-visible")) this._select(+e.target.dataset.i); });
    cols.querySelectorAll(".col").forEach((el) => el.addEventListener("click", (e) => { if (!e.detail) this._select(+el.dataset.i); }));
    cols.addEventListener("keydown", (e) => {
      const i = this._selectedIndex();
      const to = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: this._barList.length - 1 }[e.key];
      if (to === undefined) return;
      e.preventDefault();
      this._select(to);
      cols.querySelector(`[data-i="${this._selectedIndex()}"]`).focus();
    });
  }

  // In place, without a render: focus and an ongoing drag are kept
  _select(i) {
    const n = Math.min(this._barList.length - 1, Math.max(0, i));
    if (this._picked && n === this._selectedIndex()) return;
    this._picked = true;
    this.shadowRoot.querySelector(".cols").classList.add("picked");
    // The latest bar stays "the latest" when a new day starts
    this._selected = n === this._barList.length - 1 ? null : this._barList[n].key;
    this.shadowRoot.querySelectorAll(".col").forEach((el, k) => {
      el.setAttribute("aria-pressed", k === n);
      el.tabIndex = k === n ? 0 : -1;
    });
    this.shadowRoot.querySelector(".readout").innerHTML = this._readout(this._barList[n]);
  }
}

// The formula of the card, for one period
const covered = (b) => Math.max(0, b.home - b.gen);

const STYLE = `
  :host { display: block; }
  * { box-sizing: border-box; }
  ha-card { display: block; overflow: hidden; container-type: inline-size; }
  h2, p, dl, dd { margin: 0; }
  button { font: inherit; color: inherit; background: none; border: 0; padding: 0; margin: 0; cursor: pointer; text-align: inherit;
           -webkit-tap-highlight-color: transparent; }
  button:focus-visible { outline: 2px solid var(--primary-color, #03a9f4); outline-offset: 2px; }
  .card { --line: var(--divider-color, rgba(127,127,127,.25)); --ink2: var(--secondary-text-color, #727272);
          padding: 16px 16px 14px; color: var(--primary-text-color); display: flex; flex-direction: column; gap: 20px; }
  .card.wide { padding: 24px; }
  .card.wide.split { display: grid; grid-template-columns: 300px minmax(0, 1fr); grid-template-rows: 1fr auto; column-gap: 40px; }
  .wide.split .chart { grid-column: 2; grid-row: 1 / span 2; }
  .wide.split .foot { grid-column: 1; grid-row: 2; }

  h2 { font-size: 14px; line-height: 20px; font-weight: 500; color: var(--ink2); }
  .hero { font-size: 46px; line-height: 54px; font-weight: 500; letter-spacing: -.02em; white-space: nowrap; margin-top: 2px; }
  .wide .hero { font-size: 52px; line-height: 62px; }
  .since { font-size: 14px; line-height: 20px; color: var(--ink2); }
  .stats { display: grid; grid-template-columns: 1fr 1fr; margin-top: 18px; }
  .stat + .stat { border-left: 1px solid var(--line); padding-left: 16px; }
  dt { font-size: 13px; line-height: 18px; color: var(--ink2); }
  dd { font-size: 20px; line-height: 28px; font-weight: 500; white-space: nowrap; }
  .none { font-size: 14px; font-weight: 400; color: var(--ink2); }

  .chart { display: flex; flex-direction: column; gap: 14px; min-width: 0; }
  /* The energy line runs under the buttons, so a long one does not push the chart down */
  .chead { position: relative; }
  .readout { min-height: 60px; }
  .rname, .rmoney { padding-right: 190px; white-space: nowrap; }
  .rname { font-size: 13px; line-height: 18px; color: var(--ink2); }
  .rmoney { font-size: 16px; line-height: 22px; font-weight: 500; }
  .renergy { font-size: 13px; line-height: 20px; color: var(--ink2); }
  .seg { position: absolute; top: -4px; right: 0; display: flex; }
  .seg button { height: 44px; min-width: 44px; display: flex; align-items: center; border-radius: 8px; }
  .seg span { display: block; padding: 0 11px; font-size: 13px; line-height: 32px; border: 1px solid var(--line); border-right-width: 0; color: var(--ink2); }
  .seg button:first-child span { border-radius: 8px 0 0 8px; }
  .seg button:last-child span { border-radius: 0 8px 8px 0; border-right-width: 1px; }
  @container (max-width: 340px) { .seg span { padding: 0 6px; } }
  .seg [aria-pressed="true"] span { background: color-mix(in srgb, var(--primary-text-color) 12%, transparent); color: var(--primary-text-color); font-weight: 500; }

  .plot { display: flex; gap: 8px; height: 190px; padding: 8px 0 26px; }
  .wide .plot { height: auto; flex: 1 1 auto; min-height: 260px; }
  .yaxis { position: relative; flex: none; font-size: 12px; color: var(--ink2); font-variant-numeric: tabular-nums; }
  .sizer { visibility: hidden; white-space: nowrap; }
  .y { position: absolute; right: 0; transform: translateY(50%); line-height: 16px; white-space: nowrap; }
  .area { position: relative; flex: 1 1 auto; min-width: 0; }
  .grid { position: absolute; left: 0; right: 0; height: 1px; background: var(--line); opacity: .6; }
  .grid.base { opacity: 1; background: color-mix(in srgb, var(--ink2) 60%, transparent); }
  .cols { position: absolute; inset: 0; display: grid; touch-action: pan-y; user-select: none; -webkit-user-select: none; }
  .col { position: relative; height: 100%; display: flex; align-items: flex-end; justify-content: center; border-radius: 4px 4px 0 0; }
  .col[aria-pressed="true"]::before { content: ""; position: absolute; inset: 0 50%; width: min(100%, 36px); transform: translateX(-50%);
                                      border-radius: 4px 4px 0 0; background: color-mix(in srgb, var(--primary-text-color) 8%, transparent); }
  .bar { position: relative; display: block; width: 74%; max-width: 24px; background: ${COLOR}; border-radius: 4px 4px 0 0; }
  .dense .bar { border-radius: 2px 2px 0 0; }
  .picked .col[aria-pressed="false"] .bar { opacity: .45; }
  .x { position: absolute; top: calc(100% + 6px); left: 50%; transform: translateX(-50%); font-size: 12px; line-height: 16px; color: var(--ink2); white-space: nowrap; pointer-events: none; }
  .x.end { left: auto; right: 0; transform: none; }
  .col[aria-pressed="true"] .x { color: var(--primary-text-color); }

  .foot { display: flex; flex-direction: column; }
  .tariff { display: flex; align-items: center; gap: 12px; width: 100%; min-height: 60px; padding: 8px 0; border-top: 1px solid var(--line); border-bottom: 1px solid var(--line); }
  .tl { flex: 1 1 auto; font-size: 14px; line-height: 20px; }
  .tl small { display: block; font-size: 12px; line-height: 16px; color: var(--ink2); }
  .tv { font-size: 16px; font-weight: 500; white-space: nowrap; }
  .tv small { font-size: 13px; font-weight: 400; color: var(--ink2); }
  .tariff ha-icon { --mdc-icon-size: 18px; color: var(--ink2); flex: none; }
  .note { font-size: 12px; line-height: 17px; color: var(--ink2); margin-top: 10px; }
  .stale { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding-bottom: 12px; font-size: 13px; line-height: 18px; }
  .stale .btn { margin: 0; flex: none; }
  .btn { display: inline-flex; align-items: center; min-height: 44px; padding: 0 18px; margin-top: 16px; border-radius: 10px; font-size: 14px; font-weight: 500;
         border: 1px solid color-mix(in srgb, var(--ink2) 70%, transparent); }
  @media (hover: hover) {
    .btn:hover, .tariff:hover { background: color-mix(in srgb, var(--primary-text-color) 5%, transparent); }
  }
  .mtitle { font-size: 20px; line-height: 28px; font-weight: 500; margin: 4px 0 6px; }
  .msg p { font-size: 14px; line-height: 20px; color: var(--ink2); max-width: 46ch; overflow-wrap: anywhere; }
  .msg p + p { margin-top: 6px; }

  .sk { display: inline-block; height: .7em; border-radius: 6px; background: color-mix(in srgb, var(--primary-text-color) 10%, transparent); }
  .sk.block { display: block; height: 264px; opacity: .6; }
  .wide .sk.block { height: 332px; }
  @media (prefers-reduced-motion: no-preference) {
    .sk { animation: pulse 1.6s ease-in-out infinite; }
    @keyframes pulse { 50% { opacity: .45; } }
  }
  @media (forced-colors: active) { .bar { background: CanvasText; } .col[aria-pressed="true"] { outline: 1px solid Highlight; } }
  .sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
`;

if (!customElements.get("beach-savings-card")) {
  customElements.define("beach-savings-card", BeachSavingsCard);
}
window.customCards = window.customCards || [];
window.customCards.push({
  type: "beach-savings-card",
  name: "Beach savings card",
  description: "Estimated money saved by solar: total, today, this month and over time, at the current electricity tariff",
});
