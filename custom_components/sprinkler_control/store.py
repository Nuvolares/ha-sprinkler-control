"""Zones, programs and settings, saved in .storage/sprinkler_control.

Everything coming from the card or a service is cleaned here, so the runner
can trust what it reads.
"""

from __future__ import annotations

from datetime import date
from typing import Any
import uuid

from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.dispatcher import async_dispatcher_send
from homeassistant.helpers.storage import Store

from .const import DEFAULT_SETTINGS, DEFAULT_ZONE, SIGNAL_UPDATED, STORAGE_KEY, STORAGE_VERSION, VALVE_DOMAINS
from .schedule import parse_hhmm


class SprinklerError(HomeAssistantError):
    """Invalid request from the card or a service."""


def _num(value: Any, lo: float, hi: float, default: float) -> float:
    try:
        v = float(value)
    except (TypeError, ValueError):
        return default
    return min(hi, max(lo, v))


def _text(value: Any, default: str = "", limit: int = 60) -> str:
    return str(value if value is not None else default).strip()[:limit]


def _entity(value: Any, domains: tuple[str, ...]) -> str:
    v = _text(value, limit=255)
    return v if v and v.split(".")[0] in domains else ""


class SprinklerData:
    """In-memory copy of the stored data plus validated changes."""

    def __init__(self, hass: HomeAssistant) -> None:
        self.hass = hass
        self._store: Store[dict[str, Any]] = Store(hass, STORAGE_VERSION, STORAGE_KEY)
        self.zones: dict[str, dict[str, Any]] = {}
        self.programs: dict[str, dict[str, Any]] = {}
        self.settings: dict[str, Any] = dict(DEFAULT_SETTINGS)
        self.history: list[dict[str, Any]] = []   # last runs / skips, newest first
        self.run_state: dict[str, Any] = {}       # persisted runner state (see runner.py)
        self.drought: dict[str, Any] = {}         # {level, text, checked, page, error} from the official page
        self.on_structure_change = None           # set by __init__: zones or programs added/removed

    async def async_load(self) -> None:
        raw = await self._store.async_load() or {}
        self.zones = {z["id"]: z for z in raw.get("zones", []) if z.get("id") and z.get("entity")}
        self.programs = {p["id"]: p for p in raw.get("programs", []) if p.get("id")}
        self.settings = {**DEFAULT_SETTINGS, **raw.get("settings", {})}
        self.history = raw.get("history", [])[:30]
        self.run_state = raw.get("run_state", {})
        self.drought = raw.get("drought", {})

    def _data(self) -> dict[str, Any]:
        return {
            "zones": list(self.zones.values()),
            "programs": list(self.programs.values()),
            "settings": self.settings,
            "history": self.history[:30],
            "run_state": self.run_state,
            "drought": self.drought,
        }

    async def async_save(self, notify: bool = True) -> None:
        await self._store.async_save(self._data())
        if notify:
            async_dispatcher_send(self.hass, SIGNAL_UPDATED)

    def schedule_save(self) -> None:
        """Save soon without waiting (runner state, history)."""
        self._store.async_delay_save(self._data, 1)

    # ---------------- zones ----------------
    def zone_for_entity(self, entity_id: str) -> dict[str, Any] | None:
        return next((z for z in self.zones.values() if z["entity"] == entity_id), None)

    def resolve_zone(self, ref: str) -> dict[str, Any]:
        """Zone by id or by its valve entity."""
        zone = self.zones.get(ref) or self.zone_for_entity(ref)
        if not zone:
            raise SprinklerError(f"Unknown zone: {ref}")
        return zone

    async def ensure_zone(self, entity_id: str) -> dict[str, Any]:
        """The zone for a valve, created with defaults the first time a card uses it."""
        entity = _entity(entity_id, VALVE_DOMAINS)
        if not entity:
            raise SprinklerError("A zone needs a valve.* or switch.* entity")
        zone = self.zone_for_entity(entity)
        if zone:
            return zone
        state = self.hass.states.get(entity)
        name = state.attributes.get("friendly_name") if state else None
        zone = {"id": uuid.uuid4().hex[:8], "entity": entity, "name": _text(name or entity.split(".")[1]),
                **DEFAULT_ZONE}
        self.zones[zone["id"]] = zone
        await self.async_save()
        if self.on_structure_change:
            self.on_structure_change()
        return zone

    async def save_zone(self, data: dict[str, Any]) -> dict[str, Any]:
        zone = self.zones.get(data.get("id") or "") or self.zone_for_entity(data.get("entity") or "")
        if zone is None:
            zone = await self.ensure_zone(data.get("entity") or "")
        if "name" in data:
            zone["name"] = _text(data["name"], zone["name"]) or zone["name"]
        if "icon" in data:
            zone["icon"] = _text(data["icon"], DEFAULT_ZONE["icon"], 64) or DEFAULT_ZONE["icon"]
        if "max_minutes" in data:
            zone["max_minutes"] = _num(data["max_minutes"], 1, 240, DEFAULT_ZONE["max_minutes"])
        if "minutes" in data:
            zone["minutes"] = _num(data["minutes"], 1, 240, DEFAULT_ZONE["minutes"])
        zone["minutes"] = min(zone["minutes"], zone["max_minutes"])
        await self.async_save()
        return zone

    async def delete_zone(self, zone_id: str) -> None:
        if self.zones.pop(zone_id, None) is None:
            raise SprinklerError("Unknown zone")
        for p in self.programs.values():
            p["zones"] = [s for s in p.get("zones", []) if s.get("zone") != zone_id]
        await self.async_save()
        if self.on_structure_change:
            self.on_structure_change()

    # ---------------- programs ----------------
    async def save_program(self, data: dict[str, Any]) -> dict[str, Any]:
        pid = data.get("id") or ""
        is_new = pid not in self.programs
        prog = self.programs.get(pid) or {"id": uuid.uuid4().hex[:8], "enabled": True, "name": "New schedule",
                                          "days": [0, 2, 4], "interval_days": 0, "starts": ["06:00"], "zones": []}
        if "name" in data:
            prog["name"] = _text(data["name"], prog["name"]) or prog["name"]
        if "enabled" in data:
            prog["enabled"] = bool(data["enabled"])
        if "days" in data:
            prog["days"] = sorted({int(d) for d in data["days"] or [] if str(d).isdigit() and 0 <= int(d) < 7})
        if "interval_days" in data:
            prog["interval_days"] = int(_num(data["interval_days"], 0, 30, 0))
            if prog["interval_days"] and not prog.get("anchor"):
                prog["anchor"] = date.today().isoformat()
        if "anchor" in data:
            try:
                prog["anchor"] = date.fromisoformat(str(data["anchor"])).isoformat()
            except ValueError:
                raise SprinklerError("anchor must be a date (YYYY-MM-DD)") from None
        if "starts" in data:
            starts = []
            for s in data["starts"] or []:
                t = parse_hhmm(s)
                if t and f"{t[0]:02d}:{t[1]:02d}" not in starts:
                    starts.append(f"{t[0]:02d}:{t[1]:02d}")
            prog["starts"] = sorted(starts)[:6]
        if "zones" in data:
            steps = []
            for s in data["zones"] or []:
                zid = s.get("zone")
                if zid in self.zones and all(x["zone"] != zid for x in steps):
                    steps.append({"zone": zid, "minutes": _num(s.get("minutes"), 0, 240, 10)})
            prog["zones"] = steps
        self.programs[prog["id"]] = prog
        await self.async_save()
        if is_new and self.on_structure_change:
            self.on_structure_change()
        return prog

    async def delete_program(self, program_id: str) -> None:
        if self.programs.pop(program_id, None) is None:
            raise SprinklerError("Unknown schedule")
        await self.async_save()
        if self.on_structure_change:
            self.on_structure_change()

    def resolve_program(self, ref: str) -> dict[str, Any]:
        prog = self.programs.get(ref) or next(
            (p for p in self.programs.values() if p["name"].lower() == str(ref).lower()), None)
        if not prog:
            raise SprinklerError(f"Unknown schedule: {ref}")
        return prog

    # ---------------- settings ----------------
    async def save_settings(self, data: dict[str, Any]) -> dict[str, Any]:
        s = self.settings
        if "seasonal" in data:
            s["seasonal"] = int(_num(data["seasonal"], 0, 200, 100))
        if "weather" in data:
            s["weather"] = _entity(data["weather"], ("weather",))
        if "rain_probability" in data:
            s["rain_probability"] = int(_num(data["rain_probability"], 0, 100, 60))
        if "rain_sensor" in data:
            s["rain_sensor"] = _entity(data["rain_sensor"], ("binary_sensor", "input_boolean"))
        if "temp_sensor" in data:
            s["temp_sensor"] = _entity(data["temp_sensor"], ("sensor",))
        if "freeze_temp" in data:
            s["freeze_temp"] = "" if data["freeze_temp"] in ("", None) else _num(data["freeze_temp"], -40, 120, 40)
        if "notify" in data:
            s["notify"] = [_text(n, limit=120).removeprefix("notify.") for n in data["notify"] or [] if n][:10]
        if "gap_seconds" in data:
            s["gap_seconds"] = int(_num(data["gap_seconds"], 0, 120, 5))
        if "watering_rules" in data:
            s["watering_rules"] = "georgia" if data["watering_rules"] == "georgia" else ""
        if "address" in data:
            s["address"] = data["address"] if data["address"] in ("even", "odd") else ""
        if "drought_level" in data:
            s["drought_level"] = str(data["drought_level"]) if str(data["drought_level"]) in ("0", "1", "2", "3") else "auto"
        if "drought_page" in data:
            page = _text(data["drought_page"], limit=500)
            if page and not page.lower().startswith("https://"):
                raise SprinklerError("The drought page must be a web address starting with https://")
            s["drought_page"] = page
        if "rain_delay_until" in data:
            s["rain_delay_until"] = data["rain_delay_until"] or None
        await self.async_save()
        return s

    def add_history(self, item: dict[str, Any]) -> None:
        self.history.insert(0, item)
        del self.history[30:]
        self.schedule_save()
