"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const Settings = require("../src/settings.js");

test("settings default to the v0.1 product decisions", () => {
  assert.deepEqual(Settings.normalizeSettings(), Settings.DEFAULT_SETTINGS);
  assert.equal(Settings.DEFAULT_SETTINGS.leadTimeMinutes, 3);
  assert.equal(Settings.DEFAULT_SETTINGS.meetingLaunchEnabled, true);
  assert.equal(Settings.DEFAULT_SETTINGS.includeTentative, false);
});

test("malformed stored launch controls cannot turn on automatic opening by default", () => {
  for (const value of [
    null, false, [], "unexpected",
    { meetingLaunchEnabled: "false" }, { meetingLaunchEnabled: 0 }, { meetingLaunchEnabled: null },
    { pausedUntil: "not a date" }, { pausedUntil: 1 }, { pausedUntil: "0" },
    { pausedUntil: "2026-02-29T00:00:00Z" }, { pausedUntil: "2026-12-27T00:00:00" },
    { pausedUntil: "2026-12-27T24:00:00Z" },
    { leadTimeMinutes: [3] }, { maximumLateMinutes: { toString: false } }, { maximumLateMinutes: true }
  ]) {
    const settings = Settings.normalizeSettings(value);
    assert.equal(settings.meetingLaunchEnabled, false, JSON.stringify(value));
    assert.deepEqual(Settings.normalizeSettings(settings), settings);
  }
  for (const value of [undefined, {}, { meetingGuardEnabled: false }, { leadTimeMinutes: "5", maximumLateMinutes: "0" }]) {
    assert.equal(Settings.normalizeSettings(value).meetingLaunchEnabled, true);
  }
});

test("launch timing permits either zero value but not both while enabled", () => {
  for (const [leadTimeMinutes, maximumLateMinutes, meetingLaunchEnabled, valid] of [
    [0, 0, true, false], [0, 1, true, true], [1, 0, true, true], [0, 0, false, true]
  ]) {
    const settings = Settings.normalizeSettings({ leadTimeMinutes, maximumLateMinutes, meetingLaunchEnabled });
    assert.equal(settings.leadTimeMinutes, leadTimeMinutes);
    assert.equal(settings.maximumLateMinutes, maximumLateMinutes);
    assert.equal(Settings.isLaunchTimingValid(settings), valid);
  }
});

test("settings clamp launch values and repair invalid working hours", () => {
  const value = Settings.normalizeSettings({
    leadTimeMinutes: 99,
    maximumLateMinutes: -4,
    minimumFreeBlockMinutes: 5,
    workingDayStart: "19:00",
    workingDayEnd: "08:00"
  });

  assert.equal(value.leadTimeMinutes, 10);
  assert.equal(value.maximumLateMinutes, 0);
  assert.equal(value.minimumFreeBlockMinutes, 15);
  assert.equal(value.workingDayStart, "09:00");
  assert.equal(value.workingDayEnd, "18:00");
});

test("pauseUntilTomorrow pauses only until the next local day", () => {
  const now = new Date(2026, 6, 30, 14, 30, 0);
  const pausedUntil = Settings.pauseUntilTomorrow(now);

  assert.equal(Settings.isPaused({ pausedUntil }, now), true);
  assert.equal(
    Settings.isPaused({ pausedUntil }, new Date(2026, 6, 31, 0, 0, 1)),
    false
  );
});

test("pause dates normalize independently of whether the pause has expired", () => {
  const now = new Date("2026-09-22T03:00:00.000Z");
  for (const [value, expected, paused] of [
    ["2028-02-29T00:00:00+09:00", "2028-02-28T15:00:00.000Z", true],
    ["2026-09-21T12:00:00+09:00", "2026-09-21T03:00:00.000Z", false],
    ["2026-09-22T12:00:00+09:00", "2026-09-22T03:00:00.000Z", false],
    ["2026-09-23T12:00:00+09:00", "2026-09-23T03:00:00.000Z", true],
    ["invalid", null, false],
    [null, null, false],
    [0, null, false]
  ]) {
    const settings = Settings.normalizeSettings({ pausedUntil: value });
    assert.equal(settings.pausedUntil, expected);
    assert.equal(Settings.isPaused(settings, now), paused);
  }
});
