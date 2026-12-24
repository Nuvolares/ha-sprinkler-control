"""Local watering rules (no Home Assistant imports, so it can be unit tested).

Georgia: the Water Stewardship Act and the Rules for Drought Management
(Ga. Comp. R. & Regs. 391-3-30-.07) for lawns and landscapes:
  Level 0/1  any day, between 4 PM and 10 AM
  Level 2    same hours; even addresses Wednesday + Saturday, odd addresses Thursday + Sunday
  Level 3    no lawn or landscape irrigation

The current drought level is read from an official web page. When that page
can't be read, the last known level stays and the problem is shown: a missing
level must never look like "no restrictions".
"""

from __future__ import annotations

from datetime import date, datetime, timedelta
import html as html_lib
import re
from typing import Any

from .schedule import DAY_NAMES, parse_hhmm, program_zones, runs_on

GEORGIA = "georgia"
DEFAULT_PAGE = "https://epd.georgia.gov/watershed-protection-branch/drought-management"
STALE_DAYS = 7
MORNING_END = 10     # no watering from 10 AM ...
EVENING_START = 16   # ... until 4 PM
LEVEL2_DAYS = {"even": (2, 5), "odd": (3, 6)}   # Monday = 0


# ---------------------------------------------------------------- the rule
def make_rule(settings: dict[str, Any], drought: dict[str, Any]) -> dict[str, Any] | None:
    """The rule in force, or None when watering rules are off. level None = not known yet."""
    if settings.get("watering_rules") != GEORGIA:
        return None
    choice = str(settings.get("drought_level", "auto"))
    level = int(choice) if choice.isdigit() else drought.get("level")
    return {"level": level, "address": settings.get("address") or ""}


def day_allowed(rule: dict[str, Any], day: date) -> bool:
    level = rule["level"] or 0
    if level >= 3:
        return False
    if level == 2 and rule["address"] in LEVEL2_DAYS:
        return day.weekday() in LEVEL2_DAYS[rule["address"]]
    return True


def allowed(rule: dict[str, Any], when: datetime) -> bool:
    return day_allowed(rule, when.date()) and not MORNING_END <= when.hour < EVENING_START


def _at(when: datetime, days: int, hour: int) -> datetime:
    day = when.date() + timedelta(days=days)
    return when.replace(year=day.year, month=day.month, day=day.day, hour=hour, minute=0, second=0, microsecond=0)


def allowed_until(rule: dict[str, Any], when: datetime) -> datetime | None:
    """When the allowed time that ``when`` falls in ends; None if watering isn't allowed then."""
    if not allowed(rule, when):
        return None
    if when.hour < MORNING_END:
        return _at(when, 0, MORNING_END)
    return _at(when, 1, MORNING_END if day_allowed(rule, when.date() + timedelta(days=1)) else 0)


def next_allowed(rule: dict[str, Any], when: datetime) -> datetime | None:
    """When watering is allowed again; None if it is allowed now or not at all."""
    if allowed(rule, when):
        return None
    for days in range(8):
        for hour in (0, EVENING_START):
            start = _at(when, days, hour)
            if start > when and allowed(rule, start):
                return start
    return None


def clock(when: datetime) -> str:
    """'6 AM', '6:30 PM'"""
    minutes = f":{when.minute:02d}" if when.minute else ""
    return f"{when.hour % 12 or 12}{minutes} {'AM' if when.hour < 12 else 'PM'}"


def describe_rule(rule: dict[str, Any]) -> str:
    level = rule["level"] or 0
    if level >= 3:
        return "No lawn watering at drought level 3"
    if level == 2:
        days = LEVEL2_DAYS.get(rule["address"])
        if days:
            return f"{DAY_NAMES[days[0]]} and {DAY_NAMES[days[1]]} only, before 10 AM or after 4 PM"
        return "Two days a week, before 10 AM or after 4 PM"
    return "Any day, before 10 AM or after 4 PM"


def blocked_reason(rule: dict[str, Any] | None, when: datetime) -> str | None:
    """Why a scheduled run may not start now."""
    if rule is None or allowed(rule, when):
        return None
    return f"Georgia watering rules: {describe_rule(rule)}"


def conflicts(program: dict[str, Any], rule: dict[str, Any] | None, now: datetime, seconds: float) -> list[str]:
    """What the rules change about a schedule that needs ``seconds`` per run (shown while planning)."""
    if rule is None or not program_zones(program):
        return []
    if (rule["level"] or 0) >= 3:
        return ["Won't run: no lawn watering at drought level 3."]
    out = []
    times = [t for t in (parse_hhmm(s) for s in program.get("starts") or []) if t]
    bad = [t for t in times if MORNING_END <= t[0] < EVENING_START]
    if bad:
        names = ", ".join(clock(now.replace(hour=h, minute=m)) for h, m in bad)
        out.append(f"{names} will be skipped: watering is only allowed before 10 AM or after 4 PM.")
    days = [now.date() + timedelta(days=i) for i in range(60)]
    days = [d for d in days if runs_on(program, d)]
    lost = sorted({d.weekday() for d in days if not day_allowed(rule, d)})
    if lost:
        out.append(f"{', '.join(DAY_NAMES[d] for d in lost)} will be skipped: {describe_rule(rule)}.")
    short = {}
    for d in days:
        for h, m in times:
            start = now.replace(year=d.year, month=d.month, day=d.day, hour=h, minute=m, second=0, microsecond=0)
            end = allowed_until(rule, start)
            if end and start + timedelta(seconds=seconds) > end:
                short[(h, m)] = f"The {clock(start)} run would be cut short at {'midnight' if end.hour == 0 else clock(end)}."
    return out + [short[k] for k in sorted(short)]


# ---------------------------------------------------------------- reading the official page
_WORDS = {"one": 1, "two": 2, "three": 3}
_LEVEL = re.compile(r"\blevel[\s-]+(\d|one|two|three)\b", re.I)
_STATES_IT = re.compile(r"\b(declared|declares|maintain|maintains|maintained|remains?|entered|enters|moved|moves|"
                        r"returned|returns|(?:is|are) (?:currently |now )?(?:in|at|under))\b", re.I)
_ENDS_IT = re.compile(r"\b(lifted|lifts|rescinded|rescinds|ended|removed|no longer)\b", re.I)
_NONE = re.compile(r"\b(?:not (?:currently )?(?:in|under) (?:a |any )?drought response|"
                   r"no (?:current |active )?drought response|no drought response level)\b", re.I)
# case-sensitive: "May" is a month, "may" is not a statement of fact
_MAYBE = re.compile(r"\b(if|If|could|would|should|might|may|during|During|or above|or higher)\b")
_DATE = re.compile(r"\b(January|February|March|April|May|June|July|August|September|October|November|December)"
                   r"\s+(\d{1,2}),\s+(20\d\d)\b")
_MONTHS = ("January February March April May June July August September October November December").split()


def _number(text: str) -> int:
    return _WORDS.get(text.lower()) or int(text)


def page_text(page: str) -> str:
    page = re.sub(r"(?is)<(script|style|noscript)\b.*?</\1>|<!--.*?-->", " ", page)
    page = re.sub(r"(?i)</?(p|div|li|ul|ol|h[1-6]|br|tr|td|th|table|section|article|header|footer)\b[^>]*>", "\n", page)
    page = html_lib.unescape(re.sub(r"<[^>]+>", "", page)).replace("\xa0", " ")
    return "\n".join(line for line in (re.sub(r"\s+", " ", raw).strip() for raw in page.split("\n")) if line)


def level_from_page(page: str) -> tuple[int, str] | None:
    """(drought level, the sentence that says so), or None when the page doesn't clearly state it."""
    found: list[tuple[date, int, int, str]] = []
    for order, sentence in enumerate(re.split(r"\n|(?<=[a-z0-9)][.!?])\s+(?=[A-Z])", page_text(page))):
        if "drought" not in sentence.lower() or _MAYBE.search(sentence):
            continue
        levels = {_number(x) for x in _LEVEL.findall(sentence)}
        if _NONE.search(sentence):
            level = 0
        elif _ENDS_IT.search(sentence):
            to = re.search(r"\bto (?:a |statewide |drought response )*level[\s-]+(\d|one|two|three)\b", sentence, re.I)
            if to:
                level = _number(to[1])
            elif len(levels) == 1:
                level = 0
            else:
                continue
        elif len(levels) == 1 and _STATES_IT.search(sentence):
            level = levels.pop()
        else:
            continue
        if not 0 <= level <= 3:
            continue
        when = date.min
        if m := _DATE.search(sentence):
            try:
                when = date(int(m[3]), _MONTHS.index(m[1]) + 1, int(m[2]))
            except ValueError:
                pass
        found.append((when, -order, level, sentence[:300]))
    if not found:
        return None
    best = max(found)   # the newest dated statement, else the first one on the page
    return best[2], best[3]


def stale(drought: dict[str, Any], now: datetime) -> bool:
    try:
        return now - datetime.fromisoformat(drought["checked"]) > timedelta(days=STALE_DAYS)
    except (KeyError, TypeError, ValueError):
        return True
