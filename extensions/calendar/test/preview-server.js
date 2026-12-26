#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const port = Number(process.env.KOSAJI_PREVIEW_PORT) || 4173;
const packageVersion = JSON.parse(
  fs.readFileSync(path.join(root, "package.json"), "utf8")
).version;
const localeMessages = Object.freeze({
  en: JSON.parse(fs.readFileSync(path.join(root, "_locales/en/messages.json"), "utf8")),
  ja: JSON.parse(fs.readFileSync(path.join(root, "_locales/ja/messages.json"), "utf8"))
});
const contentTypes = Object.freeze({
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml"
});

const mockChrome = `
(() => {
  const language = new URLSearchParams(location.search).get("lang") === "ja" ? "ja" : "en";
  const messages = ${JSON.stringify(localeMessages)};
  const version = ${JSON.stringify(packageVersion)};
  const now = new Date();
  const at = (minutes) => new Date(now.getTime() + minutes * 60000).toISOString();
  const startMs = new Date(at(18)).getTime();
  const settings = {
    todayDeckEnabled: true,
    meetingGuardEnabled: true,
    meetingLaunchEnabled: true,
    leadTimeMinutes: 3,
    includeTentative: false,
    workingDayStart: "09:00",
    workingDayEnd: "18:00",
    minimumFreeBlockMinutes: 30,
    maximumLateMinutes: 2,
    pausedUntil: null
  };
  const events = [
    {
      id: "preview-1",
      title: "Product review",
      start: at(18),
      end: at(48),
      startMs,
      endMs: new Date(at(48)).getTime(),
      responseStatus: "accepted",
      meetingUrl: "https://zoom.us/j/123456789",
      provider: "zoom",
      autoOpenEligible: true,
      flags: []
    },
    {
      id: "preview-2",
      title: "Partner sync",
      start: at(58),
      end: at(88),
      startMs: new Date(at(58)).getTime(),
      endMs: new Date(at(88)).getTime(),
      responseStatus: "needsAction",
      meetingUrl: null,
      provider: null,
      autoOpenEligible: false,
      flags: ["missing_link", "needs_action"]
    },
    {
      id: "preview-3",
      title: "Design critique",
      start: at(78),
      end: at(118),
      startMs: new Date(at(78)).getTime(),
      endMs: new Date(at(118)).getTime(),
      responseStatus: "accepted",
      meetingUrl: null,
      provider: null,
      autoOpenEligible: false,
      flags: ["overlap"]
    }
  ];
  const dashboard = {
    connected: true,
    lastSyncAt: now.toISOString(),
    lastSyncError: null,
    paused: false,
    settings,
    deck: {
      now: now.toISOString(),
      nextEvent: events[0],
      events,
      eventCount: 5,
      totalMinutes: 210,
      freeBlocks: [{ start: at(120), end: at(180) }],
      alertCount: 3,
      alerts: events.filter((event) => event.flags.length).map((event) => ({
        eventId: event.id,
        title: event.title,
        start: event.start,
        flags: event.flags
      }))
    }
  };
  const state = { connected: true, lastSyncAt: now.toISOString(), diagnostics: [] };
  const pendingChoice = {
    id: String(startMs),
    createdAt: now.toISOString(),
    startMs,
    records: [
      {
        key: "preview-choice-1",
        eventId: "preview-choice-1",
        title: "Customer interview",
        start: at(18),
        startMs,
        meetingUrl: "https://zoom.us/j/123456789"
      },
      {
        key: "preview-choice-2",
        eventId: "preview-choice-2",
        title: "Engineering sync",
        start: at(18),
        startMs,
        meetingUrl: "https://zoom.us/j/987654321"
      }
    ]
  };
  globalThis.chrome = {
    i18n: {
      getMessage(key, substitutions = []) {
        const template = messages[language]?.[key]?.message || "";
        const values = Array.isArray(substitutions) ? substitutions : [substitutions];
        return values.reduce(
          (text, value, index) => text.replaceAll("$" + (index + 1), String(value)),
          template
        );
      },
      getUILanguage() { return language; }
    },
    runtime: {
      lastError: null,
      getManifest() { return { version }; },
      openOptionsPage() {},
      sendMessage(message, callback) {
        if (message.type === "kosaji.getSettings") {
          callback({ ok: true, settings, state });
          return;
        }
        if (message.type === "kosaji.getPendingChoice") {
          callback({ ok: true, pendingChoice });
          return;
        }
        if (message.type === "kosaji.exportDiagnostics") {
          callback({ ok: true, report: { product: "Kosaji Calendar", version } });
          return;
        }
        callback({ ok: true, ...dashboard });
      }
    }
  };
})();
`;

const server = http.createServer(async (request, response) => {
  let pathname;
  try {
    const url = new URL(request.url, "http://localhost");
    pathname = decodeURIComponent(url.pathname);
    if (pathname === "/") {
      response.writeHead(302, { Location: `/src/popup.html${url.search}` }).end();
      return;
    }
  } catch {
    response.writeHead(400).end("Invalid URL");
    return;
  }
  if (pathname === "/mock-chrome.js") {
    response.writeHead(200, { "Content-Type": contentTypes[".js"] });
    response.end(mockChrome);
    return;
  }

  const fullPath = path.resolve(root, `.${pathname}`);
  let body;
  if (fullPath.startsWith(`${root}${path.sep}`)) {
    try {
      body = await fs.promises.readFile(fullPath);
    } catch { /* Directories and missing files have no preview. */ }
  }
  if (!body) {
    response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("Not found");
    return;
  }

  const extension = path.extname(fullPath);
  if (extension === ".html") {
    body = Buffer.from(
      body.toString("utf8").replace(
        '<script src="i18n.js"></script>',
        '<script src="/mock-chrome.js"></script>\n    <script src="i18n.js"></script>'
      )
    );
  }
  response.writeHead(200, {
    "Cache-Control": "no-store",
    "Content-Type": contentTypes[extension] || "application/octet-stream"
  });
  response.end(body);
});

server.listen(port, "127.0.0.1", () => {
  process.stdout.write(`Kosaji preview: http://127.0.0.1:${port}/src/popup.html\n`);
});
