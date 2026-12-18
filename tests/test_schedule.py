"""Tests for the pure scheduling logic (run: python -m pytest tests)."""

from datetime import datetime, timedelta, timezone
import importlib.util
from pathlib import Path

_spec = importlib.util.spec_from_file_location(
    "schedule", Path(__file__).parent.parent / "custom_components" / "sprinkler_control" / "schedule.py")
s = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(s)

TZ = timezone(timedelta(hours=-5))
ZONES = {"a": {"id": "a", "max_minutes": 30}, "b": {"id": "b", "max_minutes": 10}}


def prog(**kw):
    base = {"id": "p", "name": "Lawn", "enabled": True, "days": [0, 2, 4], "interval_days": 0,
            "starts": ["06:00"], "zones": [{"zone": "a", "minutes": 15}]}
    return {**base, **kw}


def at(y, mo, d, h=0, mi=0):
    return datetime(y, mo, d, h, mi, tzinfo=TZ)


def test_parse_hhmm():
    assert s.parse_hhmm("06:05") == (6, 5)
    assert s.parse_hhmm("24:00") is None
    assert s.parse_hhmm("x") is None


def test_due_on_weekday_and_time():
    p = prog()  # Mon, Wed, Fri 06:00
    assert s.is_due(p, at(2026, 12, 14, 6, 0))       # Monday
    assert not s.is_due(p, at(2026, 12, 14, 6, 1))
    assert not s.is_due(p, at(2026, 12, 15, 6, 0))   # Tuesday


def test_disabled_or_empty_never_due():
    assert not s.is_due(prog(enabled=False), at(2026, 12, 14, 6, 0))
    assert not s.is_due(prog(zones=[{"zone": "a", "minutes": 0}]), at(2026, 12, 14, 6, 0))
    assert s.next_run(prog(enabled=False), at(2026, 12, 14)) is None


def test_interval_days():
    p = prog(interval_days=3, anchor="2026-12-14")
    assert s.is_due(p, at(2026, 12, 17, 6, 0))
    assert not s.is_due(p, at(2026, 12, 16, 6, 0))
    assert s.next_run(p, at(2026, 12, 14, 7, 0)) == at(2026, 12, 17, 6, 0)


def test_next_run_same_day_and_multiple_starts():
    p = prog(starts=["19:00", "06:00"])
    assert s.next_run(p, at(2026, 12, 14, 5, 0)) == at(2026, 12, 14, 6, 0)
    assert s.next_run(p, at(2026, 12, 14, 6, 0)) == at(2026, 12, 14, 19, 0)
    assert s.next_run(p, at(2026, 12, 14, 20, 0)) == at(2026, 12, 16, 6, 0)


def test_build_queue_scales_and_caps():
    p = prog(zones=[{"zone": "a", "minutes": 20}, {"zone": "b", "minutes": 20}, {"zone": "gone", "minutes": 5}])
    q = s.build_queue(p, ZONES, 50)
    assert q == [{"zone": "a", "seconds": 600}, {"zone": "b", "seconds": 600}]
    q = s.build_queue(p, ZONES, 200)
    assert q == [{"zone": "a", "seconds": 1800}, {"zone": "b", "seconds": 600}]   # capped at max
    assert s.build_queue(p, ZONES, 0) == []


def test_skip_reasons():
    now = at(2026, 7, 1, 6, 0)
    base = {"weather": "weather.home", "rain_probability": 60, "freeze_temp": 40, "rain_sensor": ""}
    dry = {"rain_sensor_on": None, "rain_probability": 10, "temperature": 70}
    assert s.skip_reason(base, dry, now) is None
    assert "rain" in s.skip_reason(base, {**dry, "rain_probability": 80}, now)
    assert "cold" in s.skip_reason(base, {**dry, "temperature": 38}, now)
    assert s.skip_reason({**base, "freeze_temp": ""}, {**dry, "temperature": 30}, now) is None
    assert "sensor" in s.skip_reason({**base, "rain_sensor": "binary_sensor.rain"}, {**dry, "rain_sensor_on": True}, now)
    delayed = {**base, "rain_delay_until": (now + timedelta(hours=5)).isoformat()}
    assert "delay" in s.skip_reason(delayed, dry, now)
    past = {**base, "rain_delay_until": (now - timedelta(hours=1)).isoformat()}
    assert s.skip_reason(past, dry, now) is None


def test_describe():
    assert s.describe(prog()) == "Mon, Wed, Fri 06:00"
    assert s.describe(prog(interval_days=2, starts=["05:30", "19:00"])) == "Every 2 days 05:30, 19:00"
    assert s.describe(prog(days=list(range(7)))) == "Every day 06:00"
