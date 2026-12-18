# Changelog

## 0.1.0

First release.

- Zones are any `valve.*` or `switch.*` entities. A zone is created the first time its card is used.
- Schedules: chosen weekdays or every N days, up to 6 start times, minutes per zone. Zones water one after another.
- Rules: rain delay, rain sensor, rain forecast (chance of rain), freeze temperature, seasonal percentage.
- Safety: every run is capped at the zone's maximum minutes. A valve opened anywhere else is closed after that time too. A run that ended during a restart is closed on start.
- Card `custom:sprinkler-control-card`: tap to water or stop, long-press for zone settings, schedules, rules and history.
- Entities: `sensor.sprinkler_control_status`, plus one switch and one "next run" sensor per schedule.
- Services: `run_zone`, `run_program`, `stop`, `rain_delay`.
