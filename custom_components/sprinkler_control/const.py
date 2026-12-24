"""Constants for Sprinkler Control."""

from __future__ import annotations

DOMAIN = "sprinkler_control"
NAME = "Sprinkler Control"
VERSION = "0.4.0"

STORAGE_KEY = DOMAIN
STORAGE_VERSION = 1

# Dispatcher signals
SIGNAL_UPDATED = f"{DOMAIN}_updated"        # settings, zones or programs changed
SIGNAL_STATE = f"{DOMAIN}_state"            # what is running changed

# The card is served by the integration itself, so no dashboard resource is needed.
FRONTEND_FILE = "sprinkler-control-card.js"
FRONTEND_URL = f"/{DOMAIN}/{FRONTEND_FILE}"

PLATFORMS = ["button", "number", "sensor", "switch"]

# Entity domains a zone can control.
VALVE_DOMAINS = ("valve", "switch")

DEFAULT_SETTINGS = {
    "seasonal": 100,              # % applied to every scheduled duration
    "weather": "",                # weather.* entity for the rain forecast
    "rain_probability": 60,       # skip when today's chance of rain is at least this (%)
    "rain_sensor": "",            # binary_sensor.* that is on while it rains
    "temp_sensor": "",            # outdoor temperature sensor (else the weather entity)
    "freeze_temp": 40,            # skip at or below this temperature ("" = off)
    "rain_delay_until": None,     # ISO datetime: no scheduled watering before this
    "notify": [],                 # notify services (e.g. mobile_app_daniels_iphone)
    "gap_seconds": 5,             # pause between zones (valves and pressure settle)
    "watering_rules": "",         # "" = off, "georgia" = Georgia's outdoor watering rules
    "address": "",                # house number "even" or "odd" (decides the days at drought level 2)
    "drought_level": "auto",      # "auto" = read from the official page, else "0".."3"
    "drought_page": "",           # official page that states the level ("" = Georgia EPD)
}

DEFAULT_ZONE = {"minutes": 10, "max_minutes": 30, "icon": "mdi:sprinkler-variant"}
