"""One switch per schedule: on = the schedule waters automatically."""

from __future__ import annotations

from typing import Any

from homeassistant.components.switch import SwitchEntity
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .const import DOMAIN, SIGNAL_UPDATED
from .sensor import DEVICE


async def async_setup_entry(hass: HomeAssistant, entry, async_add_entities: AddEntitiesCallback) -> None:
    ctl = entry.runtime_data
    async_add_entities(ScheduleSwitch(ctl, pid) for pid in ctl.data.programs)


class ScheduleSwitch(SwitchEntity):
    _attr_has_entity_name = True
    _attr_should_poll = False
    _attr_device_info = DEVICE
    _attr_icon = "mdi:calendar-sync"

    def __init__(self, ctl, pid: str) -> None:
        self.ctl = ctl
        self.pid = pid
        self._attr_unique_id = f"{DOMAIN}_{pid}_enabled"

    @property
    def name(self) -> str:
        p = self.ctl.data.programs.get(self.pid)
        return p["name"] if p else "Schedule"

    @property
    def available(self) -> bool:
        return self.pid in self.ctl.data.programs

    @property
    def is_on(self) -> bool:
        return bool(self.ctl.data.programs.get(self.pid, {}).get("enabled"))

    async def async_turn_on(self, **kwargs: Any) -> None:
        await self.ctl.data.save_program({"id": self.pid, "enabled": True})

    async def async_turn_off(self, **kwargs: Any) -> None:
        await self.ctl.data.save_program({"id": self.pid, "enabled": False})

    async def async_added_to_hass(self) -> None:
        self.async_on_remove(async_dispatcher_connect(self.hass, SIGNAL_UPDATED, self._update))

    @callback
    def _update(self) -> None:
        self.async_write_ha_state()
