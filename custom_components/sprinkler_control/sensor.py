"""Sensors: what is watering now, and the next start of each schedule."""

from __future__ import annotations

from datetime import datetime
from typing import Any

from homeassistant.components.sensor import SensorDeviceClass, SensorEntity
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.entity import DeviceInfo
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.util import dt as dt_util

from .const import DOMAIN, NAME, SIGNAL_STATE, SIGNAL_UPDATED, VERSION

DEVICE = DeviceInfo(identifiers={(DOMAIN, DOMAIN)}, name=NAME, manufacturer="Nuvolares", sw_version=VERSION)


async def async_setup_entry(hass: HomeAssistant, entry, async_add_entities: AddEntitiesCallback) -> None:
    ctl = entry.runtime_data
    entities: list[SensorEntity] = [StatusSensor(ctl)]
    entities += [NextRunSensor(ctl, pid) for pid in ctl.data.programs]
    async_add_entities(entities)


class _Base(SensorEntity):
    _attr_has_entity_name = True
    _attr_should_poll = False
    _attr_device_info = DEVICE

    def __init__(self, ctl) -> None:
        self.ctl = ctl

    async def async_added_to_hass(self) -> None:
        for sig in (SIGNAL_STATE, SIGNAL_UPDATED):
            self.async_on_remove(async_dispatcher_connect(self.hass, sig, self._update))

    @callback
    def _update(self) -> None:
        self.async_write_ha_state()


class StatusSensor(_Base):
    """'idle' or the name of the zone that is watering."""

    _attr_name = "Status"
    _attr_unique_id = f"{DOMAIN}_status"
    _attr_icon = "mdi:sprinkler-variant"

    @property
    def native_value(self) -> str:
        cur = self.ctl.runner.current
        if not cur:
            return "idle"
        zone = self.ctl.data.zones.get(cur["zone"])
        return zone["name"] if zone else "running"

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        r, zones = self.ctl.runner, self.ctl.data.zones
        cur = r.current
        w = r.snapshot()["watering"]
        name = lambda zid: zones.get(zid, {}).get("name", zid)  # noqa: E731
        return {
            "zone": name(cur["zone"]) if cur else None,
            "ends": dt_util.as_local(datetime.fromtimestamp(cur["ends"], dt_util.UTC)).isoformat() if cur else None,
            "queue": [name(q["zone"]) for q in r.queue],
            "rain_delay_until": self.ctl.data.settings.get("rain_delay_until"),
            "seasonal": self.ctl.data.settings.get("seasonal"),
            "drought_level": w["level"] if w else None,
            "watering_allowed": w["allowed"] if w else None,
            "watering_rule": w["text"] if w else None,
            "last": self.ctl.data.history[0] if self.ctl.data.history else None,
        }


class NextRunSensor(_Base):
    """Next start of one schedule."""

    _attr_device_class = SensorDeviceClass.TIMESTAMP
    _attr_icon = "mdi:calendar-clock"

    def __init__(self, ctl, pid: str) -> None:
        super().__init__(ctl)
        self.pid = pid
        self._attr_unique_id = f"{DOMAIN}_{pid}_next"

    @property
    def name(self) -> str:
        p = self.ctl.data.programs.get(self.pid)
        return f"{p['name'] if p else 'Schedule'} next run"

    @property
    def available(self) -> bool:
        return self.pid in self.ctl.data.programs

    @property
    def native_value(self) -> datetime | None:
        iso = self.ctl.runner.snapshot()["next"].get(self.pid)
        return dt_util.parse_datetime(iso) if iso else None

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        return {"schedule": self.ctl.runner.snapshot()["describe"].get(self.pid)}
