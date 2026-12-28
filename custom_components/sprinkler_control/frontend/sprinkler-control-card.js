/*
 * Sprinkler Control cards (served by the sprinkler_control integration)
 *
 * Zone button — looks like a tile card; tap to water, tap again to stop, hold for more info:
 *   type: custom:sprinkler-control-card
 *   entity: valve.sprinkler_zone_1     # the zone's valve (or switch)
 *   name: Front Lawn                   # optional, else the zone name
 *   icon: mdi:sprinkler                # optional
 *   vertical: true                     # default true (icon above the name, like a vertical tile)
 *   hide_state: false                  # true = no status line ("Watering · 7 min left")
 *
 * Settings for every zone, schedule and rain rule (like the climate settings card):
 *   type: custom:sprinkler-control-settings-card
 *   display: tile                      # tile = button + popup (default), full = everything in the card
 *   title: Sprinklers                  # optional
 *   look: dusk                         # optional: charcoal and gold like the Dusk Dashboard card
 *
 * The same settings are under Settings → Devices & services → Sprinkler Control → Configure.
 */

const VERSION = "0.5.1";
const DOMAIN = "sprinkler_control";
const DAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
const Base = typeof HTMLElement !== "undefined" ? HTMLElement : class {};

/* ------------------------------------------------------------------ */
/* Pure helpers (exported for tests)                                  */
/* ------------------------------------------------------------------ */

export function fmtDuration(secs) {
  secs = Math.max(0, Math.round(secs));
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  if (h) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${m}:${String(s).padStart(2, "0")}`;
}

/** Earliest next start among the schedules that water this zone. */
export function nextForZone(programs, next, zoneId) {
  let best = null;
  for (const p of programs || []) {
    if (!p.enabled || !(p.zones || []).some((s) => s.zone === zoneId && Number(s.minutes) > 0)) continue;
    const iso = next?.[p.id];
    if (iso && (!best || iso < best.iso)) best = { iso, program: p };
  }
  return best;
}

/** The clock of the house: a Date whose hours and day are those at Home Assistant's place, wherever the browser is. */
let houseZone;
export const setHouseZone = (hass) => { houseZone = hass?.config?.time_zone || houseZone; };
export function houseTime(t = Date.now(), zone = houseZone) {
  const d = new Date(t);
  if (!zone || Number.isNaN(+d)) return d;
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }).formatToParts(d).map((x) => [x.type, Number(x.value)]));
    return new Date(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  } catch {
    return d; // a browser that doesn't know the zone
  }
}

export function fmtNext(iso, at = new Date()) {
  const d = houseTime(iso);
  const now = houseTime(at);
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const day0 = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diff = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - day0) / 86400000);
  if (diff === 0) return `Today ${time}`;
  if (diff === 1) return `Tomorrow ${time}`;
  if (diff < 7) return `${d.toLocaleDateString([], { weekday: "short" })} ${time}`;
  return `${d.toLocaleDateString([], { month: "short", day: "numeric" })} ${time}`;
}

/**
 * What a zone is doing.
 * kind: running | queued | external | unavailable | idle
 */
export function zoneStatus(data, zoneId, valveState, nowSec) {
  const st = data?.state || {};
  if (valveState === "unavailable" || valveState == null) return { kind: "unavailable", text: "Unavailable", progress: 0 };
  const cur = st.current;
  if (cur && cur.zone === zoneId) {
    const left = Math.max(0, cur.ends - nowSec);
    return { kind: "running", text: `Watering · ${fmtDuration(left)} left`, progress: 1 - left / (cur.seconds || 1), left };
  }
  const qi = (st.queue || []).findIndex((q) => q.zone === zoneId);
  if (qi >= 0) return { kind: "queued", text: qi === 0 && !cur ? "Starting…" : `Queued (${qi + 1})`, progress: 0 };
  if (st.external && st.external[zoneId]) {
    return { kind: "external", text: `Open · closes in ${fmtDuration(st.external[zoneId] - nowSec)}`, progress: 0 };
  }
  if (data?.settings?.rain_delay_until && new Date(data.settings.rain_delay_until) > new Date(nowSec * 1000)) {
    return { kind: "idle", text: `Rain delay · ${fmtNext(data.settings.rain_delay_until)}`, progress: 0 };
  }
  const n = nextForZone(data?.programs, st.next, zoneId);
  return { kind: "idle", text: n ? `Next ${fmtNext(n.iso)}` : "Off", progress: 0 };
}

/** One-line status for the whole system (settings tile / header chip). */
export function systemStatus(data, nowSec) {
  const st = data?.state || {};
  const zones = Object.fromEntries((data?.zones || []).map((z) => [z.id, z.name]));
  if (st.current) return { on: true, text: `${zones[st.current.zone] || "Watering"} · ${fmtDuration(st.current.ends - nowSec)}` };
  if (data?.settings?.rain_delay_until && new Date(data.settings.rain_delay_until) > new Date(nowSec * 1000)) {
    return { on: false, text: `Rain delay · ${fmtNext(data.settings.rain_delay_until)}` };
  }
  const next = Object.entries(st.next || {}).filter(([, v]) => v).sort((a, b) => (a[1] < b[1] ? -1 : 1))[0];
  return { on: false, text: next ? `Next ${fmtNext(next[1])}` : "No schedule" };
}

/** The local watering rules in one line plus details, or null when they are off. */
export function wateringStatus(data, now = new Date()) {
  const w = data?.state?.watering;
  if (!w) return null;
  const level = w.level == null ? "Drought level unknown" : w.level === 0 ? "No drought level" : `Drought level ${w.level}`;
  let text;
  if (w.allowed) text = `Watering allowed until ${fmtNext(w.until, now).replace(/^Today /, "")}`;
  else text = w.next ? `No watering until ${fmtNext(w.next, now).replace(/^Today /, "")}` : "No lawn watering allowed";
  const checked = w.auto && w.checked ? `checked ${houseTime(w.checked).toLocaleDateString([], { month: "short", day: "numeric" })}` : w.auto ? "" : "set by hand";
  return { ok: w.allowed, text, rule: `${level} · ${w.text}`, checked, warnings: w.warnings || [] };
}

/* ------------------------------------------------------------------ */
/* One shared subscription for every card on the page                 */
/* ------------------------------------------------------------------ */

const hub = {
  data: null,
  skew: 0,
  listeners: new Set(),
  unsub: null,
  conn: null,
  now() {
    return Date.now() / 1000 + (this.skew || 0);
  },
  async connect(hass) {
    if (this.conn === hass.connection && (this.unsub || this.pending)) return;
    this.conn = hass.connection;
    this.pending = true;
    try {
      const first = await hass.callWS({ type: `${DOMAIN}/get` });
      this.options = first.options;
      this.admin = first.admin;
      this._set(first);
      this.unsub = await hass.connection.subscribeMessage((msg) => this._set(msg), { type: `${DOMAIN}/subscribe` });
    } catch (err) {
      this.error = err?.message || String(err);
      this._emit();
    } finally {
      this.pending = false;
    }
  },
  _set(d) {
    // seconds the server clock is ahead of this device (wall tablets drift)
    if (d?.state?.now) this.skew = d.state.now - Date.now() / 1000;
    this.data = { ...d, options: this.options, admin: this.admin };
    this.error = null;
    this._emit();
  },
  _emit() {
    for (const l of this.listeners) l();
  },
};

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

/* ------------------------------------------------------------------ */
/* Zone button                                                        */
/* ------------------------------------------------------------------ */

const ZONE_CSS = `
:host { display: block; height: 100%; }
ha-card {
  height: 100%; box-sizing: border-box; cursor: pointer; user-select: none; -webkit-user-select: none; overflow: hidden;
  background: rgba(38, 40, 52, 0.55); backdrop-filter: blur(20px) saturate(1.6); -webkit-backdrop-filter: blur(20px) saturate(1.6);
  border: 0.5px solid rgba(255,255,255,0.14); border-radius: 18px; --ha-card-border-width: 0px;
  box-shadow: 0 8px 32px rgba(0,0,0,0.4), 0 1px 0 rgba(255,255,255,0.06) inset;
  transition: box-shadow .15s ease, border-color .15s ease, transform .1s ease; -webkit-tap-highlight-color: transparent;
}
ha-card:hover { border-color: rgba(106,116,211,0.45); box-shadow: 0 12px 40px rgba(0,0,0,0.5); }
ha-card:active { transform: scale(0.972); box-shadow: 0 3px 14px rgba(0,0,0,0.35); }
/* same metrics as Home Assistant's tile card */
.content { height: 100%; box-sizing: border-box; padding: 10px; display: flex; align-items: center; gap: 10px; }
.vertical .content { flex-direction: column; justify-content: center; text-align: center; }
.icon { --tc: var(--state-inactive-color, #8a8fa3); width: 36px; height: 36px; border-radius: 50%; flex: none; display: flex; align-items: center; justify-content: center;
  background: color-mix(in srgb, var(--tc) 20%, transparent); color: var(--tc); transition: background .15s, color .15s; }
.icon ha-icon { --mdc-icon-size: 24px; }
.running .icon, .queued .icon, .external .icon { --tc: var(--state-valve-open-color, #4fa3f7); }
.queued .icon { background: color-mix(in srgb, var(--tc) 12%, transparent); }
.running .icon ha-icon { animation: spray 1.6s ease-in-out infinite; }
@keyframes spray { 0%,100% { transform: scale(1); } 50% { transform: scale(1.12); } }
.unavailable { cursor: default; }
.unavailable .content { opacity: .55; }
.info { min-width: 0; max-width: 100%; display: flex; flex-direction: column; }
.name { font-size: 14px; font-weight: 500; line-height: 20px; letter-spacing: .1px; color: var(--primary-text-color);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sub { font-size: 12px; font-weight: 400; line-height: 16px; letter-spacing: .4px; color: var(--primary-text-color); opacity: .75;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.running .sub { color: var(--state-valve-open-color, #4fa3f7); opacity: 1; }
.vertical .sub { white-space: normal; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
.sub[hidden] { display: none !important; }
.warn { font-size: 11px; line-height: 14px; color: var(--error-color, #db4437); }
`;

class SprinklerControlCard extends Base {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._onHub = () => this._render();
  }

  static getStubConfig(hass) {
    const v = Object.keys(hass.states).find((e) => e.startsWith("valve."));
    return { entity: v || "" };
  }

  static getConfigElement() {
    return document.createElement("sprinkler-control-card-editor");
  }

  setConfig(config) {
    if (!config || !config.entity) throw new Error("Set 'entity' to the zone's valve (valve.* or switch.*)");
    this._config = config;
    this._render();
  }

  get _vertical() {
    return this._config?.vertical !== false;
  }

  getCardSize() {
    return this._vertical ? 2 : 1;
  }

  getGridOptions() {
    return this._vertical ? { columns: 4, rows: 2, min_columns: 3, min_rows: 2 } : { columns: 6, rows: 1, min_columns: 4 };
  }

  set hass(hass) {
    setHouseZone(hass);
    this._hass = hass;
    hub.connect(hass);
    this._render();
  }

  connectedCallback() {
    hub.listeners.add(this._onHub);
    this._timer = setInterval(() => this._render(), 1000);
    this._render();
  }

  disconnectedCallback() {
    hub.listeners.delete(this._onHub);
    clearInterval(this._timer);
  }

  _zoneRec() {
    return hub.data?.zones?.find((z) => z.entity === this._config.entity) || null;
  }

  _build() {
    this.shadowRoot.innerHTML = `<style>${ZONE_CSS}</style>
      <ha-card tabindex="0" role="button">
        <div class="content"><div class="icon"><ha-icon></ha-icon></div>
          <div class="info"><div class="name"></div><div class="sub"></div><div class="warn" hidden></div></div></div>
      </ha-card>`;
    const card = this.shadowRoot.querySelector("ha-card");
    // tap = water / stop, hold = more info (like the tile it replaces)
    let held = false;
    let timer = null;
    card.addEventListener("pointerdown", () => {
      held = false;
      clearTimeout(timer);
      timer = setTimeout(() => {
        held = true;
        this.dispatchEvent(new CustomEvent("hass-more-info", { detail: { entityId: this._config.entity }, bubbles: true, composed: true }));
      }, 500);
    });
    for (const ev of ["pointerup", "pointerleave", "pointercancel"]) card.addEventListener(ev, () => clearTimeout(timer));
    card.addEventListener("click", () => (held ? (held = false) : this._tap()));
    card.addEventListener("contextmenu", (ev) => ev.preventDefault());
    card.addEventListener("keydown", (ev) => (ev.key === "Enter" || ev.key === " ") && this._tap());
    this._els = {
      card,
      icon: this.shadowRoot.querySelector("ha-icon"),
      name: this.shadowRoot.querySelector(".name"),
      sub: this.shadowRoot.querySelector(".sub"),
      warn: this.shadowRoot.querySelector(".warn"),
    };
  }

  async _tap() {
    if (!this._hass) return;
    try {
      let zone = this._zoneRec();
      if (!zone) zone = await this._hass.callWS({ type: `${DOMAIN}/zone/ensure`, entity: this._config.entity });
      const s = zoneStatus(hub.data, zone.id, this._hass.states[this._config.entity]?.state, hub.now());
      if (s.kind === "unavailable") return;
      const busy = s.kind === "running" || s.kind === "queued" || s.kind === "external";
      await this._hass.callWS({ type: `${DOMAIN}/${busy ? "stop" : "run"}`, zone: zone.id });
    } catch (err) {
      this._err = err?.message || String(err);
      clearTimeout(this._errT);
      this._errT = setTimeout(() => {
        this._err = null;
        this._render();
      }, 5000);
      this._render();
    }
  }

  _render() {
    if (!this._config) return;
    if (!this._els) this._build();
    const e = this._els;
    const state = this._hass?.states?.[this._config.entity];
    const zone = this._zoneRec();
    const s = zone
      ? zoneStatus(hub.data, zone.id, state?.state, hub.now())
      : { kind: state?.state === "unavailable" ? "unavailable" : "idle", text: state ? "Off" : "Unknown entity", progress: 0 };
    e.card.className = `${s.kind}${this._vertical ? " vertical" : ""}`;
    e.icon.setAttribute("icon", this._config.icon || zone?.icon || "mdi:sprinkler-variant");
    e.name.textContent = this._config.name || zone?.name || state?.attributes?.friendly_name || this._config.entity;
    e.sub.textContent = s.kind === "idle" ? s.text.replace(/^Next /, "") : s.text; // short enough for a tile
    e.sub.hidden = !!this._config.hide_state;
    const warn = this._err || (hub.error && !hub.data ? "Sprinkler Control integration is not set up" : "");
    e.warn.hidden = !warn;
    e.warn.textContent = warn;
  }
}

/* ------------------------------------------------------------------ */
/* Settings card (same look as the climate settings card)             */
/* ------------------------------------------------------------------ */

const SET_CSS = `
:host {
  --sc-water: #4fa3f7;
  --sc-muted: var(--secondary-text-color);
  --sc-line: var(--divider-color, rgba(127,127,127,.2));
  --sc-soft: color-mix(in srgb, var(--primary-text-color) 7%, transparent);
  --sc-card: var(--ha-card-background, var(--card-background-color, #fff));
}
:host { display: block; height: 100%; }
ha-card { position: relative; overflow: hidden; container-type: inline-size; height: 100%; box-sizing: border-box; }
ha-card.full { padding: 10px 12px 8px; }
button { font: inherit; color: inherit; background: none; border: 0; padding: 0; margin: 0; cursor: pointer; -webkit-tap-highlight-color: transparent; }
button:focus-visible, input:focus-visible, select:focus-visible { outline: 2px solid var(--primary-color); outline-offset: 1px; }
button:disabled { cursor: default; }
/* button (same as the Climate Settings card's tile) */
.btn { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; width: 100%; height: 100%; min-height: 112px;
  padding: 12px; box-sizing: border-box; text-align: center; transition: background .15s; }
.btn:hover { background: var(--sc-soft); }
.btn:active { background: color-mix(in srgb, var(--primary-color) 12%, transparent); }
.btn ha-icon { --mdc-icon-size: 40px; color: var(--primary-color); }
.btn.on ha-icon { animation: spray 1.6s ease-in-out infinite; }
.btn .tn { font-size: .95rem; font-weight: 500; max-width: 100%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
/* tile */
.tile { display: flex; align-items: center; gap: 10px; width: 100%; height: 100%; min-height: 56px; padding: 10px 12px; text-align: left; box-sizing: border-box; }
.tile:hover { background: var(--sc-soft); }
.ti { width: 36px; height: 36px; border-radius: 50%; display: flex; align-items: center; justify-content: center; flex: none;
  background: color-mix(in srgb, var(--sc-water) 18%, transparent); color: var(--sc-water); }
.ti ha-icon { --mdc-icon-size: 22px; }
.ti.on ha-icon { animation: spray 1.6s ease-in-out infinite; }
@keyframes spray { 0%,100% { transform: scale(1); } 50% { transform: scale(1.12); } }
.tx { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.tn { font-weight: 600; font-size: .92rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tsub { font-size: .78rem; color: var(--sc-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tsub.on { color: var(--sc-water); font-weight: 600; }
.tile > .chev { --mdc-icon-size: 20px; color: var(--sc-muted); flex: none; }
/* panel */
.hd { display: flex; align-items: center; gap: 6px; min-height: 32px; }
.hd > ha-icon { --mdc-icon-size: 20px; color: var(--sc-water); flex: none; }
.ttl { flex: 1; min-width: 0; font-weight: 600; font-size: 1rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.chip { display: flex; align-items: center; gap: 4px; height: 28px; padding: 0 10px 0 8px; border-radius: 14px; background: var(--sc-soft); font-size: .78rem; color: var(--sc-muted); flex: none; transition: background .15s, color .15s; }
.chip ha-icon { --mdc-icon-size: 16px; }
.chip.on { background: color-mix(in srgb, var(--sc-water) 18%, transparent); color: var(--sc-water); font-weight: 600; }
.ib { width: 32px; height: 32px; border-radius: 50%; display: flex; align-items: center; justify-content: center; color: var(--primary-color); flex: none; }
.ib.x { color: var(--sc-muted); }
.ib.run { color: var(--sc-water); background: color-mix(in srgb, var(--sc-water) 14%, transparent); }
.ib.stop { color: #fff; background: var(--error-color, #db4437); }
.ib ha-icon { --mdc-icon-size: 21px; }
.ib:disabled { opacity: .35; }
.ib:not(:disabled):hover, .chip:hover { background: color-mix(in srgb, var(--primary-color) 12%, transparent); }
.seg { display: flex; gap: 2px; margin: 8px 0 4px; padding: 3px; border-radius: 12px; background: var(--sc-soft); }
.sg { flex: 1; min-width: 0; display: flex; align-items: center; justify-content: center; gap: 5px; height: 30px; border-radius: 9px; font-size: .8rem; color: var(--sc-muted); transition: background .15s, color .15s; }
.sg span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sg ha-icon { --mdc-icon-size: 16px; flex: none; }
.sg.on { background: var(--sc-card); color: var(--primary-text-color); font-weight: 600; box-shadow: 0 1px 3px rgba(0,0,0,.18); }
.row { display: grid; grid-template-columns: minmax(0, 1fr) auto auto auto; align-items: center; gap: 6px; padding: 6px 0; border-top: 1px solid var(--sc-line); }
.row:first-child { border-top: 0; }
.row.two { grid-template-columns: minmax(0, 1fr) auto; }
.colh { display: grid; grid-template-columns: minmax(0, 1fr) auto auto auto; gap: 6px; font-size: .68rem; color: var(--sc-muted); text-transform: uppercase; letter-spacing: .04em; padding: 2px 0; }
.colh span { text-align: center; }
.row.adm, .colh.adm { grid-template-columns: minmax(0, 1fr) auto auto auto auto; }
/* zone list: header and rows share one grid so the column titles sit right above their controls */
.zgrid { display: grid; grid-template-columns: minmax(0, 1fr) auto auto auto; column-gap: 6px; }
.zgrid.adm { grid-template-columns: minmax(0, 1fr) auto auto auto auto; }
.zgrid > .row, .zgrid > .colh { grid-column: 1 / -1; display: grid; grid-template-columns: subgrid; column-gap: 6px; }
.colh .q { display: inline-flex; align-items: center; justify-content: center; gap: 3px; cursor: help; }
.colh .q ha-icon { --mdc-icon-size: 13px; opacity: .8; }
.explain { display: grid; gap: 4px; margin: 2px 0 8px; padding: 8px 10px; border-radius: 12px; background: var(--sc-soft); font-size: .78rem; color: var(--sc-muted); line-height: 1.35; }
.explain b { color: var(--primary-text-color); font-weight: 600; }
.addz select { flex: 1; max-width: none; }
.rn { min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.nm { font-size: .9rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; display: flex; align-items: center; gap: 4px; }
.nm ha-icon { --mdc-icon-size: 15px; color: var(--sc-water); flex: none; }
.cur { font-size: .72rem; color: var(--sc-muted); min-height: 15px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.cur.on { color: var(--sc-water); font-weight: 600; }
.st { --c: var(--sc-water); display: flex; align-items: center; height: 32px; border-radius: 16px; background: color-mix(in srgb, var(--c) 13%, transparent); }
.st.max { --c: var(--accent-color, #7c4dff); }
.st.off { --c: var(--sc-muted); }
.sb { width: 30px; height: 32px; display: flex; align-items: center; justify-content: center; color: var(--c); border-radius: 16px; touch-action: manipulation; }
.sb ha-icon { --mdc-icon-size: 16px; }
.sb:disabled { opacity: .3; }
.sb:not(:disabled):hover { background: color-mix(in srgb, var(--c) 14%, transparent); }
.sv { min-width: 46px; text-align: center; font-variant-numeric: tabular-nums; font-weight: 600; font-size: .88rem; }
.tm { display: flex; align-items: center; gap: 4px; height: 32px; padding: 0 4px 0 8px; border-radius: 16px; background: color-mix(in srgb, var(--primary-color) 11%, transparent); }
.tm ha-icon { --mdc-icon-size: 15px; color: var(--primary-color); flex: none; }
.tm input { font: inherit; font-size: .88rem; font-weight: 600; font-variant-numeric: tabular-nums; color: inherit; background: none; border: 0; padding: 0 2px; width: 6.6em; min-width: 0; color-scheme: light dark; }
.tm .del { color: var(--sc-muted); }
.tm .del ha-icon { --mdc-icon-size: 14px; color: inherit; }
.wrap { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.day { width: 36px; height: 30px; border-radius: 15px; background: var(--sc-soft); font-size: .78rem; color: var(--sc-muted); }
.day.on { background: color-mix(in srgb, var(--sc-water) 22%, transparent); color: var(--sc-water); font-weight: 700; }
.prog { border-top: 1px solid var(--sc-line); padding: 8px 0; display: flex; flex-direction: column; gap: 8px; }
.prog:first-of-type { border-top: 0; }
.ph { display: flex; align-items: center; gap: 8px; }
.ph .rn { flex: 1; }
.pzck { display: flex; align-items: center; gap: 8px; min-width: 0; text-align: left; padding: 2px 0; }
.pzck .box { --mdc-icon-size: 22px; color: var(--sc-water); flex: none; }
.pz.out .pzck .box { color: var(--sc-muted); }
.pz.out .nm { color: var(--sc-muted); }
.pz .cur { padding-right: 6px; }
.lbl .sub { text-transform: none; letter-spacing: 0; font-weight: 400; color: var(--sc-muted); }
.ck { width: 32px; height: 32px; display: flex; align-items: center; justify-content: center; color: var(--sc-muted); border-radius: 50%; flex: none; }
.ck.on { color: var(--sc-water); }
.ck ha-icon { --mdc-icon-size: 22px; }
.pill { height: 30px; padding: 0 12px; border-radius: 15px; background: var(--sc-soft); font-size: .8rem; font-weight: 600; display: inline-flex; align-items: center; gap: 4px; }
.pill ha-icon { --mdc-icon-size: 16px; }
.pill.pri { background: var(--primary-color); color: var(--text-primary-color, #fff); }
.pill.water { background: color-mix(in srgb, var(--sc-water) 20%, transparent); color: var(--sc-water); }
.pill.on { background: color-mix(in srgb, var(--sc-water) 22%, transparent); color: var(--sc-water); }
.pill:disabled { opacity: .4; }
input.txt, select { font: inherit; font-size: .88rem; color: inherit; background: var(--sc-soft); border: 0; border-radius: 10px; padding: 7px 10px; min-width: 0; color-scheme: light dark; }
select { max-width: 55vw; }
input[type=range] { width: 100%; accent-color: var(--sc-water); }
.lbl { font-size: .78rem; color: var(--sc-muted); }
.hint { font-size: .78rem; color: var(--sc-muted); margin: 6px 2px 2px; line-height: 1.35; }
.ft { display: flex; justify-content: flex-end; gap: 8px; padding-top: 4px; }
.hist { display: grid; grid-template-columns: 7.5em 6.5em minmax(0, 1fr); gap: 8px; font-size: .82rem; padding: 6px 0; border-top: 1px solid var(--sc-line); }
.hist:first-child { border-top: 0; }
.hist .t { color: var(--sc-muted); }
.hist .r { font-weight: 600; text-transform: capitalize; }
.r.skipped, .r.failed, .r.shortened, .r.safety_close { color: var(--warning-color, #f7a23b); }
.allow { --c: var(--success-color, #43a047); display: flex; align-items: flex-start; gap: 10px; margin: 8px 0 6px; padding: 8px 12px; border-radius: 12px;
  background: color-mix(in srgb, var(--c) 13%, transparent); }
.allow.no { --c: var(--warning-color, #f7a23b); }
.allow > ha-icon { --mdc-icon-size: 22px; color: var(--c); flex: none; }
.allow .at { font-size: .9rem; font-weight: 600; }
.allow .ar { font-size: .78rem; color: var(--sc-muted); line-height: 1.35; }
.allow .aw, .clash { font-size: .78rem; line-height: 1.35; color: var(--primary-text-color); display: flex; gap: 5px; margin-top: 3px; }
.allow .aw ha-icon, .clash ha-icon { --mdc-icon-size: 15px; color: var(--warning-color, #f7a23b); flex: none; }
.hint a { color: var(--primary-color); }
.err { padding: 10px 4px; color: var(--sc-muted); font-size: .85rem; }
.toast { position: sticky; bottom: 6px; z-index: 3; margin-top: 8px; padding: 8px 12px; border-radius: 10px; font-size: .82rem;
  background: var(--error-color, #db4437); color: #fff; box-shadow: 0 6px 20px rgba(0,0,0,.25); }
.ro { font-size: .78rem; color: var(--warning-color, #f7a23b); margin: 4px 2px; }
@container (min-width: 540px) {
  .hd { min-height: 42px; gap: 8px; }
  .hd > ha-icon { --mdc-icon-size: 26px; }
  .ttl { font-size: 1.25rem; }
  .chip { height: 36px; padding: 0 14px 0 10px; border-radius: 18px; font-size: .92rem; }
  .ib { width: 42px; height: 42px; }
  .seg { margin: 14px 0 8px; padding: 4px; border-radius: 14px; }
  .sg { height: 40px; border-radius: 11px; font-size: .95rem; gap: 7px; }
  .row { padding: 10px 0; gap: 12px; }
  .colh { gap: 12px; font-size: .75rem; }
  .nm { font-size: 1.05rem; }
  .cur { font-size: .84rem; }
  .st { height: 42px; border-radius: 21px; }
  .sb { width: 40px; height: 42px; border-radius: 21px; }
  .sv { min-width: 60px; font-size: 1.05rem; }
  .tm { height: 42px; border-radius: 21px; padding: 0 8px 0 12px; }
  .tm input { font-size: 1.02rem; }
  .day { width: 44px; height: 38px; border-radius: 19px; font-size: .9rem; }
  .pill { height: 38px; padding: 0 16px; border-radius: 19px; font-size: .92rem; }
  .hint, .lbl, .allow .ar, .allow .aw, .clash { font-size: .9rem; }
  .allow .at { font-size: 1.05rem; }
  .hist { font-size: .92rem; }
}
@container (max-width: 380px) {
  .sb { width: 24px; }
  .sv { min-width: 38px; }
  .colh > :nth-child(3), .row .mxc { display: none; }
  .colh, .row, .zgrid { grid-template-columns: minmax(0, 1fr) auto auto; }
  .colh.adm, .row.adm, .zgrid.adm { grid-template-columns: minmax(0, 1fr) auto auto auto; }
  .explain .mx { display: none; }
}
`;

/* The popup is attached to <body> so no transformed dashboard ancestor can trap it. */
const POP_CSS = `
.back { position: fixed; inset: 0; background: rgba(0,0,0,.45); animation: fade .15s ease; }
.dlg { position: fixed; left: 50%; top: 50%; transform: translate(-50%, -50%); box-sizing: border-box;
  width: min(640px, calc(100vw - 48px)); max-height: calc(100vh - 48px); overflow: auto;
  background: var(--sc-card); color: var(--primary-text-color); border-radius: var(--ha-card-border-radius, 16px);
  padding: clamp(12px, 3vw, 22px) clamp(14px, 3.2vw, 26px) clamp(16px, 3.2vw, 26px); box-shadow: 0 12px 40px rgba(0,0,0,.35); container-type: inline-size;
  font-family: var(--ha-font-family-body, Roboto, sans-serif); animation: fade .18s ease; }
@media (max-width: 600px) {
  .dlg { top: auto; bottom: 0; left: 0; transform: none; width: 100%; max-height: 88vh; border-radius: 18px 18px 0 0;
    padding-bottom: calc(16px + env(safe-area-inset-bottom)); animation: sheet .22s ease; }
}
@keyframes fade { from { opacity: 0; } }
@keyframes sheet { from { transform: translateY(40px); opacity: 0; } }
`;

/* look: dusk — the same charcoal panels, gold highlights and raised buttons as the Dusk Dashboard card.
   The Climate Settings and Sprinkler Control cards share this block word for word; keep them the same. */
const DUSK_CSS = `
:host {
  --primary-color: #f2ce78; --accent-color: #c3b2f5; --primary-text-color: #edf1f6; --secondary-text-color: #a9b3bf; --text-primary-color: #2a2112;
  --divider-color: rgba(255,255,255,.1); --warning-color: #ffb38a; --error-color: #ff8b82; --success-color: #7fd8a4;
  --cd-heat: #f2a064; --cd-cool: #7ccbe8; --cd-soft: rgba(255,255,255,.07); --cd-card: #303338;
  --sc-water: #7ccbe8; --sc-soft: rgba(255,255,255,.07); --sc-card: #303338;
  --dk-panel: linear-gradient(135deg, #46484c, #24262a); --dk-btn: linear-gradient(155deg, rgba(110,113,118,.5), rgba(78,81,86,.5) 42%, rgba(48,50,54,.62));
  --dk-gold: linear-gradient(105deg, #ffe7a3, #e9c569 55%, #c9a24b); --dk-lift: inset 0 1px 0 rgba(255,255,255,.14), inset 0 -1px 0 rgba(0,0,0,.35), 0 3px 8px rgba(0,0,0,.28);
  --dk-well: rgba(12,15,20,.36);
  color: var(--primary-text-color); color-scheme: dark; font-family: "Dusk Sans", "Manrope", system-ui, sans-serif; -webkit-font-smoothing: antialiased;
}
ha-card { color: inherit; font-family: inherit; background: var(--dk-panel); border: 1px solid rgba(255,255,255,.11); border-radius: 17px; box-shadow: inset 0 1px 0 rgba(255,255,255,.12), 0 10px 26px rgba(0,0,0,.28); }
ha-card:has(> .btn), ha-card:has(> .root > .btn), ha-card:has(> .root > .tile) { background: var(--dk-btn); border: 0; border-radius: 11px; box-shadow: var(--dk-lift); }
.root:has(> .btn) { height: 100%; }
.btn { flex-direction: row; justify-content: flex-start; gap: 12px; min-height: 54px; padding: 8px 14px; text-align: left; }
.btn ha-icon { --mdc-icon-size: 22px; color: #dfe5ec; }
.btn .tn { font-size: 14px; font-weight: 600; letter-spacing: 0; }
.btn:hover, .btn:active, .tile:hover { background: rgba(255,255,255,.05); }
.back { background: rgba(6,9,15,.72); }
.dlg { background: var(--dk-panel); border: 1px solid rgba(255,255,255,.11); border-radius: 22px; box-shadow: inset 0 1px 0 rgba(255,255,255,.12), 0 24px 70px rgba(0,0,0,.6); font-family: inherit; scrollbar-width: thin; scrollbar-color: rgba(255,255,255,.2) transparent; }
button:focus-visible, input:focus-visible, select:focus-visible { outline: 2px solid #f2ce78; outline-offset: 2px; }
.hd > ha-icon { color: #f2ce78; }
.ttl { font-weight: 500; letter-spacing: -.4px; }
/* tabs and small buttons: raised, gold when chosen */
.seg { background: none; padding: 0; gap: 8px; margin: 14px 0 10px; }
.sg, .chip, .sm, .pill, .day, .ib, .sbt, .own { background: var(--dk-btn); box-shadow: var(--dk-lift); color: #dfe5ec; border-radius: 11px; }
.sg { min-height: 40px; font-weight: 600; }
.sg.on, .chip.on, .sm.on, .pill.pri, .pill.on, .day.on, .ib.on { background: var(--dk-gold); color: #2a2112; box-shadow: var(--dk-lift); }
.sg.on .dot { background: #7a5a1d; }
.sg:hover, .chip:hover, .sm:hover, .pill:not(:disabled):hover, .day:hover, .ib:not(:disabled):hover, .sbt:hover, .own:hover { filter: brightness(1.12); }
.chip:hover, .ib:not(:disabled):hover { background: var(--dk-btn); }
.chip.on:hover, .ib.on:not(:disabled):hover { background: var(--dk-gold); }
.ib { color: #dfe5ec; }
.ib.x { background: none; box-shadow: none; color: #a9b3bf; }
.ib.run { color: var(--sc-water); }
.ib.stop, .ib.stop:not(:disabled):hover { background: linear-gradient(105deg, #ffc3a0, #e58a5c); color: #2c1509; }
.pill.water { background: linear-gradient(105deg, #a9e2f5, #6cc3e2 60%, #3f9cbd); color: #0f2a35; }
.sbt { color: #f2ce78; }
.own.on { background: rgba(242,206,120,.16); color: #ffe69a; }
/* rows are tiles of their own instead of lines in a list */
.row, .prog, .hist { border-top: 0; }
.rows > .row, .zgrid > .row, .prog, .hist { background: var(--dk-btn); box-shadow: var(--dk-lift); border-radius: 13px; margin-top: 8px; padding: 10px 14px; }
.zgrid > .colh { padding: 0 14px; }
.colh { text-transform: none; letter-spacing: 0; }
.nm { font-weight: 600; }
.nm ha-icon { color: #f2ce78; }
/* steppers and times sit in a dark well */
.st, .tm { background: var(--dk-well); border-radius: 11px; box-shadow: inset 0 1px 3px rgba(0,0,0,.4), 0 1px 0 rgba(255,255,255,.06); }
.sb { border-radius: 11px; }
.tm input::-webkit-calendar-picker-indicator { filter: none; }
input.txt, select { background: var(--dk-well); border-radius: 11px; box-shadow: inset 0 1px 3px rgba(0,0,0,.4); }
select option { background: #303338; color: #edf1f6; }
.explain, .fls { background: var(--dk-well); border-radius: 13px; }
.allow { border-radius: 13px; border: 1px solid color-mix(in srgb, var(--c) 45%, transparent); background: linear-gradient(100deg, color-mix(in srgb, var(--c) 22%, transparent), color-mix(in srgb, var(--c) 7%, transparent)); }
.ft.sticky { background: linear-gradient(180deg, transparent, #2b2d31 35%); }
.toast { background: #edf1f6; color: #24262a; border-radius: 11px; }
.toast.bad { background: #ff8b82; color: #2c0d0a; }
@media (max-width: 600px) { .dlg { border-radius: 22px 22px 0 0; border-width: 1px 0 0; } }
@container (max-width: 480px) {
  .seg { gap: 5px; } .sg { min-height: 38px; }
  .rows > .row, .zgrid > .row, .prog, .hist { padding: 9px 10px; } .zgrid > .colh { padding: 0 10px; }
}
`;

/** Renders the settings panel into `root` and wires it up. Shared by the card (full) and the popup. */
class SettingsPanel {
  constructor(root, host, { closable = false, title = "Sprinklers" } = {}) {
    this.root = root;
    this.host = host;           // element with ._hass
    this.closable = closable;
    this.title = title;
    this.tab = "zones";
    this.open = new Set();      // expanded schedules
  }

  get hass() {
    return this.host._hass;
  }

  get d() {
    return hub.data || {};
  }

  async ws(msg) {
    try {
      this.error = null;
      return await this.hass.callWS(msg);
    } catch (err) {
      this.error = err?.message || String(err);
      this.render();
      clearTimeout(this._errT);
      this._errT = setTimeout(() => {
        this.error = null;
        this.render();
      }, 6000);
      return null;
    }
  }

  save(kind, data) {
    return this.ws({ type: `${DOMAIN}/save`, kind, data });
  }

  /** Re-render unless the user is typing in a field (then only refresh live text). */
  tick() {
    const a = this.root.activeElement;
    if (a && (a.tagName === "INPUT" || a.tagName === "SELECT")) {
      this.root.querySelectorAll("[data-live]").forEach((el) => {
        const z = (this.d.zones || []).find((x) => x.id === el.dataset.live);
        if (z) el.textContent = zoneStatus(this.d, z.id, this.hass?.states?.[z.entity]?.state, hub.now()).text;
      });
      return;
    }
    this.render();
  }

  html() {
    const d = this.d;
    if (!d.zones) {
      return `<div class="err">${hub.error ? `Sprinkler Control is not set up: <code>${esc(hub.error)}</code>` : "Loading…"}</div>`;
    }
    const admin = !!d.admin;
    const sys = systemStatus(d, hub.now());
    const tabs = [["zones", "mdi:sprinkler-variant", "Zones"], ["schedules", "mdi:calendar-clock", "Schedules"],
      ["rules", "mdi:weather-pouring", "Rain & rules"], ["history", "mdi:history", "History"]];
    return `
      <div class="hd"><ha-icon icon="mdi:sprinkler-variant"></ha-icon><div class="ttl">${esc(this.title)}</div>
        <span class="chip ${sys.on ? "on" : ""}"><ha-icon icon="${sys.on ? "mdi:water" : "mdi:clock-outline"}"></ha-icon><span>${esc(sys.text)}</span></span>
        ${d.state?.current || (d.state?.queue || []).length ? `<button class="ib stop" data-stopall title="Stop all"><ha-icon icon="mdi:stop"></ha-icon></button>` : ""}
        ${this.closable ? `<button class="ib x" data-close title="Close"><ha-icon icon="mdi:close"></ha-icon></button>` : ""}</div>
      <div class="seg">${tabs.map(([k, i, l]) => `<button class="sg ${this.tab === k ? "on" : ""}" data-tab="${k}"><ha-icon icon="${i}"></ha-icon><span>${l}</span></button>`).join("")}</div>
      ${admin ? "" : `<div class="ro">Only an administrator can change settings.</div>`}
      ${this.tab === "history" ? "" : this.allowance(d)}
      <div class="body">${this[`t_${this.tab}`](d, admin)}</div>
      ${this.error ? `<div class="toast">${esc(this.error)}</div>` : ""}`;
  }

  /** What the local watering rules allow right now. */
  allowance(d) {
    const w = wateringStatus(d, new Date(hub.now() * 1000));
    if (!w) return "";
    return `<div class="allow ${w.ok ? "" : "no"}"><ha-icon icon="${w.ok ? "mdi:water-check" : "mdi:water-off"}"></ha-icon>
      <div class="rn"><div class="at">${esc(w.text)}</div><div class="ar">${esc(w.rule)}</div>
        ${w.warnings.map((x) => `<div class="aw"><ha-icon icon="mdi:alert"></ha-icon><span>${esc(x)}</span></div>`).join("")}</div></div>`;
  }

  t_zones(d, admin) {
    const used = new Set(d.zones.map((z) => z.entity));
    const free = (d.options?.valves || []).filter((v) => !used.has(v.id));
    const add = !admin ? "" : free.length
      ? `<div class="row two addz"><select data-newzone><option value="">Add a valve as a zone…</option>
        ${free.map((v) => `<option value="${esc(v.id)}">${esc(v.name)}</option>`).join("")}</select>
        <button class="pill pri" data-addzone><ha-icon icon="mdi:plus"></ha-icon>Add zone</button></div>`
      : `<div class="hint">All your valves are zones already. When you add a new valve to Home Assistant, it shows up here to add as a zone.
        (A switch-type valve can be added in Configure → Zones → Add a zone.)</div>`;
    if (!d.zones.length) return `<div class="hint">No zones yet.</div>${add}`;
    const cls = admin ? "row adm" : "row";
    const rows = d.zones.map((z) => {
      const s = zoneStatus(d, z.id, this.hass?.states?.[z.entity]?.state, hub.now());
      const busy = s.kind === "running" || s.kind === "queued" || s.kind === "external";
      return `<div class="${cls}">
        <div class="rn"><div class="nm"><ha-icon icon="${esc(z.icon || "mdi:sprinkler-variant")}"></ha-icon>${esc(z.name)}</div>
          <div class="cur ${s.kind === "running" ? "on" : ""}" data-live="${z.id}">${esc(s.text)}</div></div>
        <div title="Tap run: how long ${esc(z.name)} waters when you tap its button">${stepper(`zmin:${z.id}`, z.minutes, "min", admin, "")}</div>
        <div class="mxc" title="Max run: ${esc(z.name)} is always closed after this long">${stepper(`zmax:${z.id}`, z.max_minutes, "min", admin, "max")}</div>
        <button class="ib ${busy ? "stop" : "run"}" data-zrun="${z.id}" ${s.kind === "unavailable" ? "disabled" : ""} title="${busy ? "Stop" : "Water now"}">
          <ha-icon icon="${busy ? "mdi:stop" : "mdi:play"}"></ha-icon></button>
        ${admin ? `<button class="ib x" data-zdel="${z.id}" title="Remove zone"><ha-icon icon="mdi:delete-outline"></ha-icon></button>` : ""}</div>`;
    });
    const q = (label, tip) => `<span class="q" title="${tip}">${label}<ha-icon icon="mdi:information-outline"></ha-icon></span>`;
    return `<div class="explain">
        <span><b>Tap run</b> – how long a zone waters when you tap its button on the dashboard (or ▶ here). Schedules set their own minutes.</span>
        <span class="mx"><b>Max run</b> – a safety limit. The valve is always closed after this long, even when it was opened somewhere else (another app or the valve itself).</span>
      </div>
      <div class="zgrid ${admin ? "adm" : ""}">
        <div class="colh"><span></span>${q("Tap run", "How long a tap on the zone's button waters")}${q("Max run", "Safety limit: the valve is always closed after this long")}<span></span>${admin ? "<span></span>" : ""}</div>
        ${rows.join("")}
      </div>
      ${add}
      <div class="hint">Zones always water one at a time. Removing a zone also takes it out of every schedule. Names and icons: Settings → Devices &amp; services → Sprinkler Control → Configure.</div>`;
  }

  t_schedules(d, admin) {
    const s = d.settings || {};
    const dis = admin ? "" : "disabled";
    const progs = (d.programs || []).map((p) => this.program(p, d, admin)).join("");
    return `
      <div class="row two"><div class="rn"><div class="nm">Seasonal adjustment</div><div class="cur">Scales every scheduled duration</div></div>
        <b data-seasonalv>${s.seasonal ?? 100}%</b></div>
      <input type="range" data-seasonal min="0" max="200" step="5" value="${s.seasonal ?? 100}" ${dis}>
      ${progs || `<div class="hint">No schedules yet.</div>`}
      ${admin ? `<div class="ft"><button class="pill pri" data-addprog ${d.zones.length ? "" : "disabled"}><ha-icon icon="mdi:plus"></ha-icon>New schedule</button></div>` : ""}`;
  }

  program(p, d, admin) {
    const open = this.open.has(p.id);
    const next = d.state?.next?.[p.id];
    const desc = d.state?.describe?.[p.id] || "";
    const total = (p.zones || []).reduce((a, s) => a + Number(s.minutes || 0), 0);
    const names = (p.zones || []).map((s) => (d.zones || []).find((z) => z.id === s.zone)?.name).filter(Boolean);
    const who = names.length ? names.join(", ") : "no zones";
    const dis = admin ? "" : "disabled";
    const head = `<div class="ph">
        <button class="ck ${p.enabled ? "on" : ""}" data-pen="${p.id}" ${dis} title="${p.enabled ? "Waters automatically" : "Paused"}">
          <ha-icon icon="${p.enabled ? "mdi:checkbox-marked-circle" : "mdi:checkbox-blank-circle-outline"}"></ha-icon></button>
        <div class="rn"><div class="nm">${esc(p.name)}</div>
          <div class="cur">${esc(desc)} · ${esc(who)} · ${total} min${p.enabled && next ? ` · next ${esc(fmtNext(next))}` : p.enabled ? "" : " · paused"}</div></div>
        <button class="ib run" data-prun="${p.id}" title="Run now"><ha-icon icon="mdi:play"></ha-icon></button>
        <button class="ib x" data-pexp="${p.id}" title="${open ? "Close" : "Edit"}"><ha-icon icon="mdi:${open ? "chevron-up" : "pencil"}"></ha-icon></button></div>`;
    const clash = (d.state?.watering?.conflicts?.[p.id] || []).map((x) => `<div class="clash"><ha-icon icon="mdi:alert"></ha-icon><span>${esc(x)}</span></div>`).join("");
    if (!open) return `<div class="prog">${head}${clash ? `<div>${clash}</div>` : ""}</div>`;
    const interval = Number(p.interval_days || 0);
    const steps = Object.fromEntries((p.zones || []).map((s) => [s.zone, s.minutes]));
    return `<div class="prog">${head}${clash ? `<div>${clash}</div>` : ""}
      <div class="row two"><span class="lbl">Name</span><input class="txt" data-pname="${p.id}" value="${esc(p.name)}" ${dis}></div>
      <div class="row two"><span class="lbl">Repeat</span><select data-pmode="${p.id}" ${dis}>
          <option value="0" ${interval ? "" : "selected"}>On these days</option>
          ${[1, 2, 3, 4, 5, 7].map((n) => `<option value="${n}" ${interval === n ? "selected" : ""}>${n === 1 ? "Every day" : `Every ${n} days`}</option>`).join("")}
        </select></div>
      ${interval ? "" : `<div class="wrap">${DAYS.map((dn, i) => `<button class="day ${(p.days || []).includes(i) ? "on" : ""}" data-pday="${p.id}:${i}" ${dis}>${dn}</button>`).join("")}</div>`}
      <div class="wrap"><span class="lbl">Starts</span>
        ${(p.starts || []).map((t, i) => `<span class="tm"><ha-icon icon="mdi:clock-outline"></ha-icon><input type="time" data-pstart="${p.id}:${i}" value="${t}" ${dis}>
          ${admin && (p.starts || []).length > 1 ? `<button class="del" data-pdelstart="${p.id}:${i}" title="Remove"><ha-icon icon="mdi:close"></ha-icon></button>` : ""}</span>`).join("")}
        ${admin && (p.starts || []).length < 6 ? `<button class="pill" data-paddstart="${p.id}"><ha-icon icon="mdi:plus"></ha-icon>Time</button>` : ""}</div>
      <div class="lbl">Sprinklers in this schedule <span class="sub">– tick the ones to water; they run one after another, in this order</span></div>
      ${(d.zones || []).map((z) => {
        const on = (steps[z.id] ?? 0) > 0;
        return `<div class="row two pz ${on ? "" : "out"}">
          <button class="pzck" data-pzon="${p.id}:${z.id}" ${dis} role="checkbox" aria-checked="${on}">
            <ha-icon class="box" icon="${on ? "mdi:checkbox-marked" : "mdi:checkbox-blank-outline"}"></ha-icon>
            <span class="nm"><ha-icon icon="${esc(z.icon || "mdi:sprinkler-variant")}"></ha-icon>${esc(z.name)}</span></button>
          ${on ? stepper(`pz:${p.id}:${z.id}`, steps[z.id], "min", admin, "") : `<span class="cur">Not included</span>`}</div>`;
      }).join("")}
      ${admin ? `<div class="ft"><button class="pill" data-pdel="${p.id}"><ha-icon icon="mdi:delete-outline"></ha-icon>Delete</button></div>` : ""}
    </div>`;
  }

  t_rules(d, admin) {
    const s = d.settings || {};
    const o = d.options || {};
    const dis = admin ? "" : "disabled";
    const delayed = s.rain_delay_until && new Date(s.rain_delay_until) > new Date(hub.now() * 1000);
    const opt = (list, val, none) => `<option value="">${none}</option>` +
      (list || []).map((x) => `<option value="${esc(x.id)}" ${x.id === val ? "selected" : ""}>${esc(x.name)}</option>`).join("") +
      (val && !(list || []).some((x) => x.id === val) ? `<option value="${esc(val)}" selected>${esc(val)}</option>` : "");
    return `
      <div class="row two"><div class="rn"><div class="nm"><ha-icon icon="mdi:umbrella-outline"></ha-icon>Rain delay</div>
          <div class="cur ${delayed ? "on" : ""}">${delayed ? `No watering until ${esc(fmtNext(s.rain_delay_until))}` : "Off"}</div></div>
        <div class="wrap">${[24, 48, 72].map((h) => `<button class="pill" data-delay="${h}" ${dis}>${h} h</button>`).join("")}
          ${delayed ? `<button class="pill on" data-delay="0" ${dis}>Clear</button>` : ""}</div></div>
      <div class="row two"><span class="lbl">Weather forecast</span><select data-set="weather" ${dis}>${opt(o.weather, s.weather, "Not used")}</select></div>
      <div class="row two"><span class="lbl">Skip at chance of rain ≥</span>${stepper("rainprob", s.rain_probability, "%", admin, "")}</div>
      <div class="row two"><span class="lbl">Rain sensor</span><select data-set="rain_sensor" ${dis}>${opt(o.rain_sensor, s.rain_sensor, "None")}</select></div>
      <div class="row two"><span class="lbl">Outdoor temperature</span><select data-set="temp_sensor" ${dis}>${opt(o.temp_sensor, s.temp_sensor, s.weather ? "From the forecast" : "None")}</select></div>
      <div class="row two"><span class="lbl">Skip at or below</span>${stepper("freeze", s.freeze_temp === "" ? null : s.freeze_temp, "°", admin, "")}</div>
      <div class="row two"><span class="lbl">Pause between zones</span>${stepper("gap", s.gap_seconds, "s", admin, "")}</div>
      ${this.rulesSection(d, dis)}
      <div class="lbl" style="margin-top:8px">Notify (scheduled starts, skips, safety closes, drought level changes)</div>
      <div class="wrap" style="margin-top:6px">${(o.notify || []).map((n) => `<button class="pill ${(s.notify || []).includes(n.id) ? "on" : ""}" data-notify="${esc(n.id)}" ${dis}>
        <ha-icon icon="mdi:cellphone"></ha-icon>${esc(n.name)}</button>`).join("") || `<span class="hint">No Companion app phones found.</span>`}</div>`;
  }

  /** Watering rules settings (part of Rain & rules). */
  rulesSection(d, dis) {
    const s = d.settings || {};
    if (s.watering_rules === undefined) return ""; // integration older than the card (until Home Assistant restarts)
    const sel = (key, val, opts) => `<select data-set="${key}" ${dis}>${opts.map(([v, l]) => `<option value="${v}" ${v === val ? "selected" : ""}>${l}</option>`).join("")}</select>`;
    const on = s.watering_rules === "georgia";
    const w = d.state?.watering;
    const st = wateringStatus(d, new Date(hub.now() * 1000));
    return `
      <div class="row two"><div class="rn"><div class="nm"><ha-icon icon="mdi:gavel"></ha-icon>Watering rules</div>
          <div class="cur">Schedules only water when it's allowed</div></div>${sel("watering_rules", s.watering_rules, [["", "Off"], ["georgia", "Georgia"]])}</div>
      ${on ? `<div class="row two"><div class="rn"><span class="lbl">House number</span><div class="cur">Decides your days at level 2</div></div>
          ${sel("address", s.address, [["", "Not set"], ["even", "Even"], ["odd", "Odd"]])}</div>
        <div class="row two"><span class="lbl">Drought level</span>${sel("drought_level", s.drought_level, [["auto", "Automatic"], ["0", "No drought"], ["1", "Level 1"], ["2", "Level 2"], ["3", "Level 3"]])}</div>
        ${s.drought_level === "auto" ? `<div class="row two"><span class="lbl">Official page</span><input class="txt" type="url" data-set="drought_page" value="${esc(s.drought_page)}" placeholder="Georgia EPD" ${dis}></div>
          <div class="hint">${w?.says ? `“${esc(w.says)}” ` : ""}<a href="${esc(w?.page)}" target="_blank" rel="noopener noreferrer">Open the page</a>${st?.checked ? ` · ${esc(st.checked)}` : ""}</div>` : ""}` : ""}`;
  }

  t_history(d) {
    const zones = Object.fromEntries((d.zones || []).map((z) => [z.id, z.name]));
    const progs = Object.fromEntries((d.programs || []).map((p) => [p.id, p.name]));
    const rows = (d.state?.history || []).map((h) => {
      const t = houseTime(h.time);
      const what = [h.program && progs[h.program], h.zone && zones[h.zone]].filter(Boolean).join(" · ");
      return `<div class="hist"><span class="t">${esc(t.toLocaleDateString([], { month: "short", day: "numeric" }))} ${esc(t.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }))}</span>
        <span class="r ${esc(h.result)}">${esc(String(h.result).replace("_", " "))}</span><span>${esc(what)}${h.note ? ` <span class="lbl">(${esc(h.note)})</span>` : ""}</span></div>`;
    });
    return rows.join("") || `<div class="hint">Nothing has run yet.</div>`;
  }

  render() {
    const body = this.root.querySelector("[data-panel]");
    if (!body) return;
    const scroller = this.root.querySelector(".dlg");
    const top = scroller?.scrollTop;
    body.innerHTML = this.html();
    if (scroller) scroller.scrollTop = top;
    this.bind();
  }

  bind() {
    const $$ = (sel) => this.root.querySelectorAll(sel);
    const d = this.d;
    const prog = (id) => (d.programs || []).find((p) => p.id === id);
    const zone = (id) => (d.zones || []).find((z) => z.id === id);
    $$("[data-tab]").forEach((b) => (b.onclick = () => {
      this.tab = b.dataset.tab;
      this.render();
    }));
    $$("[data-close]").forEach((b) => (b.onclick = () => this.host._closePopup?.()));
    $$("[data-stopall]").forEach((b) => (b.onclick = () => this.ws({ type: `${DOMAIN}/stop` })));
    $$("[data-zrun]").forEach((b) => (b.onclick = () => {
      const z = zone(b.dataset.zrun);
      const s = zoneStatus(d, z.id, this.hass?.states?.[z.entity]?.state, hub.now());
      const busy = s.kind === "running" || s.kind === "queued" || s.kind === "external";
      this.ws({ type: `${DOMAIN}/${busy ? "stop" : "run"}`, zone: z.id });
    }));
    $$("[data-prun]").forEach((b) => (b.onclick = () => this.ws({ type: `${DOMAIN}/run`, program: b.dataset.prun })));
    $$("[data-pexp]").forEach((b) => (b.onclick = () => {
      const id = b.dataset.pexp;
      this.open.has(id) ? this.open.delete(id) : this.open.add(id);
      this.render();
    }));
    if (!d.admin) return;
    // steppers
    $$("[data-step]").forEach((b) => (b.onclick = () => {
      const [key, dir] = b.dataset.step.split("|");
      const el = this.root.querySelector(`[data-val="${key}"]`);
      const parts = key.split(":");
      const raw = el.dataset.raw === "" ? null : Number(el.dataset.raw);
      const step = { zmin: 1, zmax: 5, pz: 1, rainprob: 5, freeze: 1, gap: 5 }[parts[0]] || 1;
      const v = (raw ?? (parts[0] === "freeze" ? 40 : 0)) + step * Number(dir);
      if (parts[0] === "zmin") this.save("zone", { id: parts[1], minutes: Math.max(1, v) });
      else if (parts[0] === "zmax") this.save("zone", { id: parts[1], max_minutes: Math.max(1, v) });
      else if (parts[0] === "pz") {
        const p = prog(parts[1]);
        const order = (d.zones || []).map((z) => z.id);
        const steps = (p.zones || []).filter((s) => s.zone !== parts[2]);
        const z = zone(parts[2]);
        const mins = Math.min(Math.max(1, v), z?.max_minutes || 240);
        if (mins > 0) steps.push({ zone: parts[2], minutes: mins });
        steps.sort((a, b) => order.indexOf(a.zone) - order.indexOf(b.zone));
        this.save("program", { id: p.id, zones: steps });
      } else if (parts[0] === "rainprob") this.save("settings", { rain_probability: Math.min(100, Math.max(0, v)) });
      else if (parts[0] === "freeze") this.save("settings", { freeze_temp: v });
      else if (parts[0] === "gap") this.save("settings", { gap_seconds: Math.max(0, v) });
    }));
    $$("[data-pzon]").forEach((b) => (b.onclick = () => {
      const [pid, zid] = b.dataset.pzon.split(":");
      const p = prog(pid);
      const z = zone(zid);
      const order = (d.zones || []).map((x) => x.id);
      const has = (p.zones || []).some((s) => s.zone === zid);
      const steps = (p.zones || []).filter((s) => s.zone !== zid);
      if (!has) steps.push({ zone: zid, minutes: Math.min(z?.minutes || 10, z?.max_minutes || 240) });
      steps.sort((a, c) => order.indexOf(a.zone) - order.indexOf(c.zone));
      this.save("program", { id: p.id, zones: steps });
    }));
    $$("[data-addzone]").forEach((b) => (b.onclick = () => {
      const sel = this.root.querySelector("[data-newzone]");
      if (sel?.value) this.ws({ type: `${DOMAIN}/zone/ensure`, entity: sel.value });
    }));
    $$("[data-zdel]").forEach((b) => (b.onclick = () => {
      const z = zone(b.dataset.zdel);
      if (confirm(`Remove the zone "${z.name}"? It is also taken out of every schedule.`)) {
        this.ws({ type: `${DOMAIN}/delete`, kind: "zone", item: z.id });
      }
    }));
    const seasonal = this.root.querySelector("[data-seasonal]");
    if (seasonal) {
      seasonal.oninput = () => (this.root.querySelector("[data-seasonalv]").textContent = `${seasonal.value}%`);
      seasonal.onchange = () => this.save("settings", { seasonal: Number(seasonal.value) });
    }
    $$("[data-addprog]").forEach((b) => (b.onclick = async () => {
      const p = await this.save("program", { name: "Lawn", zones: (d.zones || []).map((z) => ({ zone: z.id, minutes: z.minutes || 10 })) });
      if (p) {
        this.open.add(p.id);
        this.render();
      }
    }));
    $$("[data-pen]").forEach((b) => (b.onclick = () => this.save("program", { id: b.dataset.pen, enabled: !prog(b.dataset.pen).enabled })));
    $$("[data-pname]").forEach((i) => (i.onchange = () => this.save("program", { id: i.dataset.pname, name: i.value })));
    $$("[data-pmode]").forEach((s) => (s.onchange = () => this.save("program", { id: s.dataset.pmode, interval_days: Number(s.value) })));
    $$("[data-pday]").forEach((b) => (b.onclick = () => {
      const [id, day] = b.dataset.pday.split(":");
      const days = new Set(prog(id).days || []);
      days.has(+day) ? days.delete(+day) : days.add(+day);
      this.save("program", { id, days: [...days] });
    }));
    $$("[data-pstart]").forEach((i) => (i.onchange = () => {
      const [id, idx] = i.dataset.pstart.split(":");
      const starts = [...(prog(id).starts || [])];
      if (i.value) starts[+idx] = i.value;
      this.save("program", { id, starts });
    }));
    $$("[data-pdelstart]").forEach((b) => (b.onclick = () => {
      const [id, idx] = b.dataset.pdelstart.split(":");
      const starts = [...(prog(id).starts || [])];
      starts.splice(+idx, 1);
      this.save("program", { id, starts });
    }));
    $$("[data-paddstart]").forEach((b) => (b.onclick = () => {
      const p = prog(b.dataset.paddstart);
      this.save("program", { id: p.id, starts: [...(p.starts || []), "19:00"] });
    }));
    $$("[data-pdel]").forEach((b) => (b.onclick = () => {
      if (confirm(`Delete the schedule "${prog(b.dataset.pdel).name}"?`)) {
        this.open.delete(b.dataset.pdel);
        this.ws({ type: `${DOMAIN}/delete`, kind: "program", item: b.dataset.pdel });
      }
    }));
    $$("[data-delay]").forEach((b) => (b.onclick = () => this.save("rain_delay", { hours: Number(b.dataset.delay) })));
    $$("[data-set]").forEach((s) => (s.onchange = () => this.save("settings", { [s.dataset.set]: s.value })));
    $$("[data-notify]").forEach((b) => (b.onclick = () => {
      const cur = new Set(d.settings?.notify || []);
      cur.has(b.dataset.notify) ? cur.delete(b.dataset.notify) : cur.add(b.dataset.notify);
      this.save("settings", { notify: [...cur] });
    }));
  }
}

function stepper(key, value, unit, enabled, cls) {
  const dis = enabled ? "" : "disabled";
  const v = value == null || value === "" ? "off" : `${Number(value)}${unit === "°" || unit === "%" ? "" : " "}${unit}`;
  return `<span class="st ${cls}"><button class="sb" data-step="${key}|-1" ${dis} title="Less"><ha-icon icon="mdi:minus"></ha-icon></button>
    <span class="sv" data-val="${key}" data-raw="${value ?? ""}">${esc(v)}</span>
    <button class="sb" data-step="${key}|1" ${dis} title="More"><ha-icon icon="mdi:plus"></ha-icon></button></span>`;
}

class SprinklerControlSettingsCard extends Base {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._onHub = () => this._refresh();
  }

  static getStubConfig() {
    return { display: "tile" };
  }

  static getConfigElement() {
    return document.createElement("sprinkler-control-settings-card-editor");
  }

  setConfig(config) {
    this._config = { display: "tile", title: "Sprinklers", ...(config || {}) };
    this._built = false;
    this._render();
  }

  getCardSize() {
    return this._config?.display === "full" ? 8 : 1;
  }

  getGridOptions() {
    if (this._config?.display === "full") return { columns: 12, min_columns: 6, rows: "auto" };
    return { columns: 6, min_columns: 4, rows: 1 };
  }

  set hass(hass) {
    setHouseZone(hass);
    this._hass = hass;
    hub.connect(hass);
    if (!this._built) this._render();
  }

  connectedCallback() {
    hub.listeners.add(this._onHub);
    this._timer = setInterval(() => this._refresh(), 1000);
    this._render();
  }

  disconnectedCallback() {
    hub.listeners.delete(this._onHub);
    clearInterval(this._timer);
    this._closePopup();
  }

  _refresh() {
    if (this._config?.display === "full") this._panel?.tick();
    else this._renderTile();
    this._popPanel?.tick();
  }

  _render() {
    if (!this._config) return;
    const full = this._config.display === "full";
    if (full) {
      this.shadowRoot.innerHTML = `<style>${SET_CSS}${this._look()}</style><ha-card class="full"><div data-panel></div></ha-card>`;
      this._panel = new SettingsPanel(this.shadowRoot, this, { title: this._config.title });
      this._panel.render();
    } else {
      this.shadowRoot.innerHTML = `<style>${SET_CSS}${this._look()}</style><ha-card><button class="btn" data-open aria-haspopup="dialog">
        <ha-icon icon="mdi:sprinkler-variant"></ha-icon><span class="tn"></span></button></ha-card>`;
      this.shadowRoot.querySelector("[data-open]").onclick = () => this._openPopup();
      this._renderTile();
    }
    this._built = true;
  }

  /** Styles of the chosen look; empty = follow the Home Assistant theme. */
  _look() {
    return this._config.look === "dusk" ? DUSK_CSS : "";
  }

  _renderTile() {
    const tn = this.shadowRoot.querySelector(".tn");
    if (!tn) return;
    tn.textContent = this._config.title;
    const btn = this.shadowRoot.querySelector(".btn");
    // Status goes in the hover text only, so the button looks like the Climate Settings one.
    const s = hub.data ? systemStatus(hub.data, hub.now()) : { text: hub.error ? "Integration not set up" : "Loading…", on: false };
    btn.title = `${this._config.title}: ${s.text}`;
    btn.classList.toggle("on", s.on);
  }

  _openPopup() {
    if (this._pop) return;
    const pop = document.createElement("div");
    pop.attachShadow({ mode: "open" });
    pop.shadowRoot.innerHTML = `<style>${SET_CSS}${POP_CSS}${this._look()}</style><div class="back"></div>
      <div class="dlg" role="dialog" aria-modal="true" aria-label="${esc(this._config.title)}"><div data-panel></div></div>`;
    pop.shadowRoot.querySelector(".back").onclick = () => this._closePopup();
    this._key = (ev) => ev.key === "Escape" && this._closePopup();
    window.addEventListener("keydown", this._key);
    document.body.appendChild(pop);
    this._pop = pop;
    this._popPanel = new SettingsPanel(pop.shadowRoot, this, { closable: true, title: this._config.title });
    this._popPanel.render();
  }

  _closePopup() {
    if (!this._pop) return;
    window.removeEventListener("keydown", this._key);
    this._pop.remove();
    this._pop = null;
    this._popPanel = null;
  }
}

/* ------------------------------------------------------------------ */
/* Visual editors                                                      */
/* ------------------------------------------------------------------ */

class FormEditor extends Base {
  setConfig(config) {
    this._config = config;
    this._render();
  }

  set hass(hass) {
    setHouseZone(hass);
    this._hass = hass;
    this._render();
  }

  _render() {
    if (!this._hass || !this._config) return;
    if (!this._form) {
      this._form = document.createElement("ha-form");
      this._form.computeLabel = (s) => this.constructor.labels[s.name];
      this._form.addEventListener("value-changed", (ev) => {
        this.dispatchEvent(new CustomEvent("config-changed", { detail: { config: ev.detail.value }, bubbles: true, composed: true }));
      });
      this.appendChild(this._form);
    }
    this._form.hass = this._hass;
    this._form.data = this._config;
    this._form.schema = this.constructor.schema;
  }
}

class SprinklerControlCardEditor extends FormEditor {
  static labels = { entity: "Valve", name: "Name (optional)", icon: "Icon (optional)", vertical: "Vertical (icon above the name)", hide_state: "Hide the status line" };
  static schema = [
    { name: "entity", required: true, selector: { entity: { domain: ["valve", "switch"] } } },
    { name: "name", selector: { text: {} } },
    { name: "icon", selector: { icon: {} } },
    { name: "vertical", default: true, selector: { boolean: {} } },
    { name: "hide_state", selector: { boolean: {} } },
  ];
}

class SprinklerControlSettingsCardEditor extends FormEditor {
  static labels = { display: "Display", look: "Look", title: "Title" };
  static schema = [
    { name: "display", selector: { select: { mode: "dropdown", options: [
      { value: "tile", label: "Button that opens the settings" },
      { value: "full", label: "Everything in the card" }] } } },
    { name: "look", default: "theme", selector: { select: { mode: "dropdown", options: [
      { value: "theme", label: "Home Assistant theme" },
      { value: "dusk", label: "Dusk (charcoal and gold, like the Dusk Dashboard card)" }] } } },
    { name: "title", selector: { text: {} } },
  ];
}

if (typeof customElements !== "undefined") {
  const define = (n, c) => customElements.get(n) || customElements.define(n, c);
  define("sprinkler-control-card", SprinklerControlCard);
  define("sprinkler-control-settings-card", SprinklerControlSettingsCard);
  define("sprinkler-control-card-editor", SprinklerControlCardEditor);
  define("sprinkler-control-settings-card-editor", SprinklerControlSettingsCardEditor);
  window.customCards = window.customCards || [];
  for (const c of [
    { type: "sprinkler-control-card", name: "Sprinkler Zone", description: "Tap to water a zone, tap again to stop." },
    { type: "sprinkler-control-settings-card", name: "Sprinkler Settings", description: "All zones, schedules and rain rules." },
  ]) {
    if (!window.customCards.some((x) => x.type === c.type)) window.customCards.push({ ...c, preview: false });
  }
  console.info(`%c SPRINKLER-CONTROL %c ${VERSION} `, "background:#2f7fd6;color:#fff;border-radius:3px 0 0 3px", "background:#333;color:#fff;border-radius:0 3px 3px 0");
}
