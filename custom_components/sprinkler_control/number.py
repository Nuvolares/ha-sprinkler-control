"""Numbers on the Sprinkler Control device: seasonal adjustment and rain delay."""

from __future__ import annotations

import math

from homeassistant.components.number import NumberEntity, NumberMode
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.util import dt as dt_util

from .const import DOMAIN, SIGNAL_STATE, SIGNAL_UPDATED
from .sensor import DEVICE


async def async_setup_entry(hass: HomeAssistant, entry, async_add_entities: AddEntitiesCallback) -> None:
    ctl = entry.runtime_data
    async_add_entities([SeasonalNumber(ctl), RainDelayNumber(ctl)])


class _Base(NumberEntity):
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


class SeasonalNumber(_Base):
    """Percent applied to every scheduled duration."""

    _attr_name = "Seasonal adjustment"
    _attr_unique_id = f"{DOMAIN}_seasonal"
    _attr_icon = "mdi:sun-thermometer-outline"
    _attr_native_min_value = 0
    _attr_native_max_value = 200
    _attr_native_step = 5
    _attr_native_unit_of_measurement = "%"
    _attr_mode = NumberMode.SLIDER

    @property
    def native_value(self) -> float:
        return float(self.ctl.data.settings.get("seasonal", 100))

    async def async_set_native_value(self, value: float) -> None:
        await self.ctl.data.save_settings({"seasonal": value})


class RainDelayNumber(_Base):
    """Days left without watering; set it to pause, 0 to clear."""

    _attr_name = "Rain delay"
    _attr_unique_id = f"{DOMAIN}_rain_delay"
    _attr_icon = "mdi:umbrella-outline"
    _attr_native_min_value = 0
    _attr_native_max_value = 14
    _attr_native_step = 1
    _attr_native_unit_of_measurement = "d"
    _attr_mode = NumberMode.BOX

    @property
    def native_value(self) -> float:
        until = dt_util.parse_datetime(self.ctl.data.settings.get("rain_delay_until") or "")
        if not until:
            return 0
        left = (until - dt_util.now()).total_seconds()
        return float(math.ceil(left / 86400)) if left > 0 else 0

    async def async_set_native_value(self, value: float) -> None:
        await self.ctl.runner.rain_delay(value * 24)
