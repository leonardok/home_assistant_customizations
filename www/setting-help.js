// setting-help v1: explains each inverter setting inside its more-info dialog (the page that opens
// when you tap a row of the Settings view), above "History". Plain JS, no HACS.
//
// Home Assistant has no option for this, so the script adds a block to the dialog element
// (ha-more-info-info) after each render. If an update changes that element, only the explanation
// disappears: the dialog and its controls keep working.
//
// Install / update: python3 tools/ha_setup_setting_help.py (no restart needed).
// The texts come from the inverter manual (LCD programs, pp. 24-27 and 32-33). `options` follow the
// order of the input_select options, or [On, Off] for an input_boolean.

const GEN_PORT = "“Utility” is the inverter's AC input. Not confirmed yet: whether this also applies to a generator on the GEN port.";
const SBU_ONLY = "Only used when Output priority is SBU. Keep the order: cut-off < back to utility < back to battery.";

const HELP = {
  "input_select.inverter_output_priority_new": {
    about: "Which source powers the house first.",
    options: [
      "Utility powers the house. Solar and battery take over only when it is off.",
      "Solar powers the house and utility adds what is missing. The battery is used only when utility is off.",
      "Solar powers the house and the battery adds what is missing. Utility takes over only when the battery falls to the “Back to utility” level.",
    ],
    note: GEN_PORT,
  },
  "input_select.inverter_charge_priority_new": {
    about: "What may charge the battery while the house runs on utility. When it runs on battery, only solar charges.",
    options: [
      "Solar charges the battery. Utility charges it only when there is no solar.",
      "Solar and utility charge the battery at the same time. The fastest option.",
      "Only solar charges the battery, even with utility on.",
    ],
    note: GEN_PORT,
  },
  "input_number.inverter_max_charge_current_new": {
    about: "The most current that can go into the battery, adding solar and utility. Higher charges faster: each 10 A is about 500 W. Stay within the limit of the battery.",
  },
  "input_number.inverter_max_ac_charge_current_new": {
    about: "The part of the charge current that may come from utility. Higher charges faster, but loads the generator more. The total still respects “Max charge current”.",
    note: GEN_PORT,
  },
  "input_boolean.inverter_generator_charging_new": {
    about: "Whether a generator on the GEN port can charge the battery.",
    options: ["The generator can charge the battery.", "The generator does not charge the battery."],
  },
  "input_number.inverter_generator_max_power_new": {
    about: "The most power used from a generator on the GEN port to charge the battery. Keep it below what the generator can deliver.",
    note: "Not confirmed yet: whether the limit also counts the power the generator sends to the house.",
  },
  "input_number.inverter_cut_off_soc_new": {
    about: "The lowest battery level. Here the battery stops powering the house, to protect itself. With no other source, the inverter turns off. With solar only, the battery charges but the house has no power.",
    note: "Keep the order: cut-off < back to utility < back to battery.",
  },
  "input_number.inverter_back_to_utility_soc_new": {
    about: "When the battery falls to this level, the house switches from battery to utility.",
    note: SBU_ONLY,
  },
  "input_number.inverter_back_to_battery_soc_new": {
    about: "When the battery charges back up to this level, the house switches from utility to battery again.",
    note: SBU_ONLY,
  },
  "input_boolean.inverter_buzzer_new": {
    about: "The beeps of the inverter.",
    options: ["The inverter can beep, for example for an alarm.", "The inverter never beeps, not even for an alarm."],
  },
  "input_boolean.inverter_overload_restart_new": {
    about: "What happens after the inverter stops because the house used too much power.",
    options: ["It restarts by itself.", "It does not restart by itself."],
  },
  "input_boolean.inverter_over_temperature_restart_new": {
    about: "What happens after the inverter stops because it got too hot.",
    options: ["It restarts by itself.", "It does not restart by itself."],
  },
  "input_boolean.inverter_lcd_backlight_new": {
    about: "The light of the inverter's screen.",
    options: ["Always on.", "Turns off after 60 seconds without pressing a button."],
  },
  "input_boolean.inverter_overload_to_bypass_new": {
    about: "What happens if the house uses too much power while running on battery.",
    options: ["The house switches to utility.", "The house does not switch to utility."],
  },
  // Solar panels: saved at once and never sent to the inverter
  "input_number.solar_panel_tilt": {
    about: "How much the panels lean. 0° is flat, 90° is vertical. Only used for the solar forecast.",
    local: true,
  },
  "input_number.solar_panel_azimuth": {
    about: "The direction the panels face: 0° north, 90° east, 180° south, 270° west. Only used for the solar forecast.",
    local: true,
  },
};

const STYLE = `
  :host { display: block; margin-bottom: 24px; color: var(--primary-text-color); font-size: 14px; line-height: 1.45; }
  :host(:last-child) { margin: 24px 0 0; }
  p { margin: 0 0 12px; }
  ul { list-style: none; margin: 0 0 12px; padding: 0; }
  li { padding: 8px 12px; border-left: 3px solid var(--divider-color); }
  li + li { margin-top: 4px; }
  li.current { border-left-color: var(--primary-color); }
  b { display: block; font-weight: 500; }
  .muted { color: var(--secondary-text-color); }
  p:last-child { margin-bottom: 0; }
`;

class SettingHelp extends HTMLElement {
  set stateObj(stateObj) {
    const help = HELP[stateObj.entity_id];
    const isSwitch = stateObj.entity_id.startsWith("input_boolean.");
    const labels = isSwitch ? ["On", "Off"] : stateObj.attributes.options || [];
    const current = isSwitch ? ["on", "off"].indexOf(stateObj.state) : labels.indexOf(stateObj.state);
    const key = JSON.stringify([stateObj.entity_id, labels, current]);
    if (key === this._key) return;
    this._key = key;

    const add = (parent, tag, text, className) => {
      const el = document.createElement(tag);
      if (text) el.textContent = text;
      if (className) el.className = className;
      return parent.appendChild(el);
    };
    const root = this.shadowRoot || this.attachShadow({ mode: "open" });
    root.replaceChildren();
    add(root, "style", STYLE);
    add(root, "p", help.about);
    if (help.options) {
      const list = add(root, "ul");
      help.options.forEach((text, i) => {
        const item = add(list, "li", "", i === current ? "current" : "");
        add(item, "b", labels[i]);
        add(item, "span", text, "muted");
      });
    }
    if (help.note) add(root, "p", help.note, "muted");
    if (!help.local) add(root, "p", "The inverter changes only after “Save to inverter”.", "muted");
  }
}

function showHelp(info) {
  const content = info.shadowRoot.querySelector(".content");
  const old = info.shadowRoot.querySelector("setting-help");
  const stateObj = info.hass?.states[info.entityId];
  if (!content || !stateObj || !Object.hasOwn(HELP, info.entityId)) {
    old?.remove();
    return;
  }
  const el = old || document.createElement("setting-help");
  el.stateObj = stateObj;
  // Switches have no History on this page (it is behind the chart icon): there it goes last.
  const history = content.querySelector("ha-more-info-history");
  if (history) {
    if (el.nextElementSibling !== history) history.before(el);
  } else if (content.lastElementChild !== el) {
    content.append(el);
  }
}

if (!customElements.get("setting-help")) {
  customElements.define("setting-help", SettingHelp);
  customElements.whenDefined("ha-more-info-info").then(() => {
    const proto = customElements.get("ha-more-info-info").prototype;
    const updated = proto.updated;
    proto.updated = function (changed) {
      updated?.call(this, changed);
      try {
        showHelp(this);
      } catch (err) {
        console.warn("setting-help:", err);
      }
    };
  });
}
