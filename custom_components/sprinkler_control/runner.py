"""The runner: opens one zone at a time, closes it on time, follows the queue.

Rules it keeps:
- Only one zone waters at a time (water pressure); everything else waits in the queue.
- Every run is capped at the zone's max minutes.
- A valve opened outside this integration (its own tile, the device, an
  automation) is closed after the zone's max minutes too.
- Scheduled watering keeps to the local watering rules (watering.py): it doesn't start
  outside the allowed time and ends when that time ends. Watering by hand isn't blocked.
- What is running is saved, so after a restart an expired run is closed
  and an unexpired one is finished on time.
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timedelta
import logging
import time
from typing import Any

from homeassistant.const import STATE_ON
from homeassistant.core import CALLBACK_TYPE, Event, EventStateChangedData, HomeAssistant, callback
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.dispatcher import async_dispatcher_connect, async_dispatcher_send
from homeassistant.helpers.event import (
    async_call_later,
    async_track_state_change_event,
    async_track_time_change,
    async_track_time_interval,
)
from homeassistant.util import dt as dt_util

from .const import SIGNAL_STATE, SIGNAL_UPDATED
from .schedule import build_queue, describe, is_due, next_run, skip_reason
from .store import SprinklerData, SprinklerError
from . import watering

_LOGGER = logging.getLogger(__name__)

DROUGHT_CHECK = timedelta(hours=12)
MAX_PAGE_BYTES = 3_000_000

OPEN_STATES = ("open", "opening", STATE_ON)


def is_open(state: str | None) -> bool:
    return state in OPEN_STATES


class SprinklerRunner:
    def __init__(self, hass: HomeAssistant, data: SprinklerData) -> None:
        self.hass = hass
        self.data = data
        self.current: dict[str, Any] | None = None   # {zone, ends, seconds, source}
        self.queue: list[dict[str, Any]] = []        # [{zone, seconds, source}]
        self.external: dict[str, float] = {}         # zone id -> time it will be closed
        self._timer: CALLBACK_TYPE | None = None
        self._ext_timers: dict[str, CALLBACK_TYPE] = {}
        self._unsubs: list[CALLBACK_TYPE] = []
        self._unsub_states: CALLBACK_TYPE | None = None
        self._expected: dict[str, bool] = {}         # entity -> state we just asked for (True = open)
        self._lock = asyncio.Lock()
        self._checking = False

    # ------------------------------------------------------------ lifecycle
    async def async_start(self) -> None:
        await self._restore()   # first: anything below would save the (still empty) run state
        self._unsubs.append(async_track_time_change(self.hass, self._tick, second=0))
        self._unsubs.append(async_dispatcher_connect(self.hass, SIGNAL_UPDATED, self._watch_valves))
        self._unsubs.append(async_dispatcher_connect(self.hass, SIGNAL_UPDATED, self._drought_settings_changed))
        self._unsubs.append(async_track_time_interval(self.hass, self._drought_tick, DROUGHT_CHECK))
        self._watch_valves()
        # valves already open when we start: put them under the max-minutes guard
        for zone in self.data.zones.values():
            st = self.hass.states.get(zone["entity"])
            if st and is_open(st.state) and (not self.current or self.current["zone"] != zone["id"]):
                self._guard_external(zone)
        self.hass.async_create_background_task(self.check_drought(), "sprinkler_control drought check")

    @callback
    def async_stop(self, save: bool = True) -> None:
        for u in self._unsubs:
            u()
        self._unsubs.clear()
        if self._unsub_states:
            self._unsub_states()
        if self._timer:
            self._timer()
        for t in self._ext_timers.values():
            t()
        self._persist(save)

    async def _restore(self) -> None:
        saved = self.data.run_state or {}
        cur = saved.get("current")
        if not cur or cur.get("zone") not in self.data.zones:
            return
        zone = self.data.zones[cur["zone"]]
        left = float(cur.get("ends", 0)) - time.time()
        if left <= 0:
            _LOGGER.info("Closing %s: its run ended while Home Assistant was stopped", zone["entity"])
            await self._set_valve(zone, False)
            self._log("stopped", zone=zone["id"], note="ended during restart")
            self.data.run_state = {}
            self.data.schedule_save()
            return
        self.current = cur
        self.queue = [q for q in saved.get("queue", []) if q.get("zone") in self.data.zones]
        await self._set_valve(zone, True)
        self._timer = async_call_later(self.hass, left, self._finish_current)
        self._changed()

    # ------------------------------------------------------------ public API
    async def run_zone(self, zone_ref: str, minutes: float | None = None, source: str = "manual") -> None:
        zone = self.data.resolve_zone(zone_ref)
        mins = float(minutes) if minutes else float(zone.get("minutes") or 10)
        secs = int(min(mins, float(zone.get("max_minutes") or mins)) * 60)
        if secs <= 0:
            raise SprinklerError("Duration must be more than 0 minutes")
        async with self._lock:
            if self.current and self.current["zone"] == zone["id"]:
                return
            self.queue = [q for q in self.queue if q["zone"] != zone["id"]]
            self.queue.append({"zone": zone["id"], "seconds": secs, "source": source})
            if not self.current:
                await self._start_next()
            else:
                self._changed()

    async def run_program(self, program_ref: str, scheduled: bool = False) -> str | None:
        """Queue a program's zones. Returns the skip reason if rules prevented it."""
        prog = self.data.resolve_program(program_ref)
        rule = watering.make_rule(self.data.settings, self.data.drought) if scheduled else None
        if scheduled:
            reason = watering.blocked_reason(rule, dt_util.now()) or skip_reason(
                self.data.settings, await self._conditions(), dt_util.now())
            if reason:
                self._log("skipped", program=prog["id"], note=reason)
                await self._notify(f"{prog['name']} skipped", f"Watering skipped: {reason}.")
                self._changed()
                return reason
        steps = build_queue(prog, self.data.zones, self.data.settings.get("seasonal", 100))
        if not steps:
            raise SprinklerError("This schedule has no zones with minutes")
        if rule and (end := watering.allowed_until(rule, dt_util.now())):
            steps = [{**step, "until": end.timestamp()} for step in steps]
        async with self._lock:
            for step in steps:
                self.queue = [q for q in self.queue if q["zone"] != step["zone"]]
                self.queue.append({**step, "source": prog["id"]})
            self._log("started", program=prog["id"],
                      note=f"{len(steps)} zone(s), {round(sum(s['seconds'] for s in steps) / 60)} min")
            if not self.current:
                await self._start_next()
            else:
                self._changed()
        if scheduled:
            await self._notify(f"{prog['name']} started",
                               f"Watering {len(steps)} zone(s) for about {round(sum(s['seconds'] for s in steps) / 60)} minutes.")
        return None

    async def stop_zone(self, zone_ref: str) -> None:
        zone = self.data.resolve_zone(zone_ref)
        async with self._lock:
            before = len(self.queue)
            self.queue = [q for q in self.queue if q["zone"] != zone["id"]]
            if self.current and self.current["zone"] == zone["id"]:
                await self._close_current("stopped")
                await self._start_next()
            elif zone["id"] in self.external or before == len(self.queue):
                await self._set_valve(zone, False)
            self._changed()

    async def stop_all(self) -> None:
        async with self._lock:
            self.queue = []
            if self.current:
                await self._close_current("stopped")
            for zid in list(self.external):
                if zid in self.data.zones:
                    await self._set_valve(self.data.zones[zid], False)
            self._changed()

    async def rain_delay(self, hours: float) -> None:
        until = dt_util.now().timestamp() + max(0.0, float(hours)) * 3600
        value = dt_util.as_local(datetime.fromtimestamp(until, dt_util.UTC)).isoformat() if hours > 0 else None
        await self.data.save_settings({"rain_delay_until": value})
        self._changed()

    def snapshot(self) -> dict[str, Any]:
        """Everything the card shows about what is happening."""
        now = dt_util.now()
        nxt = {}
        rule = watering.make_rule(self.data.settings, self.data.drought)
        ok = (lambda start: watering.allowed(rule, start)) if rule else None
        for p in self.data.programs.values():
            n = next_run(p, now, allowed=ok)
            nxt[p["id"]] = n.isoformat() if n else None
        return {
            "now": time.time(),
            "current": self.current,
            "queue": self.queue,
            "external": self.external,
            "next": nxt,
            "describe": {p["id"]: describe(p) for p in self.data.programs.values()},
            "history": self.data.history[:10],
            "watering": self._watering(rule, now),
        }

    def _watering(self, rule: dict[str, Any] | None, now: datetime) -> dict[str, Any] | None:
        """The local watering rules right now, for the card and Configure."""
        if rule is None:
            return None
        s, drought = self.data.settings, self.data.drought
        auto = s.get("drought_level", "auto") == "auto"
        warnings = []
        if auto and rule["level"] is None:
            warnings.append("The drought level isn't known yet. Check the official page or set it by hand."
                            + (f" ({drought['error']})" if drought.get("error") else ""))
        elif auto and (drought.get("error") or watering.stale(drought, now)):
            warnings.append(f"Couldn't read the official page; still using level {rule['level']}."
                            + (f" ({drought['error']})" if drought.get("error") else ""))
        if rule["level"] == 2 and not rule["address"]:
            warnings.append("Set whether your house number is even or odd: at level 2 it decides your two days.")
        until, nxt = watering.allowed_until(rule, now), watering.next_allowed(rule, now)
        gap = int(s.get("gap_seconds") or 0)
        clash = {}
        for p in self.data.programs.values():
            steps = build_queue(p, self.data.zones, s.get("seasonal", 100))
            secs = sum(x["seconds"] for x in steps) + gap * max(0, len(steps) - 1)
            if found := watering.conflicts(p, rule, now, secs):
                clash[p["id"]] = found
        return {
            "level": rule["level"],
            "auto": auto,
            "text": watering.describe_rule(rule),
            "allowed": until is not None,
            "until": until.isoformat() if until else None,
            "next": nxt.isoformat() if nxt else None,
            "checked": drought.get("checked") if auto else None,
            "says": drought.get("text") if auto else None,
            "page": s.get("drought_page") or watering.DEFAULT_PAGE,
            "warnings": warnings,
            "conflicts": clash,
        }

    # ------------------------------------------------------------ drought level
    @callback
    def _drought_settings_changed(self) -> None:
        """Rules switched on or another page chosen: read it now instead of at the next check."""
        page = self.data.settings.get("drought_page") or watering.DEFAULT_PAGE
        if self.data.drought.get("page") != page:
            self.hass.async_create_background_task(self.check_drought(), "sprinkler_control drought check")

    async def _drought_tick(self, _now: Any = None) -> None:
        await self.check_drought()

    async def check_drought(self) -> None:
        """Read the drought level from the official page. On any problem the last known level stays."""
        s = self.data.settings
        if s.get("watering_rules") != watering.GEORGIA or s.get("drought_level", "auto") != "auto" or self._checking:
            return
        self._checking = True
        page, old = s.get("drought_page") or watering.DEFAULT_PAGE, self.data.drought
        try:
            async with asyncio.timeout(40):
                async with async_get_clientsession(self.hass).get(page) as resp:
                    resp.raise_for_status()
                    raw = bytearray()
                    async for chunk in resp.content.iter_chunked(65536):
                        raw += chunk
                        if len(raw) > MAX_PAGE_BYTES:
                            raise ValueError("the page is too large")
            found = await self.hass.async_add_executor_job(
                watering.level_from_page, raw.decode("utf-8", errors="replace"))
            if found is None:
                raise ValueError("the page doesn't clearly state a level")
            new = {"level": found[0], "text": found[1], "checked": dt_util.now().isoformat(timespec="seconds"), "page": page}
        except Exception as err:  # noqa: BLE001 - shown in the card; the last known level stays in force
            _LOGGER.warning("Could not read the drought level from %s: %s", page, err or type(err).__name__)
            new = {**old, "page": page, "error": str(err)[:120] or type(err).__name__}
        finally:
            self._checking = False
        self.data.drought = new
        self._changed()   # saves too
        if old.get("level") is not None and new["level"] != old["level"]:
            rule = watering.make_rule(s, new)
            if rule:
                await self._notify(f"Drought level is now {new['level']}",
                                   f"{watering.describe_rule(rule)}. Sprinkler schedules follow this automatically.")
        # the page setting may have changed while we were reading
        if (s.get("drought_page") or watering.DEFAULT_PAGE) != page:
            await self.check_drought()

    # ------------------------------------------------------------ internals
    async def _start_next(self) -> None:
        while self.queue and not self.current:
            item = self.queue.pop(0)
            zone = self.data.zones.get(item["zone"])
            if not zone:
                continue
            if item.get("until"):   # scheduled: end when the allowed watering time ends
                left = int(item["until"] - time.time())
                if left < 30:
                    self._log("skipped", zone=zone["id"], note="allowed watering time is over")
                    continue
                if left < item["seconds"]:
                    self._log("shortened", zone=zone["id"], note=f"to {max(1, round(left / 60))} min: allowed watering time ends")
                    item = {**item, "seconds": left}
            ok = await self._set_valve(zone, True)
            if not ok:
                self._log("failed", zone=zone["id"], note="valve unavailable")
                await self._notify("Sprinkler problem", f"{zone['name']} could not be opened (valve unavailable).")
                continue
            self.external.pop(zone["id"], None)
            if zone["id"] in self._ext_timers:
                self._ext_timers.pop(zone["id"])()
            self.current = {**item, "ends": time.time() + item["seconds"], "started": time.time()}
            self._timer = async_call_later(self.hass, item["seconds"], self._finish_current)
        self._changed()

    async def _finish_current(self, _now: Any = None) -> None:
        self._timer = None
        async with self._lock:
            if not self.current:
                return
            await self._close_current("done")
            gap = int(self.data.settings.get("gap_seconds") or 0)
            if self.queue and gap:
                self._changed()
                self._timer = async_call_later(self.hass, gap, self._after_gap)
                return
            await self._start_next()

    async def _after_gap(self, _now: Any = None) -> None:
        self._timer = None
        async with self._lock:
            if not self.current:
                await self._start_next()

    async def _close_current(self, result: str) -> None:
        cur, self.current = self.current, None
        if self._timer:
            self._timer()
            self._timer = None
        zone = self.data.zones.get(cur["zone"]) if cur else None
        if zone:
            await self._set_valve(zone, False)
            ran = round((time.time() - cur.get("started", time.time())) / 60, 1)
            self._log(result, zone=zone["id"], program=cur.get("source") if cur.get("source") != "manual" else None,
                      note=f"{ran:g} min")

    async def _set_valve(self, zone: dict[str, Any], open_: bool) -> bool:
        entity = zone["entity"]
        st = self.hass.states.get(entity)
        if st is None or st.state == "unavailable":
            return False
        domain = entity.split(".")[0]
        if domain == "valve":
            service = "open_valve" if open_ else "close_valve"
        else:
            service = "turn_on" if open_ else "turn_off"
        self._expected[entity] = open_
        try:
            await self.hass.services.async_call(domain, service, {"entity_id": entity}, blocking=True)
        except Exception as err:  # noqa: BLE001 - report any device error to the card
            _LOGGER.warning("Could not %s %s: %s", service, entity, err)
            self._expected.pop(entity, None)
            return False
        return True

    @callback
    def _watch_valves(self) -> None:
        if self._unsub_states:
            self._unsub_states()
            self._unsub_states = None
        entities = [z["entity"] for z in self.data.zones.values()]
        if entities:
            self._unsub_states = async_track_state_change_event(self.hass, entities, self._valve_changed)
        self._changed()

    @callback
    def _valve_changed(self, event: Event[EventStateChangedData]) -> None:
        new = event.data["new_state"]
        entity = event.data["entity_id"]
        zone = self.data.zone_for_entity(entity)
        if not zone or new is None:
            return
        opened = is_open(new.state)
        expected = self._expected.get(entity)
        if expected is not None and expected == opened:
            self._expected.pop(entity, None)
            return
        if new.state in ("opening", "closing", "unavailable", "unknown"):
            return
        if self.current and self.current["zone"] == zone["id"] and not opened:
            # closed by hand (or by the device) while we were running it: move on
            self.hass.async_create_task(self._closed_by_hand())
        elif opened and not (self.current and self.current["zone"] == zone["id"]):
            self._guard_external(zone)
        elif not opened and zone["id"] in self.external:
            self.external.pop(zone["id"], None)
            if zone["id"] in self._ext_timers:
                self._ext_timers.pop(zone["id"])()
            self._changed()

    async def _closed_by_hand(self) -> None:
        async with self._lock:
            if not self.current:
                return
            cur, self.current = self.current, None
            if self._timer:
                self._timer()
                self._timer = None
            self._log("stopped", zone=cur["zone"], note="closed outside the card")
            await self._start_next()

    @callback
    def _guard_external(self, zone: dict[str, Any]) -> None:
        """Opened outside the integration: close it after the zone's max minutes."""
        secs = float(zone.get("max_minutes") or 30) * 60
        if zone["id"] in self._ext_timers:
            return
        self.external[zone["id"]] = time.time() + secs

        async def _close(_now: Any) -> None:
            self._ext_timers.pop(zone["id"], None)
            if zone["id"] in self.external:
                self.external.pop(zone["id"], None)
                await self._set_valve(zone, False)
                self._log("safety_close", zone=zone["id"], note=f"open longer than {zone.get('max_minutes')} min")
                await self._notify("Sprinkler closed", f"{zone['name']} was open longer than "
                                                        f"{zone.get('max_minutes'):g} minutes and was closed.")
                self._changed()

        self._ext_timers[zone["id"]] = async_call_later(self.hass, secs, _close)
        self._changed()

    async def _tick(self, now: datetime) -> None:
        now = dt_util.as_local(now)
        for prog in list(self.data.programs.values()):
            if is_due(prog, now):
                try:
                    await self.run_program(prog["id"], scheduled=True)
                except SprinklerError as err:
                    _LOGGER.warning("Schedule %s not started: %s", prog["name"], err)
        if now.minute == 0:
            self._changed()   # refresh "next run" for sensors

    async def _conditions(self) -> dict[str, Any]:
        s = self.data.settings
        cond: dict[str, Any] = {"rain_sensor_on": None, "rain_probability": None, "temperature": None}
        if s.get("rain_sensor"):
            st = self.hass.states.get(s["rain_sensor"])
            cond["rain_sensor_on"] = bool(st and st.state == STATE_ON)
        weather = s.get("weather")
        if weather and self.hass.states.get(weather):
            try:
                resp = await self.hass.services.async_call(
                    "weather", "get_forecasts", {"entity_id": weather, "type": "daily"},
                    blocking=True, return_response=True)
                fc = (resp or {}).get(weather, {}).get("forecast") or []
                if fc:
                    cond["rain_probability"] = fc[0].get("precipitation_probability")
            except Exception as err:  # noqa: BLE001 - a missing forecast must not block watering
                _LOGGER.debug("No forecast from %s: %s", weather, err)
        temp = None
        if s.get("temp_sensor"):
            st = self.hass.states.get(s["temp_sensor"])
            try:
                temp = float(st.state) if st else None
            except ValueError:
                temp = None
        elif weather and (st := self.hass.states.get(weather)):
            temp = st.attributes.get("temperature")
        cond["temperature"] = temp
        return cond

    async def _notify(self, title: str, message: str) -> None:
        for svc in self.data.settings.get("notify") or []:
            if self.hass.services.has_service("notify", svc):
                try:
                    await self.hass.services.async_call("notify", svc, {"title": title, "message": message})
                except Exception as err:  # noqa: BLE001
                    _LOGGER.warning("notify.%s failed: %s", svc, err)

    def _log(self, result: str, **kw: Any) -> None:
        self.data.add_history({"time": dt_util.now().isoformat(timespec="seconds"), "result": result,
                               **{k: v for k, v in kw.items() if v is not None}})

    def _persist(self, save: bool = True) -> None:
        self.data.run_state = {"current": self.current, "queue": self.queue} if self.current else {}
        if save:
            self.data.schedule_save()

    @callback
    def _changed(self) -> None:
        self._persist()
        async_dispatcher_send(self.hass, SIGNAL_STATE)
