# Changelog

## 0.5.1 — 2026-12-28

- Clock, dates and times always follow Home Assistant's time zone, not the one of the browser you are looking from.

## 0.5.0

- Settings card: new **Look** setting. *Dusk* gives the card and its popup the charcoal panels, gold highlights and raised buttons of the Dusk Dashboard card. The default still follows your Home Assistant theme.

## 0.4.0

- New: watering rules for Georgia (off by default). Schedules only water when it is allowed: before 10 AM or after 4 PM, on two days a week at drought level 2, and not at all at level 3.
- The drought level is read twice a day from an official page (Georgia EPD, or your county's page), and your phones are told when it changes. It can also be set by hand.
- The settings card shows whether watering is allowed now, and marks what the rules would skip or cut short in a schedule.
- Configure has the same settings under Watering rules. The status sensor has new attributes: drought_level, watering_allowed, watering_rule.

## 0.3.3

- Settings card: back to the big centred button (as in 0.2.2–0.3.1). The 0.3.2 one-row tile is undone.
- Zone card: now looks and sizes exactly like a Home Assistant tile, vertical by default (icon above the name). Its status line ("Watering · 7 min left", "Tomorrow 6:00 AM") can wrap onto 2 lines and can be hidden with hide_state. Tap waters or stops; hold opens more info. New options: vertical, hide_state.

## 0.3.2

- The settings card tile now looks and sizes exactly like a Home Assistant tile card (one row, round icon, name and status), the same as the Climate Settings card's tile.

## 0.3.1

- Entities of deleted zones and schedules are removed, so no unavailable leftovers stay behind.
- Fix: after a reload, the old copy no longer writes its data 1 s later. That late write could overwrite a schedule created or changed right after the reload.
- Add zone only offers valves that aren't zones yet; the card explains when every valve is already a zone.
- No extra reload right after the integration is first added.

## 0.3.0

- Everything the card can do is now in the integration too. Configure has new steps: Water now, Rain delay, History.
- New device entities: a Water <zone> button per zone, a Run <schedule> now button per schedule, Stop all, a Seasonal adjustment number and a Rain delay (days) number.
- Adding or removing a zone reloads the integration, as schedules already did, so its entities appear or go. The reload waits 2 s, and several changes are combined into one.

## 0.2.3

- Schedules: tick which sprinklers a schedule waters (card and Configure). Ticked ones show their minutes; the collapsed schedule lists its sprinklers.
- Zones tab: the column titles (Tap run, Max run) now line up with their controls, with a short explanation of each.

## 0.2.2

- Settings card: the tile is now a centred button (big icon, name below), the same as the Climate Settings card's tile. The status shows when you hover over it.
- Removed the version label from the cards.
- Configure → Schedules: each zone's minutes field is now labelled with the zone's name.

## 0.2.1

- Settings card, Zones tab: **Add zone** picks any valve that isn't a zone yet, and each zone has a **Remove** button. Removing a zone takes it out of every schedule. Zones were never fixed: you can also add and remove them under Configure → Zones.

## 0.2.0

- All settings are now in the integration: Settings → Devices & services → Sprinkler Control → Configure, with Zones, Schedules and Rain & rules. When you add the integration, it asks for your valves.
- New `custom:sprinkler-control-settings-card` shows every zone, schedule, rain rule and the history. It is a button with a popup (`display: tile`) or shows everything inline (`display: full`), styled like the climate settings card.
- The zone card has no long-press dialog any more: a tap starts the zone, another tap stops it.
- New action `sprinkler_control.toggle_zone` starts a zone or stops it if it's running. Use it as a regular tile card's tap action to keep your own tile style.

## 0.1.1

- Brand icon: a sprinkler head with spray arcs on a lawn.
- Fix: deleting a schedule from the card failed. The delete command's `id` collided with the websocket message id; it is now `item`.
- The outdoor temperature picker no longer offers CPU, battery and 3D printer temperatures.

## 0.1.0

First release.

- Zones are any `valve.*` or `switch.*` entities. A zone is created the first time its card is used.
- Schedules: chosen weekdays or every N days, up to 6 start times, minutes per zone. Zones water one after another.
- Rules: rain delay, rain sensor, rain forecast (chance of rain), freeze temperature, seasonal percentage.
- Safety: every run is capped at the zone's maximum minutes. A valve opened anywhere else is closed after that time too. A run that ended during a restart is closed on start.
- Card `custom:sprinkler-control-card`: tap to water or stop, long-press for zone settings, schedules, rules and history.
- Entities: `sensor.sprinkler_control_status`, plus one switch and one "next run" sensor per schedule.
- Services: `run_zone`, `run_program`, `stop`, `rain_delay`.
