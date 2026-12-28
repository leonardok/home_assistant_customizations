// beach-savings-card v2: what the solar system saved. Plain JS, no HACS. Two cards:
//   custom:beach-savings-card   estimated money saved (v1)
//   custom:beach-green-card     green energy: solar share, generator-free days, CO2 and equivalents (v2)
// They share one statistics store, so the second card makes no extra requests.
//
// ---- beach-savings-card
//   covered kWh = max(0, home energy - generator energy)     for each period shown
//   savings     = covered kWh x tariff
// "What the utility would have charged for the solar energy the house used". The current tariff
// applies to the whole history, so changing it recalculates everything (no new request needed).
//
// Data: long-term statistics. Home = daily `change` (kWh); generator = hourly `mean` (W), floored
// at 0 and summed, because a daily mean x 24 is wrong for days with missing hours.
// Days are grouped and labelled in the server's time zone (hass.config.time_zone).
// Light on the Raspberry Pi: one full load per page load (a daily and an hourly request), shared by
// all instances of both cards; after that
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
//
// ---- beach-green-card
// Whole recording, independent of the tariff. E = covered kWh in total, as in the money card.
// Measured: E / home energy, days without generator, solar energy produced.
// Estimated: E x a factor. The factors:
//   co2_coal, trees  the inverter app's own (coal plant); coal: kg of standard coal per kWh
//   co2_grid         Brazil's grid, official MCTI average for 2025 (mostly hydro: ~20 times less)
//   fuel             small gasoline generator, approximate
//   ev_kwh_per_km    typical electric car, approximate
//
//   type: custom:beach-green-card
//   # all keys are optional
//   home_energy: sensor.home_energy_consumed        # same two as the money card, to share its data
//   generator_power: sensor.generator_port_power
//   solar_energy: sensor.solar_energy_produced      # kWh, total_increasing
//   generator_runtime: sensor.generator_runtime_total   # h, total_increasing
//   co2_coal: 0.997        # kg CO2 per kWh
//   co2_grid: 0.0461       # kg CO2 per kWh
//   coal: 0.4              # kg per kWh
//   trees: 0.055           # trees per kWh
//   fuel: 0.6              # L per kWh
//   ev_kwh_per_km: 0.15
//   wide_breakpoint: 760

const COLOR = "#FF9800"; // solar, same as the Now and Trends views
const GREEN = "#66BB6A"; // equivalents; measured figures keep the colour of their source
const GEN_COLOR = "#9575CD";
const REFRESH_MS = 5 * 60000;
const HOUR_MS = 3600000;
const HISTORY_START = "2020-01-01T00:00:00.000Z"; // before any recording: "everything there is"
const SOLAR_ID = "sensor.solar_energy_produced";
const RUNTIME_ID = "sensor.generator_runtime_total";
const GEN_DAY_HOURS = 0.02; // a day with more running time than this used the generator
const FACTORS = { co2_coal: 0.997, co2_grid: 0.0461, coal: 0.4, trees: 0.055, fuel: 0.6, ev_kwh_per_km: 0.15 };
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
const storeFor = (home, gen, extra = []) => {
  const id = `${home}|${gen}`;
  if (!stores.has(id)) {
    // The green card's default sensors are always in the daily request: whichever card asks first,
    // one request serves both
    stores.set(id, { home, gen, daily: new Set([home, SOLAR_ID, RUNTIME_ID]), asked: null, loaded: null,
      homeRows: null, dailyRows: {}, genRows: [], fetchedAt: 0, triedAt: 0, error: false, promise: null });
  }
  const store = stores.get(id);
  extra.forEach((e) => store.daily.add(e));
  return store;
};
// True when a card needs a sensor that was not in the last request
const incomplete = (store) => !!store.asked && [...store.daily].some((id) => !store.asked.includes(id));

function fetchStats(store, hass) {
  if (store.promise) return store.promise;
  store.triedAt = Date.now();
  const ids = (store.asked = [...store.daily]);
  // Refresh: from the start of the day before the last one, so a late hour is still picked up
  const rows = store.homeRows;
  const all = !rows || !rows.length || ids.some((id) => !store.loaded.includes(id));
  const from = all ? null : rows[Math.max(0, rows.length - 2)].start;
  const start_time = all ? HISTORY_START : new Date(from).toISOString();
  const ask = (statistic_ids, period, type, units) =>
    hass.callWS({ type: "recorder/statistics_during_period", start_time, period, statistic_ids, types: [type], units })
      .then((res) => res || {});
  const merge = (old, fresh = []) => (all ? fresh : (old || []).filter((r) => r.start < from).concat(fresh));
  store.promise = Promise.all([
    ask(ids, "day", "change", { energy: "kWh" }),
    ask([store.gen], "hour", "mean", { power: "W" }),
  ]).then(([daily, hourly]) => {
    for (const id of ids) store.dailyRows[id] = merge(store.dailyRows[id], daily[id]);
    store.homeRows = store.dailyRows[store.home];
    store.genRows = merge(store.genRows, hourly[store.gen]);
    store.loaded = ids;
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

// What both cards share: when to load, when to render, the server's calendar
class BeachStatsCard extends HTMLElement {
  set hass(hass) {
    this._hass = hass;
    if (!this._config) return;
    // Colours come from CSS variables, so a theme change needs no render
    const key = [this._stateKey(), this._lang(), this._tz()].join("|");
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

  getGridOptions() { return { columns: "full", rows: "auto", min_columns: 6 }; }
  static getStubConfig() { return {}; }

  // ------------------------------------------------------------------ data
  _tick() {
    if (!this._hass || !this._config || !this.isConnected || document.visibilityState === "hidden") return;
    const s = this._store, now = Date.now();
    if (this._renderedDay && this._renderedDay !== this._dayKey(now)) this._render(); // midnight
    if (s.promise) { this._follow(); return; }
    if (incomplete(s)) { this._load(); return; }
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
      if (!this.isConnected) return;
      this._render();
      if (this._store.promise || incomplete(this._store)) this._tick();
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

  // ------------------------------------------------------------------ states and layout
  _width() { return this.offsetWidth || (this.parentElement && this.parentElement.offsetWidth) || 390; }
  _isWide() { return this._width() >= this._config.wide_breakpoint; }

  _message(title, text, retry) {
    return `
      <section class="msg" role="status">
        <h2>${this._title}</h2>
        <div class="mtitle">${title}</div>
        <p>${text}</p>
        ${retry ? `<button type="button" class="btn" data-retry data-focus="retry">${retry}</button>` : ""}
      </section>`;
  }
  // Instead of the figures: nothing recorded, or nothing loaded
  _problem(a) {
    if (a) return this._message("No energy history yet", "The first figure appears about an hour after recording starts.");
    if (this._store.error && !this._store.promise) return this._message("Could not load the energy history", "Home Assistant did not answer the request.", "Try again");
    return null;
  }
  _bindRetry() {
    this.shadowRoot.querySelectorAll("[data-retry]").forEach((el) => el.addEventListener("click", () => {
      this._load();
      this._render();
    }));
  }
  _refocus(focused) {
    const el = focused && this.shadowRoot.querySelector(`[data-focus="${CSS.escape(focused)}"]`);
    if (el) el.focus({ preventScroll: true });
  }
  _numberFormat(o) {
    try { return new Intl.NumberFormat(this._lang(), o); } catch (e) { return new Intl.NumberFormat("en", o); }
  }
}

class BeachSavingsCard extends BeachStatsCard {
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

  getCardSize() { return 9; }
  get _title() { return "Estimated savings"; }

  // ------------------------------------------------------------------ data
  _stateKey() {
    const st = this._hass.states[this._config.tariff];
    return st ? st.state : "missing";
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
    const make = (o) => this._numberFormat(o);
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
    const tariff = this._tariff(), a = this._aggregate();
    const hasData = !!(a && a.first);

    let main, busy = false;
    if (!tariff) main = this._setTariff(hasData ? a : null);
    else if (hasData) main = this._summary(a, tariff, today) + this._chart(a, tariff, today);
    else {
      main = this._problem(a);
      if (!main) { main = this._skeleton(); busy = true; }
    }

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
    this._refocus(focused);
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
    this._bindRetry();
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

// ------------------------------------------------------------------ green energy card
class BeachGreenCard extends BeachStatsCard {
  setConfig(config) {
    this._config = {
      home_energy: "sensor.home_energy_consumed",
      generator_power: "sensor.generator_port_power",
      solar_energy: SOLAR_ID,
      generator_runtime: RUNTIME_ID,
      wide_breakpoint: 760,
      ...FACTORS,
      ...config,
    };
    const c = this._config;
    for (const k of ["home_energy", "generator_power", "solar_energy", "generator_runtime"]) {
      if (typeof c[k] !== "string" || !c[k].includes(".")) throw new Error(`beach-green-card: '${k}' must be an entity id`);
    }
    for (const k of Object.keys(FACTORS)) {
      if (typeof c[k] !== "number" || !(c[k] > 0) || !isFinite(c[k])) throw new Error(`beach-green-card: '${k}' must be a number above 0`);
    }
    if (!this.shadowRoot) this.attachShadow({ mode: "open" });
    this._store = storeFor(c.home_energy, c.generator_power, [c.solar_energy, c.generator_runtime]);
    this._last = undefined;
    this._agg = undefined;
    if (this._hass) this.hass = this._hass;
  }

  getCardSize() { return 8; }
  get _title() { return "Green energy"; }
  _stateKey() { return ""; } // no live state is shown
  _layoutKey() { return String(this._isWide()); }

  _makeFormats() {
    this._f = [0, 1, 2].map((d) => this._numberFormat({ maximumFractionDigits: d }));
    this._f.factor = this._numberFormat({ maximumFractionDigits: 4 });
    this._f.rough = this._numberFormat({ maximumSignificantDigits: 2 });
  }

  // ------------------------------------------------------------------ data
  _figures(a) {
    const s = this._store, c = this._config;
    const rows = (id) => (s.dailyRows[id] || []).filter((r) => typeof r.change === "number");
    const e = covered(a.total);
    const solar = rows(c.solar_energy), runtime = rows(c.generator_runtime);
    // A day without a runtime row counts as a day without generator (that sensor started later)
    const hours = new Map();
    for (const r of runtime) {
      const k = this._dayKey(r.start);
      hours.set(k, (hours.get(k) || 0) + r.change);
    }
    const days = [...a.day.keys()];
    return {
      e,
      share: a.total.home > 0 ? e / a.total.home : null,
      solar: solar.length ? Math.max(0, solar.reduce((t, r) => t + r.change, 0)) : null,
      days: days.length,
      free: runtime.length ? days.filter((k) => !(hours.get(k) > GEN_DAY_HOURS)).length : null,
    };
  }

  // ------------------------------------------------------------------ formats: [number, unit]
  _amount(v) { return this._f[v < 10 ? 2 : v < 100 ? 1 : 0].format(v); }
  _mass(kg) { return kg >= 999.5 ? [this._amount(kg / 1000), "t"] : [this._f[kg < 99.95 ? 1 : 0].format(kg), "kg"]; }
  _percent(x) {
    const p = x * 100;
    // Never "100 %" when the generator did supply something
    return this._f[1].format(p < 100 && p >= 99 ? Math.min(99.9, Math.floor(p * 10) / 10) : p < 10 ? p : Math.round(p));
  }

  // ------------------------------------------------------------------ render
  _render() {
    if (!this._config || !this._hass || !this.shadowRoot) return;
    const focused = this.shadowRoot.activeElement && this.shadowRoot.activeElement.dataset.focus;
    this._renderedDay = this._dayKey(Date.now());
    const a = this._aggregate();
    const hasData = !!(a && a.first);
    let main = hasData ? this._content(a) : this._problem(a), busy = false;
    if (!main) { main = this._skeleton(); busy = true; }
    this._layout = this._layoutKey();
    this.shadowRoot.innerHTML = `
      <style>${STYLE}${GREEN_STYLE}</style>
      <ha-card>
        <div class="card green${this._isWide() ? " wide" : ""}${hasData || busy ? " split" : ""}" aria-busy="${busy}">${main}</div>
      </ha-card>`;
    this._bindRetry();
    this._refocus(focused);
  }

  _tile(icon, color, label, value, sub = "") {
    const [n, unit] = value || [];
    return `
      <div class="tile">
        <span class="disc" style="--tint:${color}"><ha-icon icon="${icon}" aria-hidden="true"></ha-icon></span>
        <dt>${label}</dt>
        <dd>${value ? `${esc(n)}${unit ? `<small>\u00a0${unit}</small>` : ""}` : `—<small class="none">\u00a0no data</small>`}</dd>
        ${sub ? `<dd class="tsub">${sub}</dd>` : ""}
      </div>`;
  }

  _content(a) {
    const c = this._config, f = this._figures(a), s = this._store;
    const rough = (v) => `≈\u00a0${this._f.rough.format(v)}`;
    const ratio = c.co2_coal / c.co2_grid;
    const top = Math.max(c.co2_coal, c.co2_grid);
    const co2 = (label, factor) => {
      const [n, unit] = this._mass(f.e * factor);
      return `
        <div class="crow">
          <dt>${label}</dt><dd>${esc(n)}<small>\u00a0${unit}</small></dd>
          <i class="meter" aria-hidden="true"><b style="width:${f.e > 0 ? ((factor / top) * 100).toFixed(2) : 0}%"></b></i>
        </div>`;
    };
    const num = (v) => esc(this._f.factor.format(v));
    return `
      <section class="sum">
        <h2>${this._title}</h2>
        <div class="hero">${f.share === null ? "—" : `${esc(this._percent(f.share))}<small>%</small>`}</div>
        <div class="lead">${f.share === null ? "No home energy used yet" : "of home energy came from solar"}</div>
        <div class="since">measured since ${DATE.long.format(keyDate(a.first))}</div>
        <dl class="tiles">
          ${this._tile("mdi:engine-off", GEN_COLOR, "Days without generator", f.free === null ? null : [`${this._f[0].format(f.free)} of ${this._f[0].format(f.days)}`, ""])}
          ${this._tile("mdi:solar-power-variant", COLOR, "Solar energy produced", f.solar === null ? null : [this._amount(f.solar), "kWh"])}
        </dl>
      </section>
      <section class="est">
        <h3>Estimated equivalents</h3>
        <p class="basis">of the ${esc(this._amount(f.e))}\u00a0kWh of solar energy the house used</p>
        <div class="co2">
          <span class="disc" style="--tint:${GREEN}"><ha-icon icon="mdi:molecule-co2" aria-hidden="true"></ha-icon></span>
          <div class="cbody">
            <h4>CO₂ avoided</h4>
            <dl>${co2("Compared with a coal plant", c.co2_coal)}${co2("Compared with Brazil’s grid", c.co2_grid)}</dl>
            ${ratio >= 2 ? `<p>Brazil’s grid is mostly hydro and emits about ${esc(this._f.rough.format(ratio))} times less CO₂ than coal.</p>` : ""}
          </div>
        </div>
        <dl class="tiles four">
          ${this._tile("mdi:factory", GREEN, "Coal not burned", this._mass(f.e * c.coal), "compared with a coal plant")}
          ${this._tile("mdi:pine-tree", GREEN, "Equivalent trees", [this._f[f.e * c.trees < 10 ? 1 : 0].format(f.e * c.trees), "trees"], "compared with a coal plant")}
          ${this._tile("mdi:gas-station", GREEN, "Gasoline not burned", [rough(f.e * c.fuel), "L"], "if the generator had supplied it")}
          ${this._tile("mdi:car-electric", GREEN, "Electric car distance", [rough(f.e / c.ev_kwh_per_km), "km"], "on the same energy")}
        </dl>
        <p class="note">Assumed per kWh: ${num(c.co2_coal)}\u00a0kg CO₂ from coal, ${num(c.co2_grid)}\u00a0kg from Brazil’s grid${c.co2_grid === FACTORS.co2_grid ? " (2025 average)" : ""}, ${num(c.fuel)}\u00a0L of gasoline. Car: ${num(c.ev_kwh_per_km)}\u00a0kWh/km.</p>
        ${s.error && !s.promise ? `<p class="note">Could not update. These figures may be out of date.</p>` : ""}
      </section>`;
  }

  _skeleton() {
    return `
      <section class="sum">
        <h2>${this._title}</h2>
        <div class="hero"><i class="sk" style="width:130px"></i></div>
        <div class="since" role="status">Loading the energy history</div>
      </section>
      <section class="est"><div class="sk block"></div></section>`;
  }
}

// The formula of both cards, for one period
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

const GREEN_STYLE = `
  h3 { margin: 0; font-size: 16px; line-height: 22px; font-weight: 500; }
  h4 { margin: 0; font-size: 14px; line-height: 20px; font-weight: 500; }
  dd small { font-size: 14px; font-weight: 400; color: var(--ink2); }
  .hero small { font-size: .6em; line-height: 1; font-weight: 500; margin-left: .08em; }
  .lead { font-size: 16px; line-height: 22px; }
  .tiles { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 20px 16px; margin-top: 20px; }
  .tile dt { margin-top: 8px; }
  .tile dd { white-space: normal; }
  .disc { display: flex; align-items: center; justify-content: center; flex: none; width: 44px; height: 44px; border-radius: 50%;
          background: color-mix(in srgb, var(--tint) 16%, transparent); }
  /* Towards the text colour, so the icon is legible on a white and on a dark card */
  .disc ha-icon { --mdc-icon-size: 24px; color: color-mix(in srgb, var(--tint) 78%, var(--primary-text-color)); }
  .tsub { font-size: 12px; line-height: 16px; font-weight: 400; color: var(--ink2); white-space: normal; text-wrap: balance; }

  .est { border-top: 1px solid var(--line); padding-top: 18px; min-width: 0; }
  .basis { font-size: 13px; line-height: 18px; color: var(--ink2); }
  .co2 { display: flex; gap: 14px; margin-top: 16px; }
  .cbody { flex: 1 1 auto; min-width: 0; }
  .crow { display: grid; grid-template-columns: 1fr auto; align-items: baseline; column-gap: 12px; margin-top: 6px; }
  .meter { grid-column: 1 / -1; height: 6px; border-radius: 3px; background: color-mix(in srgb, var(--primary-text-color) 8%, transparent); }
  .meter b { display: block; height: 100%; min-width: 0; border-radius: 3px; background: ${GREEN}; }
  .cbody p { margin-top: 10px; font-size: 13px; line-height: 18px; color: var(--ink2); }
  .est .note { margin-top: 18px; text-wrap: pretty; }
  .wide .est { border-top: 0; padding-top: 0; }
  .card.green.wide.split { grid-template-rows: auto; }
  @container (min-width: 1000px) { .wide .tiles.four { grid-template-columns: repeat(4, minmax(0, 1fr)); } }
  @media (forced-colors: active) { .meter b { background: CanvasText; } }
`;

if (!customElements.get("beach-green-card")) {
  customElements.define("beach-green-card", BeachGreenCard);
}
if (!customElements.get("beach-savings-card")) {
  customElements.define("beach-savings-card", BeachSavingsCard);
}
window.customCards = window.customCards || [];
window.customCards.push({
  type: "beach-savings-card",
  name: "Beach savings card",
  description: "Estimated money saved by solar: total, today, this month and over time, at the current electricity tariff",
});
window.customCards.push({
  type: "beach-green-card",
  name: "Beach green energy card",
  description: "Solar share of home energy, days without generator, solar produced, CO2 avoided and other equivalents",
});
