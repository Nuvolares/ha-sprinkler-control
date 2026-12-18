"""Buttons on the Sprinkler Control device: water a zone, run a schedule, stop everything.

They do the same as the play / stop buttons in the settings card, so everything the
card can do is also available on the integration's own device page (and to automations).
"""

from __future__ import annotations

from homeassistant.components.button import ButtonEntity
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .const import DOMAIN, SIGNAL_UPDATED
from .sensor import DEVICE


async def async_setup_entry(hass: HomeAssistant, entry, async_add_entities: AddEntitiesCallback) -> None:
    ctl = entry.runtime_data
    entities: list[ButtonEntity] = [StopAllButton(ctl)]
    entities += [ZoneButton(ctl, zid) for zid in ctl.data.zones]
    entities += [ProgramButton(ctl, pid) for pid in ctl.data.programs]
    async_add_entities(entities)


class _Base(ButtonEntity):
    _attr_has_entity_name = True
    _attr_should_poll = False
    _attr_device_info = DEVICE

    def __init__(self, ctl) -> None:
        self.ctl = ctl

    async def async_added_to_hass(self) -> None:
        self.async_on_remove(async_dispatcher_connect(self.hass, SIGNAL_UPDATED, self._update))

    @callback
    def _update(self) -> None:
        self.async_write_ha_state()


class StopAllButton(_Base):
    _attr_name = "Stop all"
    _attr_unique_id = f"{DOMAIN}_stop_all"
    _attr_icon = "mdi:stop-circle-outline"

    async def async_press(self) -> None:
        await self.ctl.runner.stop_all()


class ZoneButton(_Base):
    """Water one zone for its Tap run minutes."""

    def __init__(self, ctl, zid: str) -> None:
        super().__init__(ctl)
        self.zid = zid
        self._attr_unique_id = f"{DOMAIN}_{zid}_water"

    @property
    def _zone(self) -> dict:
        return self.ctl.data.zones.get(self.zid) or {}

    @property
    def name(self) -> str:
        return f"Water {self._zone.get('name', 'zone')}"

    @property
    def icon(self) -> str:
        return self._zone.get("icon") or "mdi:sprinkler-variant"

    @property
    def available(self) -> bool:
        return self.zid in self.ctl.data.zones

    async def async_press(self) -> None:
        await self.ctl.runner.run_zone(self.zid)


class ProgramButton(_Base):
    """Run one schedule now (all its sprinklers, one after another)."""

    _attr_icon = "mdi:play-circle-outline"

    def __init__(self, ctl, pid: str) -> None:
        super().__init__(ctl)
        self.pid = pid
        self._attr_unique_id = f"{DOMAIN}_{pid}_run"

    @property
    def name(self) -> str:
        p = self.ctl.data.programs.get(self.pid) or {}
        return f"Run {p.get('name', 'schedule')} now"

    @property
    def available(self) -> bool:
        return self.pid in self.ctl.data.programs

    async def async_press(self) -> None:
        await self.ctl.runner.run_program(self.pid)
