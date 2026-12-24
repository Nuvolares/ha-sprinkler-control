"""Tests for the watering rules and for reading the drought level from official pages."""

from datetime import datetime, timedelta, timezone
import importlib.util
from pathlib import Path
import sys
import types

ROOT = Path(__file__).parent.parent / "custom_components" / "sprinkler_control"
_pkg = types.ModuleType("sc_pure")
_pkg.__path__ = [str(ROOT)]
sys.modules["sc_pure"] = _pkg


def _load(name):
    spec = importlib.util.spec_from_file_location(f"sc_pure.{name}", ROOT / f"{name}.py")
    mod = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = mod
    spec.loader.exec_module(mod)
    return mod


s, w = _load("schedule"), _load("watering")
TZ = timezone(timedelta(hours=-4))


def at(d, h=0, mi=0):
    return datetime(2026, 7, d, h, mi, tzinfo=TZ)   # July 1, 2026 is a Wednesday


def rule(level=1, address="even"):
    return {"level": level, "address": address}


def test_off_and_level_source():
    assert w.make_rule({}, {"level": 2}) is None
    on = {"watering_rules": "georgia", "drought_level": "auto", "address": "odd"}
    assert w.make_rule(on, {"level": 2}) == {"level": 2, "address": "odd"}
    assert w.make_rule(on, {})["level"] is None
    assert w.make_rule({**on, "drought_level": "0"}, {"level": 2})["level"] == 0


def test_hours():
    for level in (None, 0, 1):
        r = rule(level)
        assert w.allowed(r, at(1, 9, 59)) and not w.allowed(r, at(1, 10, 0))
        assert not w.allowed(r, at(1, 15, 59)) and w.allowed(r, at(1, 16, 0))
    assert w.allowed_until(rule(), at(1, 6)) == at(1, 10)
    assert w.allowed_until(rule(), at(1, 20)) == at(2, 10)
    assert w.next_allowed(rule(), at(1, 12)) == at(1, 16)
    assert w.next_allowed(rule(), at(1, 6)) is None


def test_level_2_days():
    assert [d for d in range(1, 8) if w.allowed(rule(2, "even"), at(d, 6))] == [1, 4]   # Wed, Sat
    assert [d for d in range(1, 8) if w.allowed(rule(2, "odd"), at(d, 6))] == [2, 5]    # Thu, Sun
    assert w.allowed_until(rule(2, "even"), at(1, 20)) == at(2, 0)      # ends at midnight
    assert w.next_allowed(rule(2, "even"), at(1, 12)) == at(1, 16)
    assert w.next_allowed(rule(2, "even"), at(2, 6)) == at(4, 0)
    assert w.allowed(rule(2, ""), at(3, 6))                             # address unknown: hours only


def test_level_3():
    assert not w.allowed(rule(3), at(1, 6))
    assert w.next_allowed(rule(3), at(1, 6)) is None
    assert "level 3" in w.blocked_reason(rule(3), at(1, 6))
    assert w.blocked_reason(None, at(1, 12)) is None


def prog(**kw):
    return {"id": "p", "enabled": True, "days": [0, 2, 4], "starts": ["06:00"], "zones": [{"zone": "a", "minutes": 20}], **kw}


def test_next_run_skips_forbidden_starts():
    r = rule(2, "even")
    assert s.next_run(prog(), at(1, 7), allowed=lambda x: w.allowed(r, x)) == at(8, 6)   # Fri, Mon are out
    assert s.next_run(prog(starts=["12:00"]), at(1, 7), allowed=lambda x: w.allowed(rule(), x)) is None


def test_conflicts():
    now = at(1, 7)
    assert w.conflicts(prog(), rule(), now, 1200) == []
    assert w.conflicts(prog(), None, now, 1200) == []
    assert "12:30 PM" in w.conflicts(prog(starts=["06:00", "12:30"]), rule(), now, 1200)[0]
    assert w.conflicts(prog(), rule(2, "even"), now, 1200)[0].startswith("Mon, Fri will be skipped")
    assert w.conflicts(prog(starts=["09:45"]), rule(), now, 1200) == ["The 9:45 AM run would be cut short at 10 AM."]
    assert w.conflicts(prog(starts=["09:40"]), rule(), now, 1200) == []
    assert "level 3" in w.conflicts(prog(), rule(3), now, 1200)[0]


def level(text):
    r = w.level_from_page(text)
    return r and r[0]


COUNTY = "On April 27, 2026, the Georgia Environmental Protection Division declared a Level 1 Drought Response for Example County."


def test_pages():
    state = """<p>EPD held virtual meetings on Friday, August 14, 2026 to inform systems about the Director's decision to maintain
      a statewide Level 1 Drought Response.</p><p>On April 27, 2026, the Director declared a state-wide Drought Response Level 1.</p>
      <p>EPD requires public water systems that are currently at a drought response level 2 or above to submit this form.</p>"""
    assert level(state) == 1
    assert level(f"<p>{COUNTY}</p>") == 1
    # the newest dated statement wins, wherever it is on the page
    assert level(f"<p>{COUNTY}</p><p>On September 3, 2026, EPD declared a Level&nbsp;2 Drought Response.</p>") == 2


def test_pages_maybe_and_missing():
    assert level("<p>If it stays dry, EPD could declare a Level 2 drought response.</p>") is None
    assert level("<p>During drought response level 2, odd addresses are allowed Thursday.</p>") is None
    assert level("<p>Water early in the morning.</p>") is None
    assert level("<script>drought declared level 3</script>") is None


def test_pages_ended():
    assert level("<p>On January 5, 2027, EPD lifted the Level 1 Drought Response.</p>") == 0
    assert level("<p>Example County is not currently under a drought response.</p>") == 0
    assert level(f"<p>{COUNTY}</p><p>On January 5, 2027, the Level 1 drought response was rescinded.</p>") == 0
    assert level("<p>EPD lifted Level 2 and returned the drought response to Level 1.</p>") == 1


def test_stale():
    now = at(20)
    assert w.stale({}, now)
    assert not w.stale({"checked": at(19).isoformat()}, now)
    assert w.stale({"checked": at(1).isoformat()}, now)
