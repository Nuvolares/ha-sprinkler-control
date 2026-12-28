import { test } from "node:test";
import assert from "node:assert/strict";
import { fmtDuration, nextForZone, systemStatus, wateringStatus, zoneStatus } from "../custom_components/sprinkler_control/frontend/sprinkler-control-card.js";

test("fmtDuration", () => {
  assert.equal(fmtDuration(65), "1:05");
  assert.equal(fmtDuration(3725), "1:02:05");
  assert.equal(fmtDuration(-3), "0:00");
});

test("nextForZone picks the earliest enabled schedule with minutes for the zone", () => {
  const programs = [
    { id: "a", enabled: true, zones: [{ zone: "z1", minutes: 10 }] },
    { id: "b", enabled: true, zones: [{ zone: "z1", minutes: 5 }] },
    { id: "c", enabled: false, zones: [{ zone: "z1", minutes: 5 }] },
    { id: "d", enabled: true, zones: [{ zone: "z1", minutes: 0 }] },
  ];
  const next = { a: "2026-12-20T06:00:00", b: "2026-12-18T06:00:00", c: "2026-12-17T06:00:00", d: "2026-12-17T07:00:00" };
  assert.equal(nextForZone(programs, next, "z1").program.id, "b");
  assert.equal(nextForZone(programs, next, "z2"), null);
});

test("zoneStatus: running, queued, external, unavailable", () => {
  const data = { programs: [], settings: {}, state: { current: { zone: "z1", ends: 1000, seconds: 600 }, queue: [{ zone: "z2" }], external: { z3: 1300 } } };
  const r = zoneStatus(data, "z1", "open", 700);
  assert.equal(r.kind, "running");
  assert.equal(r.text, "Watering · 5:00 left");
  assert.equal(Math.round(r.progress * 100), 50);
  assert.equal(zoneStatus(data, "z2", "closed", 700).text, "Queued (1)");
  assert.equal(zoneStatus(data, "z3", "open", 700).kind, "external");
  assert.equal(zoneStatus(data, "z1", "unavailable", 700).kind, "unavailable");
  assert.equal(zoneStatus(data, "z4", "closed", 700).text, "Off");
});

test("systemStatus: watering, next schedule, nothing", () => {
  const zones = [{ id: "z1", name: "Front" }];
  assert.deepEqual(systemStatus({ zones, settings: {}, state: { current: { zone: "z1", ends: 760 } } }, 700), { on: true, text: "Front · 1:00" });
  assert.equal(systemStatus({ zones, settings: {}, state: { next: {} } }, 700).text, "No schedule");
  assert.match(systemStatus({ zones, settings: {}, state: { next: { a: "2030-01-01T06:00:00", b: null } } }, 700).text, /^Next /);
});

test("wateringStatus: off, allowed, not allowed, level 3, unknown level", () => {
  const now = new Date("2030-07-01T12:00:00");
  const st = (w) => wateringStatus({ state: { watering: { level: 1, auto: true, text: "Any day", warnings: [], ...w } } }, now);
  assert.equal(wateringStatus({ state: {} }), null);
  assert.match(st({ allowed: true, until: "2030-07-01T18:00:00" }).text, /^Watering allowed until \d/);
  assert.match(st({ allowed: false, next: "2030-07-01T16:00:00" }).text, /^No watering until \d/);
  assert.equal(st({ allowed: false, next: null, level: 3 }).text, "No lawn watering allowed");
  assert.match(st({ allowed: true, until: "2030-07-02T10:00:00", level: null }).rule, /^Drought level unknown/);
});

import { houseTime } from "../custom_components/sprinkler_control/frontend/sprinkler-control-card.js";
test("clock follows the house, not the browser", () => {
  const t = Date.UTC(2026, 11, 28, 4, 30); // Dec 27, 11:30 PM in New York
  const f = (z) => { const d = houseTime(t, z); return [d.getDate(), d.getHours(), d.getMinutes()]; };
  assert.deepEqual(f("America/New_York"), [27, 23, 30]);
  assert.deepEqual(f("Europe/Berlin"), [28, 5, 30]);
  assert.equal(+houseTime(t, "No/Zone"), t);
});
