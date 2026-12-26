"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const Core = require("../src/core.js");
const Settings = require("../src/settings.js");

test("overlap sweep preserves nested, touching, transparent and declined intervals without mutation", () => {
  let seed = 42;
  const random = max => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % max; };
  for (let trial = 0; trial < 200; trial++) {
    const events = Array.from({ length: random(80) }, (_, index) => {
      const startMs = random(100);
      return { startMs, endMs: startMs + 1 + random(80), flags: index % 7 ? [] : ["tentative"],
        responseStatus: index % 13 ? "accepted" : "declined",
        transparency: index % 11 ? "opaque" : "transparent" };
    });
    if (trial % 2) events.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
    const original = structuredClone(events);
    const busy = event => event.responseStatus !== "declined" && event.transparency !== "transparent";
    const expected = events.map((event, index) => ({ ...event, flags: [...event.flags,
      ...(busy(event) && events.some((other, otherIndex) => index !== otherIndex && busy(other)
        && event.startMs < other.endMs && other.startMs < event.endMs) ? ["overlap"] : [])] }));
    assert.deepEqual(Core.addScheduleFlags(events), expected);
    assert.deepEqual(events, original);
  }
});

test("HTML descriptions preserve Zoom password parameters", () => {
  for (const separator of ["&amp;", "&#38;", "&#x26;"]) {
    const link = Core.extractZoomLink({ description: `<a href="https://zoom.us/j/123456789?omn=1${separator}pwd=secret">Join</a>` });
    assert.equal(new URL(link.url).searchParams.get("pwd"), "secret");
  }
});

test("HTML word separators end meeting links without becoming part of the password", () => {
  for (const separator of ["&nbsp;", "&ensp;", "&emsp;", "&thinsp;", "&#160;", "\u00a0",
    "&NonBreakingSpace;", "&Tab;", "&NewLine;", "&#x9;", "&#10;"]) {
    for (const suffix of ["", "?pwd=keep"]) {
      const url = `https://zoom.us/j/123456789${suffix}`;
      const link = Core.extractZoomLink({ description: `Join: ${url}${separator}Meeting ID: 123` });
      assert.equal(link?.url, url, separator);
    }
    const description = `https://meet.google.com/abc-defg-hij${separator}Join`;
    assert.deepEqual(Core.normalizeEvent(timedEvent({ description })).flags, []);
  }
});

test("Zoom web-client meeting links preserve passwords without widening the allowlist", () => {
  for (const host of ["zoom.us", "us02web.zoom.us", "zoomgov.com"]) {
    const url = `https://${host}/wc/123456789/join?pwd=secret`;
    assert.equal(Core.normalizeZoomUrl(url), url);
  }
  for (const url of [
    "https://zoom.us.evil.example/wc/123456789/join",
    "https://zoom.us/wc/not-a-meeting/join",
    "https://zoom.us/wc/123456789/start",
    "https://zoom.us/wc/123456789/join/../account",
    "https://zoom.us/wc/123456789/join/unrelated"
  ]) assert.equal(Core.normalizeZoomUrl(url), null, url);
});

test("only exact Zoom meeting routes over standard HTTPS can win the launch selection", () => {
  const fallback = "https://zoom.us/j/123456789?pwd=keep";
  for (const path of ["j/234567890", "s/234567890", "wc/join/234567890", "wc/234567890/join", "my/room.2"]) {
    const url = `https://zoom.us/${path}`;
    assert.equal(Core.normalizeZoomUrl(`${url}/?pwd=secret`), `${url}/?pwd=secret`);
    for (const invalid of [
      `${url}/other`, `${url}//`, `https://zoom.us:9000/${path}`,
      `https:zoom.us/${path}`, `https://zoom.us\\${path}`, `https://zo\nom.us/${path}`
    ]) {
      assert.equal(Core.normalizeZoomUrl(invalid), null, invalid);
      assert.equal(Core.extractZoomLink({
        conferenceData: { entryPoints: [{ entryPointType: "video", uri: invalid }] },
        description: fallback
      }).url, fallback);
    }
  }
  assert.equal(Core.normalizeZoomUrl("https://zoom.us:443/j/123456789?pwd=keep"), fallback);
});

test("Zoom selection never treats repaired paths or empty credentials as direct meeting links", () => {
  const direct = "https://zoom.us/j/123456789";
  for (const invalid of [
    "https://zoom.us/profile/../j/123456789",
    "https://zoom.us/a/%2E./j/123456789",
    "https://zoom.us/./j/123456789",
    "https://zoom.us/j/123456789/.",
    "https://zoom.us/j/123456789/..",
    "https://zoom.us/j/123456789/%2e",
    "https://@zoom.us/j/123456789",
    "https://:@zoom.us/j/123456789",
    "https://zoom.us:/j/123456789",
    "https://zoom.us/j/123456789?pwd=broken token",
    "https://zoom.us/j/123456789\u0000"
  ]) {
    assert.equal(Core.normalizeZoomUrl(invalid), null, invalid);
    const event = { conferenceData: { entryPoints: [{ entryPointType: "video", uri: invalid }] } };
    assert.equal(Core.extractZoomLink(event), null);
    assert.equal(Core.extractZoomLink({ ...event, location: direct }).url, direct);
  }
  for (const suffix of ["?next=/../j/000000", "?pwd=keep%20space", "?pwd=user@example.org"]) {
    assert.equal(Core.normalizeZoomUrl(direct + suffix), direct + suffix);
  }
});

test("an HTTP redirect cannot supply a nested Zoom or Meet link", () => {
  const zoom = "https://zoom.us/j/123456789";
  const direct = "https://zoom.us/j/987654321";
  for (const source of ["description", "location"]) {
    for (const url of [zoom, "https://meet.google.com/abc-defg-hij"]) {
      const redirect = "HTTP://example.invalid/redirect?target=" + url;
      const wrapped = Core.normalizeEvent(timedEvent({ [source]: redirect }));
      assert.equal(wrapped.autoOpenEligible, false);
      assert.deepEqual(wrapped.flags, ["missing_link"]);
      assert.equal(Core.extractZoomLink({ [source]: redirect + " " + direct }).url, direct);
    }
  }
});

test("zero lead and zero late allowance cannot produce an automatic alarm", () => {
  const event = Core.normalizeEvent(timedEvent({ description: "https://zoom.us/j/123456789" }), Settings.DEFAULT_SETTINGS);
  const settings = { ...Settings.DEFAULT_SETTINGS, leadTimeMinutes: 0, maximumLateMinutes: 0 };
  assert.equal(Core.buildAlarmRecord(event, settings, new Date(event.startMs - 60_000)), null);
});

function timedEvent(overrides = {}) {
  return {
    id: "event-1",
    status: "confirmed",
    summary: "Design review",
    start: { dateTime: "2026-07-30T10:00:00+09:00" },
    end: { dateTime: "2026-07-30T11:00:00+09:00" },
    organizer: { self: true },
    attendees: [
      { self: true, responseStatus: "accepted" },
      { email: "colleague@example.invalid", responseStatus: "accepted" }
    ],
    ...overrides
  };
}

function localDateTime(hours, minutes) {
  return new Date(2026, 6, 30, hours, minutes, 0, 0);
}

test("Calendar dates cannot roll an invalid meeting into another day", () => {
  for (const dateTime of [
    "2026-02-29T01:00:00Z", "2026-04-31T04:12:00+09:00", "2026-03-01T24:00:00Z",
    "2026-03-01", "03/01/2026", "2026-01-01T06:70:00Z", "not a date"
  ]) {
    const boundary = { dateTime };
    const source = timedEvent({
      location: "https://zoom.us/j/123456789",
      start: { dateTime: "2025-01-01T00:00:00Z" }, end: { dateTime: "2027-01-01T00:00:00Z" }
    });
    assert.equal(Core.normalizeEvent({ ...source, start: boundary }), null, dateTime);
    assert.equal(Core.normalizeEvent({ ...source, end: boundary }), null, dateTime);
  }
  const leap = Core.normalizeEvent(timedEvent({
    start: { dateTime: "2024-02-29T00:30:00.123+09:00" },
    end: { dateTime: "2024-02-29T23:00:00-05:00" }
  }));
  assert.equal(leap.start, "2024-02-28T15:30:00.123Z");
  assert.equal(leap.end, "2024-03-01T04:00:00.000Z");
});

test("an ambiguous time cannot use the computer's timezone or shift through a missing hour", () => {
  for (const dateTime of ["2026-03-08T02:30:00", "2026-03-08T02:30", "2026-03-08T02:30:00.123"]) {
    const event = timedEvent({
      start: { dateTime, timeZone: "America/New_York" },
      end: { dateTime: "2026-03-10T05:00:00Z" },
      location: "https://zoom.us/j/123456789"
    });
    assert.equal(Core.normalizeEvent(event), null);
    assert.equal(Core.normalizeEvent({ ...event, start: { dateTime: dateTime + "-05:00" } }).startMs,
      Date.parse(dateTime + "-05:00"));
  }
});

test("unknown or malformed event status never defaults to a confirmed invitation", () => {
  for (const status of [null, "unknown", "CANCELLED", ["confirmed"], false]) {
    assert.equal(Core.normalizeEvent(timedEvent({
      status, location: "https://zoom.us/j/123456789"
    }), { includeTentative: true }), null);
  }
});

test("Zoom extraction prefers structured conference data and keeps meeting passwords", () => {
  const meeting = Core.extractZoomLink(timedEvent({
    conferenceData: {
      entryPoints: [
        {
          entryPointType: "video",
          uri: "https://us02web.zoom.us/j/12345678901?pwd=abc123"
        }
      ]
    },
    description: "Fallback https://zoom.us/j/999999999"
  }));

  assert.deepEqual(meeting, {
    provider: "zoom",
    url: "https://us02web.zoom.us/j/12345678901?pwd=abc123"
  });
});

test("Zoom URL allowlist rejects lookalike hosts and unrelated paths", () => {
  assert.equal(
    Core.normalizeZoomUrl("https://zoom.us.evil.example/j/123456789"),
    null
  );
  assert.equal(
    Core.normalizeZoomUrl("https://zoom.us/account/profile"),
    null
  );
  assert.equal(
    Core.normalizeZoomUrl("http://zoom.us/j/123456789"),
    null
  );
  assert.equal(
    Core.normalizeZoomUrl("https://example.zoom.us/j/123456789#fragment"),
    "https://example.zoom.us/j/123456789"
  );
  for (const suffix of ["。", "）", "，", "،", "؟", "۔", "।", "；", "」"]) {
    assert.equal(
      Core.normalizeZoomUrl(`https://zoom.us/j/123456789${suffix}`),
      "https://zoom.us/j/123456789",
      suffix
    );
  }
});

test("Meeting Guard flags a remote-looking multi-person event with no link", () => {
  const event = Core.normalizeEvent(timedEvent({
    conferenceData: undefined,
    description: "Weekly discussion",
    location: ""
  }), Settings.DEFAULT_SETTINGS);

  assert.equal(event.flags.includes("missing_link"), true);
  assert.equal(event.autoOpenEligible, false);
});

test("Meeting Guard recognizes video links without storing or launching non-Zoom URLs", () => {
  const meet = "https://meet.google.com/abc-defg-hij";
  const video = { entryPointType: "video", uri: "https://video.example.invalid/join/session" };
  for (const fields of [
    { hangoutLink: meet },
    { hangoutLink: "https://meet.google.com:443/abc-defg-hij/?authuser=1" },
    { conferenceData: { entryPoints: [{ entryPointType: "video", uri: meet }] } },
    { conferenceData: { entryPoints: [null, { entryPointType: "video", uri: "https://" }, video] } },
    { location: `${meet}?authuser=1` },
    { description: `<a href="${meet}">Join</a>` }
  ]) {
    const event = Core.normalizeEvent(timedEvent(fields));
    assert.deepEqual(event.flags, []);
    assert.equal(event.meetingUrl, null);
    assert.equal(event.provider, null);
    assert.equal(event.autoOpenEligible, false);
    assert.equal(Core.buildManualRecord(event, new Date(event.startMs)), null);
    assert.doesNotMatch(JSON.stringify(event), /https:/u);
  }
  const mixed = Core.normalizeEvent(timedEvent({ hangoutLink: meet, description: "https://zoom.us/j/123456789" }));
  assert.equal(mixed.provider, "zoom");
  assert.equal(mixed.autoOpenEligible, true);
});

test("Meeting Guard still flags unrelated, malformed or non-video links", () => {
  for (const fields of [
    { hangoutLink: "not a URL" },
    { location: "http://video.example.invalid/join" },
    { hangoutLink: "https://meet.google.com/abc-defg-hij?authuser=1 bad" },
    { description: "https://meet.google.com/landing" },
    { description: "https://meet.google.com.invalid/abc-defg-hij" },
    { conferenceData: { entryPoints: [
      { entryPointType: "phone", uri: "https://video.example.invalid/call" },
      { entryPointType: "video", uri: "http://video.example.invalid/join" },
      { entryPointType: "video", uri: "https:video.example.invalid/join" },
      { entryPointType: "video", uri: "https://video.example.invalid\\join" },
      { entryPointType: "video", uri: "https://@video.example.invalid/join" },
      { entryPointType: "video", uri: "https://video.example.invalid/a/../join" },
      { entryPointType: "video", uri: "https://meet.google.com./landing" },
      { entryPointType: "video", uri: "https://zoom.us/support" },
      { entryPointType: "video", uri: "https://meet.google.com/landing" },
      { entryPointType: "video", uri: "https://meet.google.com/abc-defg-hij/other" },
      { entryPointType: "video", uri: "https://user@video.example.invalid/join" }
    ] } }
  ]) {
    assert.deepEqual(Core.normalizeEvent(timedEvent(fields)).flags, ["missing_link"]);
  }
});

test("Meeting Guard does not flag an in-person location or a solo time block", () => {
  const inPerson = Core.normalizeEvent(timedEvent({ location: "Conference Room A" }));
  const solo = Core.normalizeEvent(timedEvent({
    attendees: [{ self: true, responseStatus: "accepted" }],
    organizer: { self: true }
  }));

  assert.equal(inPerson.flags.includes("missing_link"), false);
  assert.equal(solo.flags.includes("missing_link"), false);
});

test("Meeting Guard recognizes remote words and physical map links", () => {
  const plainZoom = Core.normalizeEvent(timedEvent({ location: "Zoom" }));
  const onlineJapanese = Core.normalizeEvent(timedEvent({ location: "オンライン会議" }));
  const mappedRoom = Core.normalizeEvent(timedEvent({
    location: "https://maps.google.com/?q=Conference+Room+A"
  }));

  assert.equal(plainZoom.flags.includes("missing_link"), true);
  assert.equal(onlineJapanese.flags.includes("missing_link"), true);
  assert.equal(mappedRoom.flags.includes("missing_link"), false);
});

test("Meeting Guard separates physical locations from remote labels and unrelated URLs", () => {
  for (const location of [
    "Team Room A", "Team Room A https://example.invalid/floor",
    "https://maps.google.com/?q=Team+Room+A", "https://www.google.com/maps/place/Webinar+Hall",
    "https://maps.apple.com/?q=Online+Plaza", "https://maps.app.goo.gl/example", "https://goo.gl/maps/example"
  ]) {
    assert.deepEqual(Core.normalizeEvent(timedEvent({ location })).flags, [], location);
  }
  for (const location of [
    "Microsoft Teams", "オンライン https://maps.google.com/?q=Room", "Zoom https://example.invalid/",
    "Join: https://zoom.us/support", "Join https://teams.example.invalid/join",
    "https://www.google.com/mapshelp", "https://goo.gl/mapsfoo", "https://docs.google.com/maps",
    "https://user@maps.google.com/", "https://maps.apple.com:8443/location"
  ]) {
    assert.deepEqual(Core.normalizeEvent(timedEvent({ location })).flags, ["missing_link"], location);
  }
});

test("Meeting Guard recognizes remote locations across supported languages", () => {
  for (const location of [
    "En línea", "À distance", "Videoconferenza", "Op afstand", "Videoconferência",
    "Видеоконференция", "Zdalnie", "Çevrimiçi", "Digitalt", "Jarak jauh",
    "عن بعد", "ऑनलाइन", "การประชุมทางวิดีโอ", "화상 회의", "在线会议", "視訊會議"
  ]) {
    const event = Core.normalizeEvent(timedEvent({ location }));
    assert.equal(event.flags.includes("missing_link"), true, location);
  }
});

test("normalized cache omits unused Calendar and attachment links", () => {
  const event = Core.normalizeEvent(timedEvent({
    htmlLink: "https://calendar.google.com/calendar/event?eid=private",
    attachments: [{ title: "Private", fileUrl: "https://drive.google.com/private" }]
  }));

  assert.equal(Object.hasOwn(event, "htmlLink"), false);
  assert.equal(Object.hasOwn(event, "attachmentLinks"), false);
});

test("tentative meetings are visible but do not open unless opted in", () => {
  const source = timedEvent({
    conferenceData: {
      entryPoints: [{ entryPointType: "video", uri: "https://zoom.us/j/123456789" }]
    },
    attendees: [
      { self: true, responseStatus: "tentative" },
      { email: "colleague@example.invalid", responseStatus: "accepted" }
    ]
  });

  const defaultEvent = Core.normalizeEvent(source, { includeTentative: false });
  const optedInEvent = Core.normalizeEvent(source, { includeTentative: true });
  assert.equal(defaultEvent.flags.includes("tentative"), true);
  assert.equal(defaultEvent.autoOpenEligible, false);
  assert.equal(optedInEvent.autoOpenEligible, true);
});

test("a provisional event needs the tentative opt-in even when the invitation was accepted", () => {
  const source = timedEvent({ status: "tentative", location: "https://zoom.us/j/123456789" });
  const event = Core.normalizeEvent(source);
  assert.equal(event.responseStatus, "accepted");
  assert.deepEqual(event.flags, ["provisional"]);
  assert.equal(event.autoOpenEligible, false);
  assert.equal(Core.normalizeEvent(source, { includeTentative: true }).autoOpenEligible, true);
  for (const responseStatus of ["tentative", "needsAction", "declined"]) {
    const invite = { ...source, attendees: [{ self: true, responseStatus }] };
    const normalized = Core.normalizeEvent(invite, { includeTentative: true });
    assert.equal(normalized.autoOpenEligible, responseStatus === "tentative");
    assert.equal(normalized.flags[0], responseStatus === "tentative" ? "tentative" : "provisional");
    assert.equal(normalized.flags.length, responseStatus === "needsAction" ? 2 : 1);
  }
});

test("omitted, incomplete or conflicting responses cannot grant automatic launch", () => {
  const self = { self: true, responseStatus: "accepted" };
  for (const fields of [
    { attendees: [], attendeesOmitted: true },
    { attendees: [], attendeesOmitted: 0 },
    { attendees: {} },
    { attendees: [null] },
    { attendees: ["invalid"] },
    { attendees: [{ self: "true", responseStatus: "declined" }] },
    { attendees: [self, { self: 1, responseStatus: "declined" }] },
    { attendees: [{ self: null, responseStatus: "tentative" }, self] },
    { attendees: [{ self: true }] },
    { attendees: [self, { ...self, responseStatus: "needsAction" }] },
    { attendees: [{ ...self, responseStatus: "unknown" }] },
    { attendees: [{ ...self, self: "false" }], organizer: { self: "false" } }
  ]) {
    const event = Core.normalizeEvent(timedEvent({ ...fields, location: "https://zoom.us/j/123456789" }),
      { includeTentative: true });
    assert.equal(event.autoOpenEligible, false);
    assert.deepEqual(event.flags, ["needs_action"]);
  }
  const declined = { ...self, responseStatus: "declined" };
  for (const attendees of [[self, declined], [declined, self], [null, declined], [declined, { self: 1 }]]) {
    assert.equal(Core.normalizeEvent(timedEvent({ attendees })).responseStatus, "declined");
  }
  for (const fields of [{ attendees: [self], attendeesOmitted: true }, { attendees: [] },
    { attendees: [{ self: false, responseStatus: "declined" }] }, { attendees: [{ resource: true }] }]) {
    assert.equal(Core.normalizeEvent(timedEvent(fields)).responseStatus, "accepted");
  }
});

test("a daylight saving jump at midnight does not include the next morning in Today Deck", () => {
  const originalZone = process.env.TZ;
  try {
    process.env.TZ = "America/Santiago";
    const now = new Date(2024, 8, 8, 12);
    const day = Core.localDayBounds(now);
    assert.equal(new Date(day.startMs).getHours(), 1);
    assert.equal(day.endMs, Date.parse(Settings.pauseUntilTomorrow(now)));
    assert.equal(day.endMs - day.startMs, 23 * 3_600_000);
    const event = Core.normalizeEvent(timedEvent({
      start: { dateTime: new Date(2024, 8, 9, 0, 5).toISOString() },
      end: { dateTime: new Date(2024, 8, 9, 0, 35).toISOString() }
    }));
    assert.equal(Core.buildTodayDeck([event], now).eventCount, 0);
    assert.equal(Core.buildTodayDeck([event], new Date(day.endMs)).eventCount, 1);
  } finally {
    if (originalZone === undefined) delete process.env.TZ;
    else process.env.TZ = originalZone;
  }
});

test("Today Deck accepts a 25-minute block without rounding to quarter hours", () => {
  const settings = Settings.normalizeSettings({ minimumFreeBlockMinutes: 25, workingDayEnd: "09:25" });
  const blocks = Core.buildTodayDeck([], localDateTime(9, 0), settings).freeBlocks;
  assert.deepEqual(blocks, [{ start: localDateTime(9, 0).toISOString(), end: localDateTime(9, 25).toISOString() }]);
  assert.equal(Core.buildTodayDeck([], localDateTime(9, 1), settings).freeBlocks.length, 0);
});

test("Today Deck counts schedule time, free blocks, and overlaps", () => {
  const settings = {
    ...Settings.DEFAULT_SETTINGS,
    workingDayStart: "09:00",
    workingDayEnd: "18:00",
    minimumFreeBlockMinutes: 30
  };
  const normalized = Core.normalizeEvents([
    timedEvent({
      id: "first",
      start: { dateTime: localDateTime(9, 0).toISOString() },
      end: { dateTime: localDateTime(10, 0).toISOString() },
      location: "Room 1"
    }),
    timedEvent({
      id: "second",
      start: { dateTime: localDateTime(9, 30).toISOString() },
      end: { dateTime: localDateTime(10, 30).toISOString() },
      location: "Room 2"
    }),
    timedEvent({
      id: "third",
      start: { dateTime: localDateTime(11, 0).toISOString() },
      end: { dateTime: localDateTime(11, 30).toISOString() },
      location: "Room 3"
    })
  ], settings);
  const deck = Core.buildTodayDeck(
    normalized,
    localDateTime(8, 30),
    settings
  );

  assert.equal(deck.eventCount, 3);
  assert.equal(deck.totalMinutes, 150);
  assert.equal(deck.events[0].flags.includes("overlap"), true);
  assert.equal(deck.events[1].flags.includes("overlap"), true);
  assert.equal(deck.freeBlocks.length, 2);
  assert.equal(deck.freeBlocks[0].start, localDateTime(10, 30).toISOString());
});

test("Meeting Guard drops finished conflicts and waits until tomorrow for tomorrow's overlap", () => {
  const event = (id, start, end) => Core.normalizeEvent(timedEvent({
    id, location: "Room 1", start: { dateTime: start.toISOString() }, end: { dateTime: end.toISOString() }
  }));
  const events = [
    event("overnight", localDateTime(23, 30), localDateTime(25, 0)),
    event("tomorrow", localDateTime(24, 15), localDateTime(24, 45)),
    event("ongoing", localDateTime(9, 0), localDateTime(11, 0)),
    event("short", localDateTime(9, 30), localDateTime(10, 0))
  ];
  const before = Core.buildTodayDeck(events, localDateTime(9, 45));
  assert.deepEqual(before.alerts.map(alert => alert.eventId), ["ongoing", "short"]);
  const after = Core.buildTodayDeck(events, localDateTime(10, 0));
  assert.equal(after.eventCount, 3);
  assert.equal(after.totalMinutes, 180);
  assert.equal(after.alertCount, 0);
  assert.deepEqual(after.nextEvent.flags, []);
  const tomorrow = Core.buildTodayDeck(events, localDateTime(24, 0));
  assert.deepEqual(tomorrow.alerts.map(alert => alert.eventId), ["overnight", "tomorrow"]);
  assert.ok(events.every(event => !event.flags.includes("overlap")));
});

test("Meeting Launch builds a three-minute alarm and rejects stale meetings", () => {
  const event = Core.normalizeEvent(timedEvent({
    conferenceData: {
      entryPoints: [{ entryPointType: "video", uri: "https://zoom.us/j/123456789" }]
    }
  }), Settings.DEFAULT_SETTINGS);
  const now = new Date("2026-07-30T09:00:00+09:00");
  const record = Core.buildAlarmRecord(event, Settings.DEFAULT_SETTINGS, now);

  assert.equal(record.openAtMs, new Date("2026-07-30T09:57:00+09:00").getTime());
  assert.match(record.alarmName, /^kosaji\.meeting\./u);
  assert.equal(
    Core.buildAlarmRecord(
      event,
      Settings.DEFAULT_SETTINGS,
      new Date("2026-07-30T10:03:00+09:00")
    ),
    null
  );
});

test("automatic alarms exclude ended meetings inside the late allowance", () => {
  const event = Core.normalizeEvent(timedEvent({
    end: { dateTime: "2026-07-30T10:01:00+09:00" },
    location: "https://zoom.us/j/123456789"
  }), Settings.DEFAULT_SETTINGS);
  assert.equal(Core.buildAlarmRecord(event, Settings.DEFAULT_SETTINGS,
    new Date("2026-07-30T10:01:00+09:00")), null);
});

test("manual Join remains available while an accepted meeting is in progress", () => {
  const event = Core.normalizeEvent(timedEvent({
    conferenceData: {
      entryPoints: [{ entryPointType: "video", uri: "https://zoom.us/j/123456789" }]
    }
  }), Settings.DEFAULT_SETTINGS);

  const record = Core.buildManualRecord(
    event,
    new Date("2026-07-30T10:45:00+09:00")
  );
  assert.equal(record.eventId, event.id);
  assert.equal(record.meetingUrl, "https://zoom.us/j/123456789");
  assert.equal(
    Core.buildManualRecord(event, new Date("2026-07-30T11:00:00+09:00")),
    null
  );
});

test("re-check comparison detects changed time and URL", () => {
  const original = Core.normalizeEvent(timedEvent({
    conferenceData: {
      entryPoints: [{ entryPointType: "video", uri: "https://zoom.us/j/123456789" }]
    }
  }), Settings.DEFAULT_SETTINGS);
  const record = Core.buildAlarmRecord(
    original,
    Settings.DEFAULT_SETTINGS,
    new Date("2026-07-30T09:00:00+09:00")
  );
  const changed = { ...original, meetingUrl: "https://zoom.us/j/987654321" };

  assert.equal(Core.sameMeetingState(record, original), true);
  assert.equal(Core.sameMeetingState(record, changed), false);
});

test("manual re-check rejects changed, declined, and ended meetings", () => {
  const original = Core.normalizeEvent(timedEvent({
    conferenceData: {
      entryPoints: [{ entryPointType: "video", uri: "https://zoom.us/j/123456789" }]
    }
  }), Settings.DEFAULT_SETTINGS);
  const record = Core.buildManualRecord(
    original,
    new Date("2026-07-30T09:30:00+09:00")
  );

  assert.equal(
    Core.sameManualMeetingState(
      record,
      original,
      new Date("2026-07-30T10:30:00+09:00")
    ),
    true
  );
  assert.equal(
    Core.sameManualMeetingState(
      record,
      { ...original, meetingUrl: "https://zoom.us/j/987654321" },
      new Date("2026-07-30T10:30:00+09:00")
    ),
    false
  );
  assert.equal(
    Core.sameManualMeetingState(
      record,
      { ...original, responseStatus: "declined" },
      new Date("2026-07-30T10:30:00+09:00")
    ),
    false
  );
  assert.equal(
    Core.sameManualMeetingState(
      record,
      original,
      new Date("2026-07-30T11:00:00+09:00")
    ),
    false
  );
});

test("transparent events remain visible but do not block free time or report busy conflicts", () => {
  const now = localDateTime(9, 0);
  const transparent = timedEvent({ transparency: "transparent", start: { dateTime: localDateTime(10, 0).toISOString() }, end: { dateTime: localDateTime(11, 0).toISOString() } });
  const settings = { workingDayStart: "09:00", workingDayEnd: "12:00" };
  const deck = Core.buildTodayDeck(Core.normalizeEvents([transparent]), now, settings);
  assert.equal(deck.events.length, 1);
  assert.deepEqual(deck.freeBlocks, [{ start: now.toISOString(), end: localDateTime(12, 0).toISOString() }]);
  for (const transparency of [undefined, "opaque"]) {
    const busy = { ...transparent, id: "busy", transparency };
    const mixed = Core.buildTodayDeck(Core.normalizeEvents([transparent, busy]), now, settings);
    assert.equal(mixed.freeBlocks.length, 2);
    assert.equal(mixed.events.some(event => event.flags.includes("overlap")), false);
  }
  const declined = { ...transparent, transparency: "opaque", attendees: [{ self: true, responseStatus: "declined" }] };
  assert.deepEqual(Core.buildTodayDeck(Core.normalizeEvents([declined]), now, settings).freeBlocks, deck.freeBlocks);
  const spanning = { ...transparent, start: { dateTime: new Date(now.getTime() - 86400000).toISOString() } };
  assert.deepEqual(Core.buildTodayDeck(Core.normalizeEvents([spanning]), now, settings).freeBlocks, deck.freeBlocks);
});

test("meeting lookup stops after the first valid source", () => {
  const url = "https://zoom.us/j/123456789";
  const event = {
    conferenceData: { entryPoints: [{ entryPointType: "phone", uri: url }, { uri: url }] },
    get location() { throw new Error("unexpected location scan"); },
    get description() { throw new Error("unexpected description scan"); }
  };
  assert.deepEqual(Core.extractZoomLink(event), { provider: "zoom", url });
  assert.equal(Core.extractZoomLink({ location: url, get description() { throw new Error("unexpected scan"); } }).url, url);
});

test("free blocks handle unsorted, ongoing, nested and clipped events in one pass", () => {
  const event = (h1, m1, h2, m2) => ({
    startMs: localDateTime(h1, m1).getTime(), endMs: localDateTime(h2, m2).getTime(), flags: []
  });
  const events = [
    event(14, 0, 19, 0), event(8, 0, 10, 0), event(8, 0, 8, 30),
    event(9, 15, 9, 30), event(10, 0, 10, 30), event(19, 15, 20, 0)
  ];
  const deck = Core.buildTodayDeck(events, localDateTime(9, 0));
  assert.equal(deck.eventCount, 6);
  assert.equal(deck.events.length, 5);
  assert.deepEqual(deck.freeBlocks, [
    { start: localDateTime(10, 30).toISOString(), end: localDateTime(14, 0).toISOString() }
  ]);
});
