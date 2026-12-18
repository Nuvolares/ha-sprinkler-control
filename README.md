# Sprinkler Control

Schedules, rain rules and safe run times for sprinkler valves in Home Assistant, with a dashboard card for each zone.

## Settings

Go to **Settings → Devices & services → Sprinkler Control → Configure**:

- **Water now:** water one zone, run a schedule now, or stop everything.
- **Zones:** add or remove a zone; for each one, its valve, name, icon, how long a tap waters (Tap run) and a safety maximum (Max run).
- **Schedules:** days or every N days, start times, which sprinklers it waters, and minutes for each. They water one after another, in order.
- **Rain & rules:** rain forecast, rain sensor, freeze limit, seasonal %, which phones are notified, and the pause between zones.
- **Rain delay:** pause all scheduled watering for some days, or clear the pause.
- **History:** the last runs and skips.

The settings card shows and edits the same settings. Everything the card can do, you can also do here or on the device page, so the card is optional.

## Zone buttons

Use a regular tile card, styled however you like, with the toggle action:

```yaml
type: tile
entity: valve.sprinkler_zone_1
tap_action:
  action: perform-action
  perform_action: sprinkler_control.toggle_zone
  data:
    zone: valve.sprinkler_zone_1
```

You can also use the built-in button `custom:sprinkler-control-card` (`entity: valve.…`). Tap to water, tap again to stop. It shows a countdown ring.

## Settings card

```yaml
type: custom:sprinkler-control-settings-card
display: tile      # button + popup; or "full" to show everything in the card
title: Sprinklers
```

It has four tabs:
- **Zones:** tap and maximum minutes, and water or stop each zone.
- **Schedules:** the schedule editor, the seasonal %, and run now.
- **Rain & rules:** rain delay and skip rules.
- **History:** the latest runs and skips.

## Install

1. Add this repository to the Marketplace (category: integration), install it, then restart Home Assistant.
2. Go to Settings → Devices & services → Add integration → **Sprinkler Control**.
3. Pick your valves, then add zone buttons and the settings card (see above). The integration serves the cards itself, so you don't need to add a dashboard resource.

## Entities and services

| Entity | What it is |
|---|---|
| `sensor.sprinkler_control_status` | `idle`, or the zone that is watering. Attributes: end time, queue, rain delay. |
| `switch.<schedule>` | Turns the schedule on or off. |
| `sensor.<schedule>_next_run` | The schedule's next start. |
| `button.water_<zone>` | Waters the zone for its Tap run minutes. |
| `button.run_<schedule>_now` | Runs the schedule now. |
| `button.sprinkler_control_stop_all` | Stops everything. |
| `number.sprinkler_control_seasonal_adjustment` | The seasonal % applied to scheduled minutes. |
| `number.sprinkler_control_rain_delay` | Days left without watering. Set it to pause, `0` to clear. |

New zones and schedules get their entities automatically; removed ones go away.

| Service | What it does |
|---|---|
| `sprinkler_control.run_zone` | `zone` (valve entity), `minutes` |
| `sprinkler_control.toggle_zone` | `zone`, `minutes`. Starts the zone, or stops it if it's running. |
| `sprinkler_control.run_program` | `program` (name), `apply_rules` |
| `sprinkler_control.stop` | `zone`. Leave it empty to stop everything. |
| `sprinkler_control.rain_delay` | `hours`. `0` clears the delay. |

Settings are stored in `.storage/sprinkler_control`.
