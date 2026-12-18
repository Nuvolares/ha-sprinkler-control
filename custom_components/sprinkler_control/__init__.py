"""Sprinkler Control: schedules, rules and a safe runner for valve-based sprinkler zones.

Zones are any valve.* (or switch.*) entities. Settings live in
.storage/sprinkler_control and are edited from the card that this
integration serves itself (custom:sprinkler-control-card): tap a zone to
water, long-press it for its settings, schedules and rules.

Entities: sensor.sprinkler_control_status, one switch and one "next run"
sensor per schedule. Services: run_zone, toggle_zone, run_program, stop, rain_delay.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import voluptuous as vol

from homeassistant.components.frontend import add_extra_js_url
from homeassistant.components.http import StaticPathConfig
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant, ServiceCall, callback
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.event import async_call_later
from homeassistant.helpers.start import async_at_started
from homeassistant.helpers.typing import ConfigType

from .const import DOMAIN, FRONTEND_FILE, FRONTEND_URL, PLATFORMS, VERSION
from .runner import SprinklerRunner
from .store import SprinklerData, SprinklerError
from .websocket import async_register_websocket

CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)


@dataclass
class Controller:
    data: SprinklerData
    runner: SprinklerRunner


type SprinklerConfigEntry = ConfigEntry[Controller]


def _ctl(hass: HomeAssistant) -> Controller:
    ctl = hass.data.get(DOMAIN)
    if ctl is None:
        raise SprinklerError("Sprinkler Control is not set up")
    return ctl


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """Serve the card, register the websocket API and the services (once per HA start)."""
    path = Path(__file__).parent / "frontend" / FRONTEND_FILE
    await hass.http.async_register_static_paths([StaticPathConfig(FRONTEND_URL, str(path), False)])
    add_extra_js_url(hass, f"{FRONTEND_URL}?v={VERSION}")
    async_register_websocket(hass)

    async def run_zone(call: ServiceCall) -> None:
        await _ctl(hass).runner.run_zone(call.data["zone"], call.data.get("minutes"))

    async def toggle_zone(call: ServiceCall) -> None:
        """For a tile card's tap: start the zone, or stop it when it is running, queued or open."""
        runner = _ctl(hass).runner
        zone = _ctl(hass).data.resolve_zone(call.data["zone"])
        busy = (runner.current and runner.current["zone"] == zone["id"]) or zone["id"] in runner.external \
            or any(q["zone"] == zone["id"] for q in runner.queue)
        if busy:
            await runner.stop_zone(zone["id"])
        else:
            await runner.run_zone(zone["id"], call.data.get("minutes"))

    async def run_program(call: ServiceCall) -> None:
        await _ctl(hass).runner.run_program(call.data["program"], scheduled=call.data.get("apply_rules", False))

    async def stop(call: ServiceCall) -> None:
        if call.data.get("zone"):
            await _ctl(hass).runner.stop_zone(call.data["zone"])
        else:
            await _ctl(hass).runner.stop_all()

    async def rain_delay(call: ServiceCall) -> None:
        await _ctl(hass).runner.rain_delay(call.data["hours"])

    hass.services.async_register(DOMAIN, "run_zone", run_zone, vol.Schema({
        vol.Required("zone"): cv.string, vol.Optional("minutes"): vol.All(vol.Coerce(float), vol.Range(min=0.5, max=240))}))
    hass.services.async_register(DOMAIN, "toggle_zone", toggle_zone, vol.Schema({
        vol.Required("zone"): cv.string, vol.Optional("minutes"): vol.All(vol.Coerce(float), vol.Range(min=0.5, max=240))}))
    hass.services.async_register(DOMAIN, "run_program", run_program, vol.Schema({
        vol.Required("program"): cv.string, vol.Optional("apply_rules", default=False): cv.boolean}))
    hass.services.async_register(DOMAIN, "stop", stop, vol.Schema({vol.Optional("zone"): cv.string}))
    hass.services.async_register(DOMAIN, "rain_delay", rain_delay, vol.Schema({
        vol.Required("hours"): vol.All(vol.Coerce(float), vol.Range(min=0, max=720))}))
    return True


async def async_setup_entry(hass: HomeAssistant, entry: SprinklerConfigEntry) -> bool:
    data = SprinklerData(hass)
    await data.async_load()
    runner = SprinklerRunner(hass, data)
    ctl = Controller(data, runner)
    # A zone or schedule was added or removed: reload so its entities appear or go.
    # Wait a moment so follow-up saves (e.g. a new zone's name) land first, and
    # fold several changes into one reload.
    pending: list = []

    @callback
    def _reload(_now) -> None:
        pending.clear()
        hass.config_entries.async_schedule_reload(entry.entry_id)

    @callback
    def _structure_changed() -> None:
        if not pending:
            pending.append(async_call_later(hass, 2, _reload))

    entry.async_on_unload(lambda: pending and pending[0]())
    entry.runtime_data = ctl
    hass.data[DOMAIN] = ctl
    # valves picked when the integration was added become zones (once)
    if entry.data.get("initial_valves"):
        for entity_id in entry.data["initial_valves"]:
            await data.ensure_zone(entity_id)
        hass.config_entries.async_update_entry(entry, data={})
    data.on_structure_change = _structure_changed
    _remove_stale_entities(hass, entry, data)
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)

    async def _start(_hass: HomeAssistant) -> None:
        await runner.async_start()

    entry.async_on_unload(async_at_started(hass, _start))
    return True


def _remove_stale_entities(hass: HomeAssistant, entry: SprinklerConfigEntry, data: SprinklerData) -> None:
    """Entities of zones and schedules that were deleted would stay 'unavailable' forever: remove them."""
    valid = {f"{DOMAIN}_status", f"{DOMAIN}_stop_all", f"{DOMAIN}_seasonal", f"{DOMAIN}_rain_delay"}
    valid |= {f"{DOMAIN}_{zid}_water" for zid in data.zones}
    valid |= {f"{DOMAIN}_{pid}_{kind}" for pid in data.programs for kind in ("next", "enabled", "run")}
    reg = er.async_get(hass)
    for ent in er.async_entries_for_config_entry(reg, entry.entry_id):
        if ent.unique_id not in valid:
            reg.async_remove(ent.entity_id)


async def async_unload_entry(hass: HomeAssistant, entry: SprinklerConfigEntry) -> bool:
    unloaded = await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
    if unloaded:
        ctl = entry.runtime_data
        # Stop and save right now. A delayed save from this old copy could land after the
        # reloaded copy saved a change (e.g. a new schedule) and overwrite it.
        ctl.runner.async_stop(save=False)
        await ctl.data.async_save(notify=False)
        hass.data.pop(DOMAIN, None)
    return unloaded
