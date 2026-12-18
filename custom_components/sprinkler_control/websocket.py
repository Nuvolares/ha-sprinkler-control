"""Websocket API used by the card.

  sprinkler_control/get        {}                      -> zones, programs, settings, state, options
  sprinkler_control/subscribe  {}                      -> the same, pushed on every change
  sprinkler_control/zone/ensure {entity}               -> the zone for a valve (created on first use)
  sprinkler_control/run        {zone|program, minutes} -> start (any user)
  sprinkler_control/stop       {zone?}                 -> stop one zone or everything (any user)
  sprinkler_control/save       {kind, data}            -> zone / program / settings / rain_delay (admin)
  sprinkler_control/delete     {kind, item}              -> zone / program (admin)
"""

from __future__ import annotations

import re
from typing import Any

import voluptuous as vol

from homeassistant.components import websocket_api
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.dispatcher import async_dispatcher_connect

from .const import DOMAIN, SIGNAL_STATE, SIGNAL_UPDATED, VERSION
from .store import SprinklerError


def _ctl(hass: HomeAssistant):
    ctl = hass.data.get(DOMAIN)
    if ctl is None:
        raise SprinklerError("Sprinkler Control is not set up (Settings → Devices & services → Add integration)")
    return ctl


def _options(hass: HomeAssistant) -> dict[str, list[dict[str, str]]]:
    """Entities the settings dialog offers in its pickers."""
    def pick(pred) -> list[dict[str, str]]:
        return sorted(({"id": s.entity_id, "name": s.attributes.get("friendly_name", s.entity_id)}
                       for s in hass.states.async_all() if pred(s)), key=lambda x: x["name"].lower())
    notify = sorted(s for s in hass.services.async_services().get("notify", {}) if s.startswith("mobile_app_"))
    return {
        "weather": pick(lambda s: s.domain == "weather"),
        "rain_sensor": pick(lambda s: s.domain == "binary_sensor" and s.attributes.get("device_class") in ("moisture", None)
                            and ("rain" in s.entity_id or "moisture" in s.entity_id)),
        # outdoor-ish temperatures only: no CPUs, batteries, 3D printers or device internals
        "temp_sensor": pick(lambda s: s.domain == "sensor" and s.attributes.get("device_class") == "temperature"
                            and not re.search(r"cpu|processor|thermal|battery|device_temperature|nozzle|_bed_|_ams_|chamber",
                                              s.entity_id)),
        "valves": pick(lambda s: s.domain == "valve"),
        "notify": [{"id": n, "name": n.removeprefix("mobile_app_").replace("_", " ").title()} for n in notify],
    }


def _payload(hass: HomeAssistant) -> dict[str, Any]:
    ctl = _ctl(hass)
    return {
        "version": VERSION,
        "zones": list(ctl.data.zones.values()),
        "programs": list(ctl.data.programs.values()),
        "settings": ctl.data.settings,
        "state": ctl.runner.snapshot(),
    }


@callback
def async_register_websocket(hass: HomeAssistant) -> None:
    for cmd in (ws_get, ws_subscribe, ws_ensure, ws_run, ws_stop, ws_save, ws_delete):
        websocket_api.async_register_command(hass, cmd)


def _wrap(handler):
    """Turn SprinklerError into a websocket error the card can show."""
    async def inner(hass, connection, msg):
        try:
            result = await handler(hass, connection, msg)
        except SprinklerError as err:
            connection.send_error(msg["id"], "invalid", str(err))
            return
        connection.send_result(msg["id"], result)
    return inner


@websocket_api.websocket_command({vol.Required("type"): f"{DOMAIN}/get"})
@websocket_api.async_response
@_wrap
async def ws_get(hass, connection, msg):
    return {**_payload(hass), "options": _options(hass), "admin": connection.user.is_admin}


@websocket_api.websocket_command({vol.Required("type"): f"{DOMAIN}/subscribe"})
@callback
def ws_subscribe(hass, connection, msg):
    @callback
    def _send() -> None:
        if hass.data.get(DOMAIN) is not None:
            connection.send_message(websocket_api.event_message(msg["id"], _payload(hass)))

    unsubs = [async_dispatcher_connect(hass, SIGNAL_STATE, _send),
              async_dispatcher_connect(hass, SIGNAL_UPDATED, _send)]
    connection.subscriptions[msg["id"]] = lambda: [u() for u in unsubs]
    connection.send_result(msg["id"])
    _send()


@websocket_api.websocket_command({vol.Required("type"): f"{DOMAIN}/zone/ensure", vol.Required("entity"): str})
@websocket_api.async_response
@_wrap
async def ws_ensure(hass, connection, msg):
    ctl = _ctl(hass)
    zone = ctl.data.zone_for_entity(msg["entity"])
    if zone is None:
        if not connection.user.is_admin:
            raise SprinklerError("Only an administrator can add a new zone")
        zone = await ctl.data.ensure_zone(msg["entity"])
    return zone


@websocket_api.websocket_command({
    vol.Required("type"): f"{DOMAIN}/run",
    vol.Optional("zone"): str,
    vol.Optional("program"): str,
    vol.Optional("minutes"): vol.Coerce(float),
})
@websocket_api.async_response
@_wrap
async def ws_run(hass, connection, msg):
    ctl = _ctl(hass)
    if msg.get("program"):
        await ctl.runner.run_program(msg["program"])
    elif msg.get("zone"):
        await ctl.runner.run_zone(msg["zone"], msg.get("minutes"))
    else:
        raise SprinklerError("Give a zone or a program")
    return None


@websocket_api.websocket_command({vol.Required("type"): f"{DOMAIN}/stop", vol.Optional("zone"): str})
@websocket_api.async_response
@_wrap
async def ws_stop(hass, connection, msg):
    ctl = _ctl(hass)
    if msg.get("zone"):
        await ctl.runner.stop_zone(msg["zone"])
    else:
        await ctl.runner.stop_all()
    return None


@websocket_api.websocket_command({
    vol.Required("type"): f"{DOMAIN}/save",
    vol.Required("kind"): vol.In(["zone", "program", "settings", "rain_delay"]),
    vol.Required("data"): dict,
})
@websocket_api.require_admin
@websocket_api.async_response
@_wrap
async def ws_save(hass, connection, msg):
    ctl, data = _ctl(hass), msg["data"]
    if msg["kind"] == "zone":
        return await ctl.data.save_zone(data)
    if msg["kind"] == "program":
        return await ctl.data.save_program(data)
    if msg["kind"] == "rain_delay":
        await ctl.runner.rain_delay(float(data.get("hours") or 0))
        return ctl.data.settings
    return await ctl.data.save_settings(data)


@websocket_api.websocket_command({
    vol.Required("type"): f"{DOMAIN}/delete",
    vol.Required("kind"): vol.In(["zone", "program"]),
    vol.Required("item"): str,   # not "id": that is the websocket message id
})
@websocket_api.require_admin
@websocket_api.async_response
@_wrap
async def ws_delete(hass, connection, msg):
    ctl = _ctl(hass)
    if msg["kind"] == "zone":
        if ctl.runner.current and ctl.runner.current["zone"] == msg["item"]:
            await ctl.runner.stop_zone(msg["item"])
        await ctl.data.delete_zone(msg["item"])
    else:
        await ctl.data.delete_program(msg["item"])
    return None
