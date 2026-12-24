"""Pure scheduling logic (no Home Assistant imports, so it can be unit tested).

A program waters on chosen weekdays (``days``: 0 = Monday … 6 = Sunday) or
every N days (``interval_days`` counted from ``anchor``), at one or more start
times (``starts``: "HH:MM"). Rules can skip a run (rain delay, rain sensor,
rain forecast, freezing temperature) and a seasonal percentage scales every
duration.
"""

from __future__ import annotations

from datetime import date, datetime, timedelta
from typing import Any

DAY_NAMES = ("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")


def parse_hhmm(value: str) -> tuple[int, int] | None:
    """'06:30' -> (6, 30); anything invalid -> None."""
    try:
        h, m = str(value).strip().split(":")[:2]
        hh, mm = int(h), int(m)
    except (ValueError, AttributeError):
        return None
    if 0 <= hh < 24 and 0 <= mm < 60:
        return hh, mm
    return None


def runs_on(program: dict[str, Any], day: date) -> bool:
    """Does the program water on this calendar day?"""
    interval = int(program.get("interval_days") or 0)
    if interval > 0:
        try:
            anchor = date.fromisoformat(program.get("anchor") or "")
        except ValueError:
            anchor = day
        return (day - anchor).days % interval == 0
    return day.weekday() in (program.get("days") or [])


def is_due(program: dict[str, Any], now: datetime) -> bool:
    """True in the minute a program should start (call once per minute)."""
    if not program.get("enabled", True) or not program_zones(program):
        return False
    if not runs_on(program, now.date()):
        return False
    return any(parse_hhmm(s) == (now.hour, now.minute) for s in program.get("starts") or [])


def next_run(program: dict[str, Any], now: datetime, horizon_days: int = 60, allowed: Any = None) -> datetime | None:
    """The next start after ``now`` (same tzinfo as ``now``), or None. ``allowed(start)`` can rule starts out."""
    if not program.get("enabled", True) or not program_zones(program):
        return None
    times = sorted(t for t in (parse_hhmm(s) for s in program.get("starts") or []) if t)
    if not times:
        return None
    for offset in range(horizon_days + 1):
        day = now.date() + timedelta(days=offset)
        if not runs_on(program, day):
            continue
        for hh, mm in times:
            when = now.replace(year=day.year, month=day.month, day=day.day,
                               hour=hh, minute=mm, second=0, microsecond=0)
            if when > now and (allowed is None or allowed(when)):
                return when
    return None


def program_zones(program: dict[str, Any]) -> list[dict[str, Any]]:
    """The program's zone steps that actually water (minutes > 0)."""
    return [z for z in program.get("zones") or [] if z.get("zone") and float(z.get("minutes") or 0) > 0]


def scaled_seconds(minutes: float, seasonal_pct: float) -> int:
    """Minutes scaled by the seasonal percentage, in whole seconds (at least 30 s)."""
    secs = float(minutes) * 60 * max(0.0, float(seasonal_pct)) / 100
    return 0 if secs <= 0 else max(30, int(round(secs)))


def skip_reason(settings: dict[str, Any], conditions: dict[str, Any], now: datetime) -> str | None:
    """Why a scheduled run should be skipped, or None to water.

    ``conditions`` holds what the integration read from Home Assistant:
      rain_sensor_on: bool | None
      rain_probability: float | None   (today's forecast, %)
      temperature: float | None        (outdoor, in the unit of freeze_temp)
    """
    until = settings.get("rain_delay_until")
    if until:
        try:
            until_dt = datetime.fromisoformat(until)
            if until_dt.tzinfo is None and now.tzinfo is not None:
                until_dt = until_dt.replace(tzinfo=now.tzinfo)
            if until_dt > now:
                return f"rain delay until {until_dt.strftime('%a %H:%M')}"
        except ValueError:
            pass
    if settings.get("rain_sensor") and conditions.get("rain_sensor_on"):
        return "rain sensor reports rain"
    prob = conditions.get("rain_probability")
    limit = settings.get("rain_probability")
    if settings.get("weather") and limit and prob is not None and float(prob) >= float(limit):
        return f"{int(prob)}% chance of rain today"
    temp = conditions.get("temperature")
    freeze = settings.get("freeze_temp")
    if freeze is not None and freeze != "" and temp is not None and float(temp) <= float(freeze):
        return f"too cold ({temp:g}°)"
    return None


def build_queue(program: dict[str, Any], zones: dict[str, dict[str, Any]], seasonal_pct: float) -> list[dict[str, Any]]:
    """Program steps -> run queue entries [{zone, seconds}], skipping unknown zones and capping at max."""
    queue = []
    for step in program_zones(program):
        zone = zones.get(step["zone"])
        if not zone:
            continue
        secs = scaled_seconds(float(step["minutes"]), seasonal_pct)
        cap = float(zone.get("max_minutes") or 0) * 60
        if cap > 0:
            secs = min(secs, int(cap))
        if secs > 0:
            queue.append({"zone": step["zone"], "seconds": secs})
    return queue


def describe(program: dict[str, Any]) -> str:
    """Short human summary: 'Mon, Wed, Fri 06:00' or 'Every 3 days 05:30, 19:00'."""
    starts = ", ".join(s for s in program.get("starts") or [] if parse_hhmm(s))
    interval = int(program.get("interval_days") or 0)
    if interval > 0:
        when = "Every day" if interval == 1 else f"Every {interval} days"
    else:
        days = sorted(program.get("days") or [])
        if len(days) == 7:
            when = "Every day"
        elif not days:
            when = "No days"
        else:
            when = ", ".join(DAY_NAMES[d] for d in days if 0 <= d < 7)
    return f"{when} {starts}".strip()
