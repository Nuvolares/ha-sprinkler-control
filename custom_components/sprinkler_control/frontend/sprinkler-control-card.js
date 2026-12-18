/*
 * Sprinkler Control Card (served by the sprinkler_control integration)
 *
 *   type: custom:sprinkler-control-card
 *   entity: valve.sprinkler_zone_1     # the zone's valve (or switch)
 *   name: Front Lawn                   # optional, else the zone name
 *
 * Tap: water this zone for its default minutes (tap again to stop).
 * Long-press (or right-click): settings for the zone, the schedules, the rain rules and history.
 */

const VERSION = "0.1.1";
const DOMAIN = "sprinkler_control";
const DAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
const HOLD_MS = 500;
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

export function fmtNext(iso, now = new Date()) {
  const d = new Date(iso);
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const day0 = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diff = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - day0) / 86400000);
  if (diff === 0) return `Today ${time}`;
  if (diff === 1) return `Tomorrow ${time}`;
  if (diff < 7) return `${d.toLocaleDateString([], { weekday: "short" })} ${time}`;
  return `${d.toLocaleDateString([], { month: "short", day: "numeric" })} ${time}`;
}

/**
 * What the tile shows for a zone.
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

/* ------------------------------------------------------------------ */
/* One shared subscription for every card on the page                 */
/* ------------------------------------------------------------------ */

const hub = {
  data: null,
  skew: 0,
  now() {
    return Date.now() / 1000 + (this.skew || 0);
  },
  listeners: new Set(),
  unsub: null,
  conn: null,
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
      this.error = null;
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

const CARD_CSS = `
:host { display: block; height: 100%; }
ha-card {
  height: 100%; box-sizing: border-box; cursor: pointer; user-select: none; -webkit-user-select: none;
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; padding: 12px 8px;
  background: rgba(38, 40, 52, 0.55); backdrop-filter: blur(20px) saturate(1.6); -webkit-backdrop-filter: blur(20px) saturate(1.6);
  border: 0.5px solid rgba(255,255,255,0.14); border-radius: 18px; --ha-card-border-width: 0px;
  box-shadow: 0 8px 32px rgba(0,0,0,0.4), 0 1px 0 rgba(255,255,255,0.06) inset;
  transition: box-shadow .15s ease, border-color .15s ease, transform .1s ease; -webkit-tap-highlight-color: transparent;
}
ha-card:hover { border-color: rgba(106,116,211,0.45); box-shadow: 0 12px 40px rgba(0,0,0,0.5); }
ha-card.pressed { transform: scale(0.972); box-shadow: 0 3px 14px rgba(0,0,0,0.35); }
.ring { position: relative; width: 44px; height: 44px; }
.ring svg { position: absolute; inset: 0; transform: rotate(-90deg); }
.ring circle { fill: none; stroke-width: 3; }
.ring .track { stroke: transparent; }
.ring .bar { stroke: #4fa3f7; stroke-linecap: round; transition: stroke-dashoffset 1s linear; }
.icon { position: absolute; inset: 4px; border-radius: 50%; display: grid; place-items: center;
  background: color-mix(in srgb, var(--state-icon-color, #8a8fa3) 18%, transparent); color: var(--secondary-text-color); }
.icon ha-icon { --mdc-icon-size: 22px; }
.running .icon { background: rgba(79,163,247,0.22); color: #4fa3f7; }
.running .ring .track { stroke: rgba(79,163,247,0.18); }
.running .icon ha-icon { animation: spray 1.6s ease-in-out infinite; }
.queued .icon, .external .icon { background: rgba(79,163,247,0.12); color: #4fa3f7; }
.unavailable { opacity: .55; }
@keyframes spray { 0%,100% { transform: scale(1); } 50% { transform: scale(1.12); } }
.name { font-weight: 500; font-size: 14px; color: var(--primary-text-color); text-align: center; line-height: 1.2;
  max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sub { font-size: 12px; color: var(--secondary-text-color); text-align: center; max-width: 100%;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.running .sub { color: #4fa3f7; }
.warn { font-size: 11px; color: var(--error-color, #db4437); text-align: center; }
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
    this._zone = null;
    this._render();
  }

  getCardSize() {
    return 2;
  }

  getGridOptions() {
    return { columns: 4, rows: 2, min_columns: 3, min_rows: 2 };
  }

  set hass(hass) {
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
    const d = hub.data;
    return d?.zones?.find((z) => z.entity === this._config.entity) || null;
  }

  async _ensureZone() {
    let z = this._zoneRec();
    if (z) return z;
    z = await this._hass.callWS({ type: `${DOMAIN}/zone/ensure`, entity: this._config.entity });
    return z;
  }

  _build() {
    this.shadowRoot.innerHTML = `<style>${CARD_CSS}</style>
      <ha-card>
        <div class="ring"><svg viewBox="0 0 44 44"><circle class="track" cx="22" cy="22" r="20.5"></circle>
          <circle class="bar" cx="22" cy="22" r="20.5"></circle></svg>
          <div class="icon"><ha-icon></ha-icon></div></div>
        <div class="name"></div><div class="sub"></div><div class="warn" hidden></div>
      </ha-card>`;
    const card = this.shadowRoot.querySelector("ha-card");
    let holdTimer = null;
    let held = false;
    const down = (ev) => {
      if (ev.button && ev.button !== 0) return;
      held = false;
      card.classList.add("pressed");
      holdTimer = setTimeout(() => {
        held = true;
        card.classList.remove("pressed");
        navigator.vibrate?.(30);
        this._openDialog();
      }, HOLD_MS);
    };
    const cancel = () => {
      clearTimeout(holdTimer);
      card.classList.remove("pressed");
    };
    card.addEventListener("pointerdown", down);
    card.addEventListener("pointerleave", cancel);
    card.addEventListener("pointercancel", cancel);
    card.addEventListener("pointerup", () => {
      cancel();
      if (!held) this._tap();
    });
    card.addEventListener("contextmenu", (ev) => {
      ev.preventDefault();
      cancel();
      held = true;
      this._openDialog();
    });
    this._els = {
      card,
      bar: this.shadowRoot.querySelector(".bar"),
      icon: this.shadowRoot.querySelector("ha-icon"),
      name: this.shadowRoot.querySelector(".name"),
      sub: this.shadowRoot.querySelector(".sub"),
      warn: this.shadowRoot.querySelector(".warn"),
    };
  }

  async _tap() {
    if (!this._hass) return;
    try {
      const zone = await this._ensureZone();
      const s = zoneStatus(hub.data, zone.id, this._hass.states[this._config.entity]?.state, hub.now());
      if (s.kind === "unavailable") return;
      if (s.kind === "running" || s.kind === "queued" || s.kind === "external") {
        await this._hass.callWS({ type: `${DOMAIN}/stop`, zone: zone.id });
      } else {
        await this._hass.callWS({ type: `${DOMAIN}/run`, zone: zone.id });
      }
    } catch (err) {
      this._flash(err?.message || String(err));
    }
  }

  _flash(msg) {
    this._err = msg;
    clearTimeout(this._errT);
    this._errT = setTimeout(() => {
      this._err = null;
      this._render();
    }, 5000);
    this._render();
  }

  async _openDialog() {
    if (!this._hass) return;
    try {
      const zone = await this._ensureZone();
      const dlg = document.createElement("sprinkler-control-dialog");
      dlg.open(this._hass, zone.id);
      document.body.appendChild(dlg);
    } catch (err) {
      this._flash(err?.message || String(err));
    }
  }

  _render() {
    if (!this._config) return;
    if (!this._els) this._build();
    const hass = this._hass;
    const e = this._els;
    const state = hass?.states?.[this._config.entity];
    const zone = this._zoneRec();
    const name = this._config.name || zone?.name || state?.attributes?.friendly_name || this._config.entity;
    const s = zone
      ? zoneStatus(hub.data, zone.id, state?.state, hub.now())
      : { kind: state?.state === "unavailable" ? "unavailable" : "idle", text: state ? (state.state === "open" || state.state === "on" ? "Open" : "Off") : "Unknown entity", progress: 0 };
    e.card.className = s.kind;
    e.icon.setAttribute("icon", this._config.icon || zone?.icon || "mdi:sprinkler-variant");
    e.name.textContent = name;
    e.sub.textContent = s.text;
    const circ = 2 * Math.PI * 20.5;
    e.bar.style.strokeDasharray = `${circ}`;
    e.bar.style.strokeDashoffset = `${circ * (1 - (s.kind === "running" ? s.progress : 0))}`;
    const warn = this._err || (hub.error && !hub.data ? "Sprinkler Control integration not set up" : "");
    e.warn.hidden = !warn;
    e.warn.textContent = warn;
  }
}

/* ------------------------------------------------------------------ */
/* Settings dialog (lives on document.body, above every dashboard)    */
/* ------------------------------------------------------------------ */

const DLG_CSS = `
:host { position: fixed; inset: 0; z-index: 9999; display: flex; align-items: center; justify-content: center;
  font-family: var(--ha-font-family-body, Roboto, sans-serif); color: var(--primary-text-color, #e8e8ef); }
.scrim { position: absolute; inset: 0; background: rgba(5,8,20,0.55); backdrop-filter: blur(6px); -webkit-backdrop-filter: blur(6px); }
.panel { position: relative; width: min(560px, 94vw); max-height: 88vh; display: flex; flex-direction: column;
  background: rgba(30, 32, 44, 0.92); backdrop-filter: blur(24px) saturate(1.6); -webkit-backdrop-filter: blur(24px) saturate(1.6);
  border: 0.5px solid rgba(255,255,255,0.14); border-radius: 20px; box-shadow: 0 20px 60px rgba(0,0,0,0.55); overflow: hidden; }
header { display: flex; align-items: center; gap: 10px; padding: 16px 18px 8px; }
header h2 { margin: 0; font-size: 18px; font-weight: 600; flex: 1; }
header ha-icon { color: #4fa3f7; }
.x { background: none; border: 0; color: inherit; cursor: pointer; padding: 6px; border-radius: 50%; }
.x:hover { background: rgba(255,255,255,0.08); }
nav { display: flex; gap: 4px; padding: 4px 14px 10px; border-bottom: 1px solid rgba(255,255,255,0.08); }
nav button { flex: 1; background: none; border: 0; color: var(--secondary-text-color, #a0a4b8); font: inherit; font-size: 13px;
  padding: 8px 6px; border-radius: 10px; cursor: pointer; }
nav button.on { background: rgba(106,116,211,0.22); color: var(--primary-text-color, #fff); font-weight: 600; }
main { overflow-y: auto; padding: 14px 18px 18px; display: flex; flex-direction: column; gap: 14px; }
.row { display: flex; align-items: center; gap: 10px; justify-content: space-between; }
.row label, .lbl { font-size: 13px; color: var(--secondary-text-color, #a0a4b8); }
.hint { font-size: 12px; color: var(--secondary-text-color, #a0a4b8); opacity: .85; margin-top: -8px; }
input[type=text], input[type=time], input[type=number], select {
  font: inherit; font-size: 14px; color: inherit; background: rgba(255,255,255,0.06); border: 1px solid rgba(255,255,255,0.12);
  border-radius: 10px; padding: 8px 10px; min-width: 0; color-scheme: dark; }
input[type=text] { flex: 1; }
select { flex: 1; max-width: 60%; }
.step { display: inline-flex; align-items: center; gap: 4px; background: rgba(255,255,255,0.06); border-radius: 12px; padding: 2px; }
.step button { width: 32px; height: 32px; border-radius: 10px; border: 0; background: none; color: inherit; font-size: 18px; cursor: pointer; }
.step button:hover { background: rgba(255,255,255,0.1); }
.step span { min-width: 64px; text-align: center; font-weight: 600; font-size: 14px; }
.chips { display: flex; flex-wrap: wrap; gap: 6px; }
.chip { border: 1px solid rgba(255,255,255,0.14); background: rgba(255,255,255,0.04); color: inherit; font: inherit; font-size: 13px;
  padding: 6px 12px; border-radius: 999px; cursor: pointer; }
.chip.on { background: rgba(79,163,247,0.25); border-color: rgba(79,163,247,0.6); }
.chip.day { width: 38px; padding: 6px 0; text-align: center; }
.btn { border: 0; border-radius: 12px; padding: 9px 14px; font: inherit; font-size: 14px; font-weight: 600; cursor: pointer;
  background: rgba(106,116,211,0.35); color: #fff; }
.btn.blue { background: #2f7fd6; }
.btn.red { background: rgba(219,68,55,0.85); }
.btn.ghost { background: rgba(255,255,255,0.08); color: inherit; font-weight: 500; }
.btn:disabled { opacity: .45; cursor: default; }
.box { background: rgba(255,255,255,0.04); border: 0.5px solid rgba(255,255,255,0.1); border-radius: 14px; padding: 12px;
  display: flex; flex-direction: column; gap: 10px; }
.box.off { opacity: .6; }
.box h3 { margin: 0; font-size: 15px; font-weight: 600; flex: 1; }
.sum { font-size: 12px; color: var(--secondary-text-color, #a0a4b8); }
.zl { display: flex; align-items: center; gap: 8px; }
.zl .n { flex: 1; font-size: 14px; }
.zl input[type=number] { width: 64px; }
.toggle { position: relative; width: 40px; height: 22px; flex: none; appearance: none; -webkit-appearance: none; margin: 0;
  border-radius: 999px; background: rgba(255,255,255,0.18); cursor: pointer; transition: background .15s; }
.toggle::after { content: ""; position: absolute; top: 3px; left: 3px; width: 16px; height: 16px; border-radius: 50%; background: #fff; transition: left .15s; }
.toggle:checked { background: #2f7fd6; }
.toggle:checked::after { left: 21px; }
input[type=range] { flex: 1; accent-color: #4fa3f7; }
.hist { display: flex; gap: 10px; font-size: 13px; padding: 6px 0; border-bottom: 1px solid rgba(255,255,255,0.06); }
.hist .t { color: var(--secondary-text-color, #a0a4b8); width: 92px; flex: none; }
.hist .r { width: 74px; flex: none; font-weight: 600; text-transform: capitalize; }
.r.skipped, .r.failed, .r.safety_close { color: #f7a23b; }
.err { background: rgba(219,68,55,0.18); color: #ff8a80; border-radius: 10px; padding: 8px 12px; font-size: 13px; }
.ro { font-size: 12px; color: #f7a23b; }
.ver { text-align: right; font-size: 11px; opacity: .5; }
`;

class SprinklerControlDialog extends Base {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._tab = "zone";
    this._onHub = () => this._renderLive();
    this._expanded = new Set();
  }

  open(hass, zoneId) {
    this._hass = hass;
    this._zoneId = zoneId;
  }

  connectedCallback() {
    hub.listeners.add(this._onHub);
    this._key = (ev) => ev.key === "Escape" && this.remove();
    window.addEventListener("keydown", this._key);
    this._timer = setInterval(() => this._renderLive(), 1000);
    this._render();
  }

  disconnectedCallback() {
    hub.listeners.delete(this._onHub);
    window.removeEventListener("keydown", this._key);
    clearInterval(this._timer);
  }

  get d() {
    return hub.data || {};
  }

  get zone() {
    return (this.d.zones || []).find((z) => z.id === this._zoneId) || {};
  }

  async _ws(msg) {
    try {
      this._error = null;
      return await this._hass.callWS(msg);
    } catch (err) {
      this._error = err?.message || String(err);
      this._render();
      return null;
    }
  }

  _save(kind, data) {
    return this._ws({ type: `${DOMAIN}/save`, kind, data });
  }

  /** Only refresh the live bits (status, history) unless nothing is being edited. */
  _renderLive() {
    const active = this.shadowRoot.activeElement;
    if (active && (active.tagName === "INPUT" || active.tagName === "SELECT")) {
      this._renderStatus();
      return;
    }
    this._render();
  }

  _renderStatus() {
    const el = this.shadowRoot.querySelector("#status");
    if (!el) return;
    const st = this._hass.states[this.zone.entity]?.state;
    el.textContent = zoneStatus(this.d, this._zoneId, st, hub.now()).text;
  }

  _render() {
    const d = this.d;
    const z = this.zone;
    const admin = !!d.admin;
    const tabs = [["zone", "Zone"], ["schedules", "Schedules"], ["rules", "Rain & rules"], ["history", "History"]];
    const scroll = this.shadowRoot.querySelector("main")?.scrollTop || 0;
    this.shadowRoot.innerHTML = `<style>${DLG_CSS}</style>
      <div class="scrim"></div>
      <div class="panel" role="dialog" aria-modal="true">
        <header><ha-icon icon="${z.icon || "mdi:sprinkler-variant"}"></ha-icon><h2>${esc(z.name || "Sprinkler")}</h2>
          <button class="x" id="close" aria-label="Close"><ha-icon icon="mdi:close"></ha-icon></button></header>
        <nav>${tabs.map(([k, l]) => `<button data-tab="${k}" class="${this._tab === k ? "on" : ""}">${l}</button>`).join("")}</nav>
        <main>
          ${this._error ? `<div class="err">${esc(this._error)}</div>` : ""}
          ${admin ? "" : `<div class="ro">Only an administrator can change settings.</div>`}
          ${this[`_tab_${this._tab}`](d, z, admin)}
          <div class="ver">Sprinkler Control ${esc(d.version || VERSION)}</div>
        </main>
      </div>`;
    this.shadowRoot.querySelector("main").scrollTop = scroll;
    this.shadowRoot.querySelector(".scrim").onclick = () => this.remove();
    this.shadowRoot.querySelector("#close").onclick = () => this.remove();
    this.shadowRoot.querySelectorAll("nav button").forEach((b) => (b.onclick = () => {
      this._tab = b.dataset.tab;
      this._render();
    }));
    this._bind(admin);
    this._renderStatus();
  }

  /* ---------------- Zone tab ---------------- */
  _tab_zone(d, z, admin) {
    const running = d.state?.current?.zone === z.id || (d.state?.queue || []).some((q) => q.zone === z.id);
    const quick = [5, 10, 15, 20, 30].filter((m) => m <= (z.max_minutes || 30));
    return `
      <div class="box"><div class="row"><div class="lbl">Status</div><div id="status"></div></div>
        <div class="row"><div class="lbl">Run now</div>
          <div class="chips">${quick.map((m) => `<button class="chip" data-run="${m}">${m} min</button>`).join("")}</div></div>
        ${running ? `<button class="btn red" id="stop">Stop</button>` : ""}
      </div>
      <div class="row"><label>Name</label><input type="text" id="zname" value="${esc(z.name || "")}" ${admin ? "" : "disabled"}></div>
      <div class="row"><label>Tap waters for</label>${stepper("zmin", z.minutes, "min", admin)}</div>
      <div class="row"><label>Never longer than</label>${stepper("zmax", z.max_minutes, "min", admin)}</div>
      <div class="hint">Safety limit: this zone is closed after this time, also when it was opened somewhere else.</div>
      <div class="row"><label>Valve</label><span class="sum">${esc(z.entity || "")}</span></div>`;
  }

  /* ---------------- Schedules tab ---------------- */
  _tab_schedules(d, z, admin) {
    const s = d.settings || {};
    const progs = d.programs || [];
    return `
      <div class="box"><div class="row"><label>Seasonal adjustment</label><b id="seasonalv">${s.seasonal ?? 100}%</b></div>
        <input type="range" id="seasonal" min="0" max="200" step="5" value="${s.seasonal ?? 100}" ${admin ? "" : "disabled"}>
        <div class="hint" style="margin-top:0">Scales every scheduled duration (e.g. 60% in spring, 120% in a heat wave).</div></div>
      ${progs.map((p) => this._program(p, d, admin)).join("") || `<div class="sum">No schedules yet.</div>`}
      ${admin ? `<button class="btn ghost" id="addprog">+ New schedule with this zone</button>` : ""}`;
  }

  _program(p, d, admin) {
    const open = this._expanded.has(p.id);
    const next = d.state?.next?.[p.id];
    const desc = d.state?.describe?.[p.id] || "";
    const total = (p.zones || []).reduce((a, s) => a + Number(s.minutes || 0), 0);
    const dis = admin ? "" : "disabled";
    const head = `<div class="row"><input type="checkbox" class="toggle" data-pen="${p.id}" ${p.enabled ? "checked" : ""} ${dis}>
        <h3 data-pexp="${p.id}" style="cursor:pointer">${esc(p.name)}</h3>
        <button class="x" data-pexp="${p.id}" aria-label="Edit"><ha-icon icon="mdi:${open ? "chevron-up" : "chevron-down"}"></ha-icon></button></div>
      <div class="sum">${esc(desc)} · ${total} min${next ? ` · next ${esc(fmtNext(next))}` : ""}</div>`;
    if (!open) return `<div class="box ${p.enabled ? "" : "off"}">${head}</div>`;
    const interval = Number(p.interval_days || 0);
    const steps = Object.fromEntries((p.zones || []).map((s) => [s.zone, s.minutes]));
    return `<div class="box ${p.enabled ? "" : "off"}">${head}
      <div class="row"><label>Name</label><input type="text" data-pname="${p.id}" value="${esc(p.name)}" ${dis}></div>
      <div class="row"><label>Repeat</label><select data-pmode="${p.id}" ${dis}>
          <option value="0" ${interval ? "" : "selected"}>On these days</option>
          ${[1, 2, 3, 4, 5, 7].map((n) => `<option value="${n}" ${interval === n ? "selected" : ""}>${n === 1 ? "Every day" : `Every ${n} days`}</option>`).join("")}
        </select></div>
      ${interval ? "" : `<div class="chips">${DAYS.map((dn, i) => `<button class="chip day ${(p.days || []).includes(i) ? "on" : ""}" data-pday="${p.id}:${i}" ${dis}>${dn}</button>`).join("")}</div>`}
      <div class="row"><label>Start times</label><div class="chips">
        ${(p.starts || []).map((t, i) => `<input type="time" data-pstart="${p.id}:${i}" value="${t}" ${dis}>`).join("")}
        ${admin && (p.starts || []).length < 6 ? `<button class="chip" data-paddstart="${p.id}">+</button>` : ""}</div></div>
      <div class="lbl">Zones (minutes; empty = not in this schedule)</div>
      ${(d.zones || []).map((zz) => `<div class="zl"><span class="n">${esc(zz.name)}</span>
          <input type="number" min="0" max="${zz.max_minutes || 240}" placeholder="–" data-pzone="${p.id}:${zz.id}" value="${steps[zz.id] ?? ""}" ${dis}> min</div>`).join("")}
      <div class="row"><button class="btn blue" data-prun="${p.id}">Run now</button>
        ${admin ? `<button class="btn ghost" data-pdel="${p.id}">Delete</button>` : ""}</div>
    </div>`;
  }

  /* ---------------- Rules tab ---------------- */
  _tab_rules(d, z, admin) {
    const s = d.settings || {};
    const o = d.options || {};
    const dis = admin ? "" : "disabled";
    const delayed = s.rain_delay_until && new Date(s.rain_delay_until) > new Date();
    const opt = (list, val, none) => `<option value="">${none}</option>` +
      (list || []).map((x) => `<option value="${esc(x.id)}" ${x.id === val ? "selected" : ""}>${esc(x.name)}</option>`).join("");
    return `
      <div class="box"><div class="row"><h3>Rain delay</h3><span class="sum">${delayed ? `until ${esc(fmtNext(s.rain_delay_until))}` : "off"}</span></div>
        <div class="chips">${[24, 48, 72, 168].map((h) => `<button class="chip" data-delay="${h}" ${dis}>${h < 168 ? `${h} h` : "1 week"}</button>`).join("")}
          ${delayed ? `<button class="chip" data-delay="0" ${dis}>Clear</button>` : ""}</div></div>
      <div class="box"><h3>Skip when it rains</h3>
        <div class="row"><label>Weather forecast</label><select data-set="weather" ${dis}>${opt(o.weather, s.weather, "Not used")}</select></div>
        <div class="row"><label>Skip at chance of rain ≥</label>${stepper("rainprob", s.rain_probability, "%", admin)}</div>
        <div class="row"><label>Rain sensor</label><select data-set="rain_sensor" ${dis}>${opt(o.rain_sensor, s.rain_sensor, "None")}</select></div></div>
      <div class="box"><h3>Skip when it is cold</h3>
        <div class="row"><label>Outdoor temperature</label><select data-set="temp_sensor" ${dis}>${opt(o.temp_sensor, s.temp_sensor, s.weather ? "From the weather forecast" : "None")}</select></div>
        <div class="row"><label>Skip at or below</label>${stepper("freeze", s.freeze_temp === "" ? null : s.freeze_temp, "°", admin)}</div></div>
      <div class="box"><h3>Notifications</h3><div class="hint" style="margin-top:0">Scheduled starts, skips and safety closes.</div>
        <div class="chips">${(o.notify || []).map((n) => `<button class="chip ${(s.notify || []).includes(n.id) ? "on" : ""}" data-notify="${esc(n.id)}" ${dis}>${esc(n.name)}</button>`).join("") || `<span class="sum">No Companion app phones found.</span>`}</div></div>
      <div class="row"><label>Pause between zones</label>${stepper("gap", s.gap_seconds, "s", admin)}</div>`;
  }

  /* ---------------- History tab ---------------- */
  _tab_history(d) {
    const zones = Object.fromEntries((d.zones || []).map((z) => [z.id, z.name]));
    const progs = Object.fromEntries((d.programs || []).map((p) => [p.id, p.name]));
    const rows = (d.state?.history || []).map((h) => {
      const t = new Date(h.time);
      const what = [h.program && progs[h.program], h.zone && zones[h.zone]].filter(Boolean).join(" · ");
      return `<div class="hist"><span class="t">${esc(t.toLocaleDateString([], { month: "short", day: "numeric" }))} ${esc(t.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }))}</span>
        <span class="r ${esc(h.result)}">${esc(String(h.result).replace("_", " "))}</span><span>${esc(what)}${h.note ? ` <span class="sum">(${esc(h.note)})</span>` : ""}</span></div>`;
    });
    return rows.join("") || `<div class="sum">Nothing has run yet.</div>`;
  }

  /* ---------------- events ---------------- */
  _bind(admin) {
    const $$ = (sel) => this.shadowRoot.querySelectorAll(sel);
    const prog = (id) => (this.d.programs || []).find((p) => p.id === id);
    $$("[data-run]").forEach((b) => (b.onclick = () => this._ws({ type: `${DOMAIN}/run`, zone: this._zoneId, minutes: Number(b.dataset.run) })));
    const stop = this.shadowRoot.querySelector("#stop");
    if (stop) stop.onclick = () => this._ws({ type: `${DOMAIN}/stop`, zone: this._zoneId });
    $$("[data-prun]").forEach((b) => (b.onclick = () => this._ws({ type: `${DOMAIN}/run`, program: b.dataset.prun })));
    $$("[data-pexp]").forEach((b) => (b.onclick = () => {
      const id = b.dataset.pexp;
      this._expanded.has(id) ? this._expanded.delete(id) : this._expanded.add(id);
      this._render();
    }));
    if (!admin) return;
    const z = this.zone;
    const name = this.shadowRoot.querySelector("#zname");
    if (name) name.onchange = () => this._save("zone", { id: z.id, name: name.value });
    bindStepper(this.shadowRoot, "zmin", 1, (v) => this._save("zone", { id: z.id, minutes: Math.max(1, v) }));
    bindStepper(this.shadowRoot, "zmax", 5, (v) => this._save("zone", { id: z.id, max_minutes: Math.max(1, v) }));
    const seasonal = this.shadowRoot.querySelector("#seasonal");
    if (seasonal) {
      seasonal.oninput = () => (this.shadowRoot.querySelector("#seasonalv").textContent = `${seasonal.value}%`);
      seasonal.onchange = () => this._save("settings", { seasonal: Number(seasonal.value) });
    }
    const add = this.shadowRoot.querySelector("#addprog");
    if (add) add.onclick = async () => {
      const p = await this._save("program", { name: `${z.name} schedule`, zones: [{ zone: z.id, minutes: z.minutes || 10 }] });
      if (p) this._expanded.add(p.id);
    };
    $$("[data-pen]").forEach((t) => (t.onchange = () => this._save("program", { id: t.dataset.pen, enabled: t.checked })));
    $$("[data-pname]").forEach((i) => (i.onchange = () => this._save("program", { id: i.dataset.pname, name: i.value })));
    $$("[data-pmode]").forEach((s) => (s.onchange = () => this._save("program", { id: s.dataset.pmode, interval_days: Number(s.value) })));
    $$("[data-pday]").forEach((b) => (b.onclick = () => {
      const [id, day] = b.dataset.pday.split(":");
      const days = new Set(prog(id).days || []);
      days.has(+day) ? days.delete(+day) : days.add(+day);
      this._save("program", { id, days: [...days] });
    }));
    $$("[data-pstart]").forEach((i) => (i.onchange = () => {
      const [id, idx] = i.dataset.pstart.split(":");
      const starts = [...(prog(id).starts || [])];
      if (i.value) starts[+idx] = i.value;
      else starts.splice(+idx, 1);
      this._save("program", { id, starts });
    }));
    $$("[data-paddstart]").forEach((b) => (b.onclick = () => {
      const p = prog(b.dataset.paddstart);
      this._save("program", { id: p.id, starts: [...(p.starts || []), "19:00"] });
    }));
    $$("[data-pzone]").forEach((i) => (i.onchange = () => {
      const [id, zid] = i.dataset.pzone.split(":");
      const steps = (prog(id).zones || []).filter((s) => s.zone !== zid);
      const v = Number(i.value);
      const all = (this.d.zones || []).map((zz) => zz.id);
      if (i.value !== "" && v > 0) steps.push({ zone: zid, minutes: v });
      steps.sort((a, b) => all.indexOf(a.zone) - all.indexOf(b.zone));
      this._save("program", { id, zones: steps });
    }));
    $$("[data-pdel]").forEach((b) => (b.onclick = () => {
      if (confirm(`Delete the schedule "${prog(b.dataset.pdel).name}"?`)) {
        this._ws({ type: `${DOMAIN}/delete`, kind: "program", item: b.dataset.pdel });
      }
    }));
    $$("[data-delay]").forEach((b) => (b.onclick = () => this._save("rain_delay", { hours: Number(b.dataset.delay) })));
    $$("[data-set]").forEach((s) => (s.onchange = () => this._save("settings", { [s.dataset.set]: s.value })));
    bindStepper(this.shadowRoot, "rainprob", 5, (v) => this._save("settings", { rain_probability: Math.min(100, Math.max(0, v)) }));
    bindStepper(this.shadowRoot, "freeze", 1, (v) => this._save("settings", { freeze_temp: v }), 40);
    bindStepper(this.shadowRoot, "gap", 5, (v) => this._save("settings", { gap_seconds: Math.max(0, v) }));
    $$("[data-notify]").forEach((b) => (b.onclick = () => {
      const cur = new Set(this.d.settings?.notify || []);
      cur.has(b.dataset.notify) ? cur.delete(b.dataset.notify) : cur.add(b.dataset.notify);
      this._save("settings", { notify: [...cur] });
    }));
  }
}

function stepper(id, value, unit, enabled) {
  const dis = enabled ? "" : "disabled";
  const v = value == null || value === "" ? "off" : `${Number(value)} ${unit}`;
  return `<span class="step"><button data-step="${id}:-1" ${dis}>−</button><span data-val="${id}" data-raw="${value ?? ""}">${v}</span><button data-step="${id}:1" ${dis}>+</button></span>`;
}

function bindStepper(root, id, step, save, start = 0) {
  root.querySelectorAll(`[data-step^="${id}:"]`).forEach((b) => (b.onclick = () => {
    const el = root.querySelector(`[data-val="${id}"]`);
    const raw = el.dataset.raw === "" ? start : Number(el.dataset.raw);
    save(raw + step * Number(b.dataset.step.split(":")[1]));
  }));
}

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

/* ------------------------------------------------------------------ */
/* Visual editor                                                       */
/* ------------------------------------------------------------------ */

class SprinklerControlCardEditor extends Base {
  setConfig(config) {
    this._config = config;
    this._render();
  }

  set hass(hass) {
    this._hass = hass;
    this._render();
  }

  _render() {
    if (!this._hass || !this._config) return;
    if (!this._form) {
      this._form = document.createElement("ha-form");
      this._form.computeLabel = (s) => ({ entity: "Valve", name: "Name (optional)", icon: "Icon (optional)" })[s.name];
      this._form.addEventListener("value-changed", (ev) => {
        this.dispatchEvent(new CustomEvent("config-changed", { detail: { config: ev.detail.value }, bubbles: true, composed: true }));
      });
      this.appendChild(this._form);
    }
    this._form.hass = this._hass;
    this._form.data = this._config;
    this._form.schema = [
      { name: "entity", required: true, selector: { entity: { domain: ["valve", "switch"] } } },
      { name: "name", selector: { text: {} } },
      { name: "icon", selector: { icon: {} } },
    ];
  }
}

if (typeof customElements !== "undefined") {
  if (!customElements.get("sprinkler-control-card")) customElements.define("sprinkler-control-card", SprinklerControlCard);
  if (!customElements.get("sprinkler-control-dialog")) customElements.define("sprinkler-control-dialog", SprinklerControlDialog);
  if (!customElements.get("sprinkler-control-card-editor")) customElements.define("sprinkler-control-card-editor", SprinklerControlCardEditor);
  window.customCards = window.customCards || [];
  if (!window.customCards.some((c) => c.type === "sprinkler-control-card")) {
    window.customCards.push({
      type: "sprinkler-control-card",
      name: "Sprinkler Control",
      description: "Tap to water a zone, long-press for schedules and rain rules.",
      preview: false,
    });
  }
  console.info(`%c SPRINKLER-CONTROL-CARD %c ${VERSION} `, "background:#2f7fd6;color:#fff;border-radius:3px 0 0 3px", "background:#333;color:#fff;border-radius:0 3px 3px 0");
}
