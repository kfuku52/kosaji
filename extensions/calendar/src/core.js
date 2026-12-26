(function initKosajiCalendarCore(root, factory) {
  "use strict";

  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  try {
    root.KosajiCalendarCore = api;
  } catch (_error) {
    return;
  }
})(typeof globalThis === "object" ? globalThis : this, function createCoreApi() {
  "use strict";

  // Consume an entire HTTP link too, so a nested HTTPS address in its
  // query cannot become an independent meeting link.
  const URL_PATTERN = /https?:\/\/[^\s<>"']+/giu;
  const TRAILING_PUNCTUATION = /[),.;!?}\]。，、；：！？）］｝】〉》」』〕〗〙〛…،؟؛۔।॥]+$/u;
  const ZOOM_HOSTS = Object.freeze(["zoom.us", "zoomgov.com"]);
  const ZOOM_PATHS = Object.freeze([
    /^\/[js]\/\d{6,16}\/?$/u,
    /^\/wc\/join\/\d{6,16}\/?$/u,
    /^\/wc\/\d{6,16}\/join\/?$/u,
    /^\/my\/[A-Za-z0-9._-]+\/?$/u
  ]);
  const REMOTE_LOCATION_PATTERN = /(?:\b(?:zoom|online|remote|virtual|webinar|teams|webex|google\s*meet|video\s*conference|videoconference)\b|\ben\s+l[ií]nea\b|\ba\s+distancia\b|\bremot[oa]\b|\bvideoconferencia\b|en\s+ligne|[àa]\s+distance|virtuell?e?|webinaire|visioconf[ée]rence|vid[ée]oconf[ée]rence|da\s+remoto|virtuale|videoconferenza|op\s+afstand|virtueel|videoconferentie|on-?line|remot[oa]|webin[aá]rio|videoconfer[êe]ncia|онлайн|удал[её]нн|виртуальн|вебинар|видеоконференц|zdaln|wirtualn|wideokonferenc|çevrimiçi|uzaktan|sanal|görüntülü\s*toplantı|distans|digitalt|videomöte|secara\s+daring|jarak\s+jauh|konferensi\s*video|عبر\s*الإنترنت|عن\s*بعد|افتراضي|ندوة\s*عبر\s*الويب|مؤتمر\s*فيديو|ऑनलाइन|दूरस्थ|वर्चुअल|वेबिनार|वीडियो\s*कॉन्फ्रेंस|ออนไลน์|ระยะไกล|เสมือน|เว็บบินาร์|การประชุมทางวิดีโอ|オンライン|リモート|バーチャル|ウェビナー|ビデオ会議|オンライン会議|온라인|원격|가상|웨비나|화상\s*회의|在线|線上|远程|遠端|虚拟|虛擬|网络研讨会|網路研討會|视频会议|視訊會議)/iu;

  function safeString(value) {
    return typeof value === "string" ? value : "";
  }

  function dateTimeValue(value) {
    const text = safeString(value);
    // Never infer an event's timezone from the device running Chrome.
    if (!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d/iu.test(text)
      || !/(?:Z|[+-]\d{2}:?\d{2})$/iu.test(text)) return null;
    // Date silently rolls February 29 and similar invalid dates forward.
    // Compare the source date before its offset can move it across midnight.
    const day = Number(text.slice(8, 10));
    if (day > 28 && new Date(text.slice(0, 10)).getUTCDate() !== day) return null;
    const date = new Date(text);
    return Number.isFinite(date.getTime()) ? date : null;
  }

  function isZoomHostname(hostname) {
    const normalized = safeString(hostname).toLowerCase().replace(/\.$/u, "");
    return ZOOM_HOSTS.some((host) => normalized === host || normalized.endsWith(`.${host}`));
  }

  function directVideoUrl(value) {
    const raw = safeString(value).trim();
    // URL repairs dot segments and empty credentials. Check the original
    // authority and path without interpreting meeting parameters as a path.
    const parts = /^https:\/\/([^/?#]+)(\/[^?#]*)/iu.exec(raw);
    if (!parts || /[\\\s\x00-\x1f\x7f]/u.test(raw) || parts[1].includes("@") || parts[1].endsWith(":")
      || /\/(?:\.|%2e){1,2}(?:\/|$)/iu.test(parts[2])) return null;
    try {
      return new URL(raw.replace(TRAILING_PUNCTUATION, ""));
    } catch (_error) {
      return null;
    }
  }

  function normalizeZoomUrl(value) {
    const url = directVideoUrl(value);
    if (
      !url
      || url.protocol !== "https:"
      || url.port
      || url.username
      || url.password
      || !isZoomHostname(url.hostname)
      || !ZOOM_PATHS.some((pattern) => pattern.test(url.pathname))
    ) {
      return null;
    }

    url.hash = "";
    return url.toString();
  }

  const URL_ENTITIES = Object.freeze({
    amp: "&", quot: '"', apos: "'", lt: "<", gt: ">",
    nbsp: " ", nonbreakingspace: " ", ensp: " ", emsp: " ", thinsp: " ", tab: "\t", newline: "\n"
  });
  const URL_ENTITY_PATTERN = new RegExp(`&(?:${Object.keys(URL_ENTITIES).join("|")}|#\\d+|#x[0-9a-f]+);`, "giu");

  function decodeUrlEntities(value) {
    return safeString(value).replace(URL_ENTITY_PATTERN, (entity) => {
      const name = entity.slice(1, -1).toLowerCase();
      if (URL_ENTITIES[name]) return URL_ENTITIES[name];
      const point = name.startsWith("#x") ? parseInt(name.slice(2), 16) : Number(name.slice(1));
      return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : entity;
    });
  }

  function urlsInText(value) {
    return decodeUrlEntities(value).match(URL_PATTERN) || [];
  }

  function extractZoomLink(event) {
    const entries = event?.conferenceData?.entryPoints;
    if (Array.isArray(entries)) {
      for (const entry of entries) {
        if (entry?.entryPointType && entry.entryPointType !== "video") continue;
        const url = normalizeZoomUrl(entry?.uri);
        if (url) return Object.freeze({ provider: "zoom", url });
      }
    }
    const link = normalizeZoomUrl(event?.hangoutLink);
    if (link) return Object.freeze({ provider: "zoom", url: link });
    // Descriptions can be large. Decode them only if earlier sources failed.
    for (const source of ["location", "description"]) {
      for (const candidate of urlsInText(event?.[source])) {
        const url = normalizeZoomUrl(candidate);
        if (url) return Object.freeze({ provider: "zoom", url });
      }
    }
    return null;
  }

  // These links only inform Meeting Guard. Only extractZoomLink supplies launch URLs.
  function usableVideoLink(value, structured) {
    const url = directVideoUrl(value);
    if (!url) return false;
    if (url.hostname.replace(/\.$/u, "") === "meet.google.com") {
      return !url.port && /^\/[a-z]{3}-[a-z]{4}-[a-z]{3}\/?$/iu.test(url.pathname);
    }
    return structured && url.pathname !== "/" && !isZoomHostname(url.hostname);
  }

  function hasOtherVideoLink(event) {
    const isMeetLink = (value) => usableVideoLink(value, false);
    if (isMeetLink(event.hangoutLink)) return true;
    const entries = event.conferenceData?.entryPoints;
    if (Array.isArray(entries)) {
      for (const entry of entries) {
        if (entry?.entryPointType === "video" && usableVideoLink(entry.uri, true)) return true;
      }
    }
    return urlsInText(event.location).some(isMeetLink) || urlsInText(event.description).some(isMeetLink);
  }

  function selfResponseStatus(event) {
    const attendees = Array.isArray(event.attendees) ? event.attendees : [];
    let response;
    for (const attendee of attendees) {
      // An ambiguous identity must not fall back to organizer acceptance.
      // Continue looking for an explicit decline, which takes precedence.
      if (!attendee || typeof attendee !== "object" || Array.isArray(attendee)
        || (attendee.self !== undefined && typeof attendee.self !== "boolean")) {
        response = "needsAction";
        continue;
      }
      if (attendee.self !== true) continue;
      const status = attendee.responseStatus;
      if (status === "declined") return status;
      if ((response && response !== status) || (status !== "accepted" && status !== "tentative")) {
        response = "needsAction";
      } else {
        response = status;
      }
    }
    if (response) return response;
    if ((event.attendeesOmitted !== undefined && event.attendeesOmitted !== false)
      || (event.attendees !== undefined && !Array.isArray(event.attendees))) return "needsAction";
    if (event.organizer?.self === true) return "accepted";
    return attendees.length ? "needsAction" : "accepted";
  }

  function hasOtherAttendees(event) {
    const attendees = event && Array.isArray(event.attendees) ? event.attendees : [];
    return attendees.some((attendee) => attendee && !attendee.self && !attendee.resource);
  }

  function isPhysicalMapUrl(value) {
    try {
      const url = new URL(value);
      if (url.username || url.password || url.port) return false;
      const hostname = url.hostname.toLowerCase().replace(/\.$/u, "");
      return (
        hostname === "maps.apple.com"
        || hostname === "maps.app.goo.gl"
        || hostname === "maps.google.com"
        || (["goo.gl", "google.com", "www.google.com"].includes(hostname) && /^\/maps(?:\/|$)/u.test(url.pathname))
      );
    } catch (_error) {
      return false;
    }
  }

  function hasPhysicalLocation(event) {
    const location = decodeUrlEntities(event?.location).trim();
    const label = location.replace(URL_PATTERN, " ");
    if (!location || REMOTE_LOCATION_PATTERN.test(label)) {
      return false;
    }
    // Map queries often contain venue names such as "Webinar Hall".
    // Keep provider names in other URLs as evidence of a remote meeting.
    const otherLinks = (location.match(URL_PATTERN) || []).filter(url => !isPhysicalMapUrl(url));
    if (!otherLinks.length) return true;
    if (otherLinks.some(url => REMOTE_LOCATION_PATTERN.test(url))) return false;
    const nonUrlText = label.replace(/[\s,;:()\[\]{}-]+/gu, "");
    return nonUrlText.length >= 3;
  }

  function normalizeEvent(event, settings = {}) {
    if (!event || !event.start || !event.end
      || (event.status !== undefined && event.status !== "confirmed" && event.status !== "tentative")) {
      return null;
    }
    if (event.start.date || event.end.date) {
      return null;
    }

    const start = dateTimeValue(event.start.dateTime);
    const end = dateTimeValue(event.end.dateTime);
    if (!start || !end || end.getTime() <= start.getTime()) {
      return null;
    }

    const responseStatus = selfResponseStatus(event);
    const meeting = extractZoomLink(event);
    const otherAttendees = hasOtherAttendees(event);
    const flags = [];

    const tentative = event.status === "tentative" || responseStatus === "tentative";
    if (responseStatus === "tentative") flags.push("tentative");
    else if (event.status === "tentative") flags.push("provisional");
    if (responseStatus === "needsAction") {
      flags.push("needs_action");
    }

    if (
      otherAttendees
      && responseStatus !== "declined"
      && !meeting
      && !hasPhysicalLocation(event)
      && !hasOtherVideoLink(event)
    ) {
      flags.push("missing_link");
    }

    const autoOpenEligible = Boolean(
      meeting
      && (responseStatus === "accepted" || responseStatus === "tentative")
      && (!tentative || settings.includeTentative)
    );

    return {
      id: safeString(event.id),
      title: safeString(event.summary).trim(),
      start: start.toISOString(),
      end: end.toISOString(),
      startMs: start.getTime(),
      endMs: end.getTime(),
      responseStatus,
      transparency: event.transparency === "transparent" ? "transparent" : "opaque",
      meetingUrl: meeting ? meeting.url : null,
      provider: meeting ? meeting.provider : null,
      autoOpenEligible,
      otherAttendees,
      flags
    };
  }

  function normalizeEvents(events, settings = {}) {
    return (Array.isArray(events) ? events : [])
      .map((event) => normalizeEvent(event, settings))
      .filter(Boolean)
      .sort((left, right) => left.startMs - right.startMs || left.endMs - right.endMs);
  }

  function inStartOrder(events) {
    const ordered = events.every((event, i) => !i || events[i - 1].startMs <= event.startMs);
    return ordered ? events : [...events].sort((left, right) => left.startMs - right.startMs || left.endMs - right.endMs);
  }

  function addScheduleFlags(events) {
    const decorated = events.map(event => ({ ...event, flags: [...event.flags] }));
    let latestEnding = null;
    for (const event of inStartOrder(decorated)) {
      if (event.responseStatus === "declined" || event.transparency === "transparent" || !(event.endMs > event.startMs)) continue;
      if (latestEnding && event.startMs < latestEnding.endMs) {
        if (!latestEnding.flags.includes("overlap")) latestEnding.flags.push("overlap");
        if (!event.flags.includes("overlap")) event.flags.push("overlap");
      }
      if (!latestEnding || event.endMs > latestEnding.endMs) latestEnding = event;
    }
    return decorated;
  }

  function localDayBounds(now = new Date()) {
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    // Some zones skip midnight. Do not carry a 01:00 start into tomorrow.
    const end = new Date(now);
    end.setHours(24, 0, 0, 0);
    return { startMs: start.getTime(), endMs: end.getTime() };
  }

  function timeOnDay(now, value) {
    const [hours, minutes] = safeString(value).split(":").map(Number);
    const date = new Date(now);
    date.setHours(hours, minutes, 0, 0);
    return date.getTime();
  }

  // Upcoming events are already sorted, include ongoing meetings and exclude
  // declined events. Consume busy time directly without a second interval sort.
  function freeBlocks(upcoming, now, day, settings) {
    const workingStart = Math.max(
      now.getTime(),
      day.startMs,
      timeOnDay(now, settings.workingDayStart || "09:00")
    );
    const workingEnd = Math.min(
      day.endMs,
      timeOnDay(now, settings.workingDayEnd || "18:00")
    );
    const minimum = Math.max(15, Number(settings.minimumFreeBlockMinutes) || 30) * 60_000;

    if (workingEnd <= workingStart) {
      return [];
    }

    const blocks = [];
    let cursor = workingStart;
    for (const event of upcoming) {
      if (event.startMs >= workingEnd || cursor >= workingEnd) break;
      if (event.transparency === "transparent") continue;
      const start = Math.max(workingStart, event.startMs);
      const end = Math.min(workingEnd, event.endMs);
      if (!(end > start) || end <= cursor) continue;
      if (start - cursor >= minimum) {
        blocks.push({ start: new Date(cursor).toISOString(), end: new Date(start).toISOString() });
      }
      cursor = end;
    }
    if (workingEnd - cursor >= minimum) {
      blocks.push({ start: new Date(cursor).toISOString(), end: new Date(workingEnd).toISOString() });
    }
    return blocks;
  }

  function buildTodayDeck(events, now = new Date(), settings = {}) {
    const day = localDayBounds(now);
    const current = now.getTime();
    const remaining = [];
    let eventCount = 0;
    let totalMs = 0;
    for (const event of Array.isArray(events) ? events : []) {
      if (event.responseStatus === "declined" || !(event.startMs < day.endMs && event.endMs > day.startMs)) continue;
      eventCount++;
      totalMs += Math.max(0, Math.min(day.endMs, event.endMs) - Math.max(day.startMs, event.startMs));
      if (event.endMs > current) remaining.push(event);
    }
    // Daily totals include past events. Conflicts must still be actionable
    // between now and the next local midnight.
    const upcoming = addScheduleFlags(inStartOrder(remaining));
    const alerts = [];
    let alertCount = 0;
    for (const { id, title, start, flags } of upcoming) {
      if (!flags.length) continue;
      alertCount += flags.length;
      alerts.push({ eventId: id, title, start, flags });
    }

    return {
      now: now.toISOString(),
      nextEvent: upcoming[0] || null,
      events: upcoming,
      eventCount,
      totalMinutes: Math.round(totalMs / 60_000),
      freeBlocks: freeBlocks(upcoming, now, day, settings),
      alertCount,
      alerts
    };
  }

  function stableHash(value) {
    let hash = 2166136261;
    const text = safeString(value);
    for (let index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  }

  function meetingKey(event) {
    return `${stableHash(event.id)}:${event.startMs}`;
  }

  function alarmName(event) {
    return `kosaji.meeting.${event.startMs}.${stableHash(event.id)}`;
  }

  function buildAlarmRecord(event, settings, now = new Date()) {
    if (!event || !event.autoOpenEligible || !event.meetingUrl || !settings.meetingLaunchEnabled) {
      return null;
    }

    const maximumLateMs = Math.max(0, Number(settings.maximumLateMinutes) || 0) * 60_000;
    if (!(settings.leadTimeMinutes > 0 || maximumLateMs > 0)) {
      return null;
    }
    if (now.getTime() >= event.endMs || now.getTime() > event.startMs + maximumLateMs) {
      return null;
    }

    const requestedOpenMs = event.startMs - (Math.max(0, Number(settings.leadTimeMinutes) || 0) * 60_000);
    const openAtMs = Math.max(now.getTime() + 500, requestedOpenMs);
    return {
      alarmName: alarmName(event),
      key: meetingKey(event),
      eventId: event.id,
      title: event.title,
      start: event.start,
      startMs: event.startMs,
      endMs: event.endMs,
      openAtMs,
      meetingUrl: event.meetingUrl,
      provider: event.provider
    };
  }

  function buildManualRecord(event, now = new Date()) {
    if (!event || !event.meetingUrl || now.getTime() >= event.endMs) {
      return null;
    }
    return {
      alarmName: alarmName(event),
      key: meetingKey(event),
      eventId: event.id,
      title: event.title,
      start: event.start,
      startMs: event.startMs,
      endMs: event.endMs,
      openAtMs: now.getTime(),
      meetingUrl: event.meetingUrl,
      provider: event.provider
    };
  }

  function sameMeetingState(record, event) {
    return Boolean(
      record
      && event
      && record.eventId === event.id
      && record.startMs === event.startMs
      && record.meetingUrl === event.meetingUrl
      && event.autoOpenEligible
    );
  }

  function sameManualMeetingState(record, event, now = new Date()) {
    return Boolean(
      record
      && event
      && record.eventId === event.id
      && record.startMs === event.startMs
      && record.meetingUrl === event.meetingUrl
      && event.responseStatus !== "declined"
      && buildManualRecord(event, now)
    );
  }

  return Object.freeze({
    ZOOM_HOSTS,
    addScheduleFlags,
    alarmName,
    buildAlarmRecord,
    buildManualRecord,
    buildTodayDeck,
    extractZoomLink,
    isZoomHostname,
    localDayBounds,
    meetingKey,
    normalizeEvent,
    normalizeEvents,
    normalizeZoomUrl,
    sameManualMeetingState,
    sameMeetingState,
    stableHash
  });
});
