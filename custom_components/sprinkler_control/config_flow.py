"""Config flow (pick the valves) and options flow (all settings).

Settings → Devices & services → Sprinkler Control → Configure:
  Zones      add / edit / remove a zone (valve, name, default and maximum minutes)
  Schedules  add / edit / remove a schedule (days or every N days, start times, minutes per zone)
  Rules      rain forecast, rain sensor, freeze limit, seasonal %, notifications, pause between zones
  Water now  water one zone or run a schedule now, or stop everything
  Watering rules  Georgia's allowed hours and days, and the drought level
  Rain delay pause all watering for some days
  History    the last runs and skips

Everything is stored by SprinklerData (.storage/sprinkler_control), the same
place the settings card edits, so both always show the same values.
"""

from __future__ import annotations

from typing import Any

import voluptuous as vol

from homeassistant.config_entries import ConfigEntry, ConfigFlow, ConfigFlowResult, OptionsFlow
from homeassistant.core import callback
from homeassistant.helpers import selector
from homeassistant.util import dt as dt_util

from .const import DEFAULT_ZONE, DOMAIN, NAME
from .schedule import DAY_NAMES, parse_hhmm
from .store import SprinklerError
from .watering import DEFAULT_PAGE

VALVE_SELECTOR = selector.EntitySelector(selector.EntitySelectorConfig(domain=["valve", "switch"]))
MINUTES = selector.NumberSelector(selector.NumberSelectorConfig(min=1, max=240, step=1, unit_of_measurement="min",
                                                                mode=selector.NumberSelectorMode.BOX))


class SprinklerControlConfigFlow(ConfigFlow, domain=DOMAIN):
    """Add Sprinkler Control once and pick the valves."""

    VERSION = 1

    async def async_step_user(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        await self.async_set_unique_id(DOMAIN)
        self._abort_if_unique_id_configured()
        if user_input is not None:
            # zones are created once the entry (and its storage) is loaded
            return self.async_create_entry(title=NAME, data={"initial_valves": user_input.get("valves", [])})
        return self.async_show_form(step_id="user", data_schema=vol.Schema({
            vol.Optional("valves", default=[]): selector.EntitySelector(
                selector.EntitySelectorConfig(domain=["valve", "switch"], multiple=True)),
        }))

    @staticmethod
    @callback
    def async_get_options_flow(config_entry: ConfigEntry) -> OptionsFlow:
        return SprinklerOptionsFlow()


class SprinklerOptionsFlow(OptionsFlow):
    """Menu-driven editor for zones, schedules and rules."""

    def __init__(self) -> None:
        self._zone_id: str | None = None
        self._program_id: str | None = None

    @property
    def _data(self):
        return self.config_entry.runtime_data.data

    @property
    def _runner(self):
        return self.config_entry.runtime_data.runner

    def _done(self) -> ConfigFlowResult:
        return self.async_create_entry(data={})

    # ---------------- top menu ----------------
    async def async_step_init(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        return self.async_show_menu(step_id="init", menu_options=["water_now", "zones", "schedules", "rules", "watering_rules", "rain_delay", "history"])

    # ---------------- zones ----------------
    async def async_step_zones(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        options = ["zone_add"]
        if self._data.zones:
            options += ["zone_pick", "zone_remove"]
        return self.async_show_menu(step_id="zones", menu_options=options)

    def _zone_choices(self) -> list[selector.SelectOptionDict]:
        return [selector.SelectOptionDict(value=z["id"], label=f"{z['name']} ({z['entity']})")
                for z in self._data.zones.values()]

    async def async_step_zone_pick(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        if user_input is not None:
            self._zone_id = user_input["zone"]
            return await self.async_step_zone_edit()
        return self.async_show_form(step_id="zone_pick", data_schema=vol.Schema({
            vol.Required("zone"): selector.SelectSelector(selector.SelectSelectorConfig(options=self._zone_choices())),
        }))

    async def async_step_zone_add(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        self._zone_id = None
        return await self.async_step_zone_edit(user_input)

    async def async_step_zone_edit(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        zone = self._data.zones.get(self._zone_id or "") or {**DEFAULT_ZONE, "name": "", "entity": ""}
        errors: dict[str, str] = {}
        if user_input is not None:
            try:
                if not zone.get("id"):
                    if self._data.zone_for_entity(user_input["entity"]):
                        raise SprinklerError("exists")
                    zone = await self._data.ensure_zone(user_input["entity"])
                await self._data.save_zone({"id": zone["id"], "name": user_input.get("name") or zone["name"],
                                            "minutes": user_input["minutes"], "max_minutes": user_input["max_minutes"],
                                            "icon": user_input.get("icon") or DEFAULT_ZONE["icon"]})
                return self._done()
            except SprinklerError as err:
                errors["base"] = "zone_exists" if str(err) == "exists" else "invalid"
        schema: dict[Any, Any] = {}
        if not zone.get("id"):
            used = [z["entity"] for z in self._data.zones.values()]
            schema[vol.Required("entity")] = selector.EntitySelector(selector.EntitySelectorConfig(
                domain=["valve", "switch"], exclude_entities=used))
        schema.update({
            vol.Optional("name", description={"suggested_value": zone.get("name")}): selector.TextSelector(),
            vol.Required("minutes", default=zone.get("minutes", 10)): MINUTES,
            vol.Required("max_minutes", default=zone.get("max_minutes", 30)): MINUTES,
            vol.Optional("icon", description={"suggested_value": zone.get("icon")}): selector.IconSelector(),
        })
        return self.async_show_form(step_id="zone_edit", data_schema=vol.Schema(schema), errors=errors,
                                    description_placeholders={"entity": zone.get("entity") or "new zone"})

    async def async_step_zone_remove(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        if user_input is not None:
            runner = self.config_entry.runtime_data.runner
            for zid in user_input["zones"]:
                if runner.current and runner.current["zone"] == zid:
                    await runner.stop_zone(zid)
                await self._data.delete_zone(zid)
            return self._done()
        return self.async_show_form(step_id="zone_remove", data_schema=vol.Schema({
            vol.Required("zones"): selector.SelectSelector(selector.SelectSelectorConfig(
                options=self._zone_choices(), multiple=True)),
        }))

    # ---------------- schedules ----------------
    async def async_step_schedules(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        options = ["schedule_add"]
        if self._data.programs:
            options += ["schedule_pick", "schedule_remove"]
        return self.async_show_menu(step_id="schedules", menu_options=options)

    def _program_choices(self) -> list[selector.SelectOptionDict]:
        return [selector.SelectOptionDict(value=p["id"], label=p["name"]) for p in self._data.programs.values()]

    async def async_step_schedule_pick(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        if user_input is not None:
            self._program_id = user_input["schedule"]
            return await self.async_step_schedule_edit()
        return self.async_show_form(step_id="schedule_pick", data_schema=vol.Schema({
            vol.Required("schedule"): selector.SelectSelector(selector.SelectSelectorConfig(options=self._program_choices())),
        }))

    async def async_step_schedule_add(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        self._program_id = None
        return await self.async_step_schedule_edit(user_input)

    async def async_step_schedule_edit(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        prog = self._data.programs.get(self._program_id or "") or {
            "name": "", "enabled": True, "days": [0, 2, 4], "interval_days": 0, "starts": ["06:00"], "zones": []}
        steps = {s["zone"]: s["minutes"] for s in prog.get("zones", [])}
        zones = list(self._data.zones.values())
        # HA shows a field's key as its label when there is no translation, so the
        # per-zone minute fields are keyed by the zone's name (made unique if needed).
        keys: dict[str, str] = {}
        for z in zones:
            key = f"{z['name']} (minutes)"
            if key in keys.values():
                key = f"{z['name']} – {z['entity']} (minutes)"
            keys[z["id"]] = key
        errors: dict[str, str] = {}
        if user_input is not None:
            starts = [s.strip() for s in str(user_input.get("starts", "")).replace(";", ",").split(",") if s.strip()]
            if not starts or any(parse_hhmm(s) is None for s in starts):
                errors["starts"] = "bad_time"
            repeat = user_input.get("repeat", "days")
            interval = 0 if repeat == "days" else int(repeat)
            days = [int(d) for d in user_input.get("days", [])]
            if not interval and not days:
                errors["days"] = "no_days"
            picked = set(user_input.get("sprinklers") or [])
            new_steps = [{"zone": z["id"], "minutes": max(1, int(user_input.get(keys[z["id"]]) or z.get("minutes") or 10))}
                         for z in zones if z["id"] in picked]
            if not new_steps:
                errors["base"] = "no_zones"
            if not errors:
                data = {"name": user_input.get("name") or "Schedule", "enabled": user_input.get("enabled", True),
                        "interval_days": interval, "days": days, "starts": starts, "zones": new_steps}
                if self._program_id:
                    data["id"] = self._program_id
                await self._data.save_program(data)
                return self._done()
        interval = int(prog.get("interval_days") or 0)
        schema: dict[Any, Any] = {
            vol.Required("name", default=prog.get("name") or "Lawn"): selector.TextSelector(),
            vol.Required("enabled", default=prog.get("enabled", True)): selector.BooleanSelector(),
            vol.Required("repeat", default=str(interval) if interval else "days"): selector.SelectSelector(
                selector.SelectSelectorConfig(options=[
                    selector.SelectOptionDict(value="days", label="On the days below"),
                    selector.SelectOptionDict(value="1", label="Every day"),
                    *[selector.SelectOptionDict(value=str(n), label=f"Every {n} days") for n in (2, 3, 4, 5, 7)],
                ])),
            vol.Optional("days", default=[str(d) for d in prog.get("days", [])]): selector.SelectSelector(
                selector.SelectSelectorConfig(options=[selector.SelectOptionDict(value=str(i), label=n)
                                                       for i, n in enumerate(DAY_NAMES)],
                                              multiple=True, mode=selector.SelectSelectorMode.LIST)),
            vol.Required("starts", default=", ".join(prog.get("starts") or ["06:00"])): selector.TextSelector(),
            vol.Optional("sprinklers", default=[z["id"] for z in zones if steps.get(z["id"], 0) > 0]): selector.SelectSelector(
                selector.SelectSelectorConfig(options=[selector.SelectOptionDict(value=z["id"], label=z["name"]) for z in zones],
                                              multiple=True, mode=selector.SelectSelectorMode.LIST)),
        }
        for z in zones:
            default = steps.get(z["id"]) or z.get("minutes") or 10
            schema[vol.Optional(keys[z["id"]], default=float(default))] = selector.NumberSelector(
                selector.NumberSelectorConfig(min=1, max=float(z.get("max_minutes") or 240), step=1,
                                              unit_of_measurement="min", mode=selector.NumberSelectorMode.BOX))
        return self.async_show_form(step_id="schedule_edit", data_schema=vol.Schema(schema), errors=errors)

    async def async_step_schedule_remove(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        if user_input is not None:
            for pid in user_input["schedules"]:
                await self._data.delete_program(pid)
            return self._done()
        return self.async_show_form(step_id="schedule_remove", data_schema=vol.Schema({
            vol.Required("schedules"): selector.SelectSelector(selector.SelectSelectorConfig(
                options=self._program_choices(), multiple=True)),
        }))

    # ---------------- water now ----------------
    async def async_step_water_now(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        if user_input is not None:
            what = user_input["what"]
            kind, _, ref = what.partition(":")
            if kind == "zone":
                await self._runner.run_zone(ref, user_input.get("minutes") or None)
            elif kind == "program":
                await self._runner.run_program(ref)
            else:
                await self._runner.stop_all()
            return self._done()
        options = [selector.SelectOptionDict(value=f"zone:{z['id']}", label=f"Water {z['name']}")
                   for z in self._data.zones.values()]
        options += [selector.SelectOptionDict(value=f"program:{p['id']}", label=f"Run schedule {p['name']}")
                    for p in self._data.programs.values()]
        options.append(selector.SelectOptionDict(value="stop", label="Stop everything"))
        cur = self._runner.current
        status = "Nothing is watering."
        if cur:
            status = f"Watering now: {self._data.zones.get(cur['zone'], {}).get('name', 'a zone')}."
        return self.async_show_form(step_id="water_now", description_placeholders={"status": status},
                                    data_schema=vol.Schema({
            vol.Required("what"): selector.SelectSelector(selector.SelectSelectorConfig(
                options=options, mode=selector.SelectSelectorMode.LIST)),
            vol.Optional("minutes"): selector.NumberSelector(selector.NumberSelectorConfig(
                min=1, max=240, step=1, unit_of_measurement="min", mode=selector.NumberSelectorMode.BOX)),
        }))

    # ---------------- rain delay ----------------
    async def async_step_rain_delay(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        if user_input is not None:
            await self._runner.rain_delay(float(user_input.get("days") or 0) * 24)
            return self._done()
        until = dt_util.parse_datetime(self._data.settings.get("rain_delay_until") or "")
        if until and until > dt_util.now():
            u = dt_util.as_local(until)
            status = f"Watering is paused until {u:%a %b} {u.day}, {u.hour % 12 or 12}:{u:%M %p}."
        else:
            status = "No rain delay is set."
        return self.async_show_form(step_id="rain_delay", description_placeholders={"status": status},
                                    data_schema=vol.Schema({
            vol.Required("days", default=0): selector.NumberSelector(selector.NumberSelectorConfig(
                min=0, max=14, step=1, unit_of_measurement="days", mode=selector.NumberSelectorMode.SLIDER)),
        }))

    # ---------------- watering rules ----------------
    async def async_step_watering_rules(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        s = self._data.settings
        errors: dict[str, str] = {}
        if user_input is not None:
            try:
                await self._data.save_settings({
                    "watering_rules": "georgia" if user_input["watering_rules"] == "georgia" else "",
                    "address": user_input.get("address"),
                    "drought_level": user_input.get("drought_level", "auto"),
                    "drought_page": user_input.get("drought_page") or "",
                })
                return self._done()
            except SprinklerError:
                errors["drought_page"] = "bad_page"
        w = self._runner.snapshot()["watering"]
        if w is None:
            status = "The rules are off."
        else:
            level = "unknown" if w["level"] is None else w["level"]
            status = " ".join([f"Drought level: {level}. {w['text']}.", *w["warnings"]])

        def pick(options: dict[str, str]) -> selector.SelectSelector:
            return selector.SelectSelector(selector.SelectSelectorConfig(
                options=[selector.SelectOptionDict(value=k, label=v) for k, v in options.items()],
                mode=selector.SelectSelectorMode.DROPDOWN))

        return self.async_show_form(step_id="watering_rules", errors=errors,
                                    description_placeholders={"status": status, "default_page": DEFAULT_PAGE},
                                    data_schema=vol.Schema({
            vol.Required("watering_rules", default=s.get("watering_rules") or "off"): pick({"off": "Off", "georgia": "Georgia"}),
            vol.Required("address", default=s.get("address") or "unset"): pick(
                {"unset": "Not set", "even": "Even", "odd": "Odd"}),
            vol.Required("drought_level", default=s.get("drought_level", "auto")): pick(
                {"auto": "Automatic (official page)", "0": "No drought", "1": "Level 1", "2": "Level 2", "3": "Level 3"}),
            vol.Optional("drought_page", description={"suggested_value": s.get("drought_page") or None}):
                selector.TextSelector(selector.TextSelectorConfig(type=selector.TextSelectorType.URL)),
        }))

    # ---------------- history ----------------
    async def async_step_history(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        if user_input is not None:
            return self._done()
        zones = {z["id"]: z["name"] for z in self._data.zones.values()}
        progs = {p["id"]: p["name"] for p in self._data.programs.values()}
        lines = []
        for h in self._data.history[:20]:
            t = dt_util.parse_datetime(h.get("time") or "")
            when = f"{t:%b} {t.day}, {t.hour % 12 or 12}:{t:%M %p}" if t else "?"
            what = " · ".join(x for x in (progs.get(h.get("program") or ""), zones.get(h.get("zone") or "")) if x)
            note = f" ({h['note']})" if h.get("note") else ""
            lines.append(f"- **{when}** – {str(h.get('result', '')).replace('_', ' ')} {what}{note}")
        return self.async_show_form(step_id="history", data_schema=vol.Schema({}),
                                    description_placeholders={"history": "\n".join(lines) or "Nothing has run yet."})

    # ---------------- rules ----------------
    async def async_step_rules(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        s = self._data.settings
        if user_input is not None:
            await self._data.save_settings({
                "weather": user_input.get("weather") or "",
                "rain_probability": user_input.get("rain_probability", 60),
                "rain_sensor": user_input.get("rain_sensor") or "",
                "temp_sensor": user_input.get("temp_sensor") or "",
                "freeze_temp": user_input.get("freeze_temp", ""),
                "seasonal": user_input.get("seasonal", 100),
                "notify": user_input.get("notify", []),
                "gap_seconds": user_input.get("gap_seconds", 5),
            })
            return self._done()
        phones = sorted(n for n in self.hass.services.async_services().get("notify", {}) if n.startswith("mobile_app_"))

        def suggested(key: str) -> dict[str, Any]:
            return {"suggested_value": s.get(key) or None}

        schema = {
            vol.Optional("weather", description=suggested("weather")): selector.EntitySelector(
                selector.EntitySelectorConfig(domain="weather")),
            vol.Required("rain_probability", default=s.get("rain_probability", 60)): selector.NumberSelector(
                selector.NumberSelectorConfig(min=0, max=100, step=5, unit_of_measurement="%",
                                              mode=selector.NumberSelectorMode.SLIDER)),
            vol.Optional("rain_sensor", description=suggested("rain_sensor")): selector.EntitySelector(
                selector.EntitySelectorConfig(domain=["binary_sensor", "input_boolean"])),
            vol.Optional("temp_sensor", description=suggested("temp_sensor")): selector.EntitySelector(
                selector.EntitySelectorConfig(domain="sensor", device_class="temperature")),
            vol.Optional("freeze_temp", description={"suggested_value": s.get("freeze_temp") if s.get("freeze_temp") != "" else None}):
                selector.NumberSelector(selector.NumberSelectorConfig(min=-40, max=120, step=1,
                                                                      mode=selector.NumberSelectorMode.BOX)),
            vol.Required("seasonal", default=s.get("seasonal", 100)): selector.NumberSelector(
                selector.NumberSelectorConfig(min=0, max=200, step=5, unit_of_measurement="%",
                                              mode=selector.NumberSelectorMode.SLIDER)),
            vol.Optional("notify", default=[n for n in s.get("notify", []) if n in phones]): selector.SelectSelector(
                selector.SelectSelectorConfig(options=[selector.SelectOptionDict(
                    value=n, label=n.removeprefix("mobile_app_").replace("_", " ").title()) for n in phones],
                    multiple=True)),
            vol.Required("gap_seconds", default=s.get("gap_seconds", 5)): selector.NumberSelector(
                selector.NumberSelectorConfig(min=0, max=120, step=1, unit_of_measurement="s",
                                              mode=selector.NumberSelectorMode.BOX)),
        }
        return self.async_show_form(step_id="rules", data_schema=vol.Schema(schema))
