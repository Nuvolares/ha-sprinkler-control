# Sprinkler Control

Schedules, rain rules and safe run times for sprinkler valves in Home Assistant, with a dashboard card for each zone.

## Using the card

- **Tap** waters the zone for its default minutes. Tap again to stop.
- **Long-press** (or right-click) opens the settings. They have four tabs:
  - **Zone:** name, default minutes, safety maximum, run now for 5 to 30 minutes.
  - **Schedules:** days or every N days, start times, which zones run and for how long, seasonal percentage.
  - **Rain & rules:** rain delay, weather forecast or rain sensor, freeze limit, which phones get notified.
  - **History:** the last runs, skips and safety closes.

Zones always water one at a time. A zone is never open longer than its maximum, even when it was opened from somewhere else.

## Install

1. Add this repository to the Marketplace (category: integration), install it, then restart Home Assistant.
2. Go to Settings → Devices & services → Add integration → **Sprinkler Control**.
3. Add a card for each zone:

```yaml
type: custom:sprinkler-control-card
entity: valve.sprinkler_zone_1
name: Front Lawn   # optional
```

The integration serves the card itself, so you don't need to add a dashboard resource.

## Entities and services

| Entity | What it is |
|---|---|
| `sensor.sprinkler_control_status` | `idle`, or the zone that is watering. Attributes: end time, queue, rain delay. |
| `switch.<schedule>` | Turns the schedule on or off. |
| `sensor.<schedule>_next_run` | The schedule's next start. |

| Service | What it does |
|---|---|
| `sprinkler_control.run_zone` | `zone` (valve entity), `minutes` |
| `sprinkler_control.run_program` | `program` (name), `apply_rules` |
| `sprinkler_control.stop` | `zone`. Leave it empty to stop everything. |
| `sprinkler_control.rain_delay` | `hours`. `0` clears the delay. |

Settings are stored in `.storage/sprinkler_control`.
