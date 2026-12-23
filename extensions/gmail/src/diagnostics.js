(function attachKosajiDiagnostics(root, factory) {
  "use strict";

  const api = factory();

  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }

  if (root) {
    root.KosajiDiagnostics = api;
  }
})(typeof globalThis === "object" ? globalThis : this, function createKosajiDiagnostics() {
  "use strict";

  const MESSAGE_TYPE = "kosaji:get-diagnostics";
  const RESPONSE_SOURCE = "kosaji:gmail-diagnostics";
  const MAX_TABS = 200;
  const RUNTIME_STATUSES = ["active", "limited", "disabled", "unknown"];
  const ACCOUNT_STATUSES = ["found", "ambiguous", "unknown"];

  function readProperty(value, propertyName) {
    try {
      return value && value[propertyName];
    } catch (_error) {
      return undefined;
    }
  }

  function readRuntimeLastError(chromeApi) {
    try {
      return readProperty(readProperty(chromeApi, "runtime"), "lastError") || null;
    } catch (_error) {
      return null;
    }
  }

  function normalizeStatus(value, allowedStatuses) {
    return allowedStatuses.includes(value) ? value : "unknown";
  }

  function stateText(value) {
    return value === true ? "on" : value === false ? "off" : "unknown";
  }

  function normalizeGmailResponse(response) {
    if (!response || readProperty(response, "source") !== RESPONSE_SOURCE) {
      return null;
    }

    return Object.freeze({
      inboxGuard: normalizeStatus(readProperty(response, "inboxGuard"), RUNTIME_STATUSES),
      replyView: normalizeStatus(readProperty(response, "replyView"), RUNTIME_STATUSES),
      replySubject: normalizeStatus(readProperty(response, "replySubject"), RUNTIME_STATUSES),
      copyRules: normalizeStatus(readProperty(response, "copyRules"), RUNTIME_STATUSES),
      gmailAccountDetection: normalizeStatus(
        readProperty(response, "gmailAccountDetection"),
        ACCOUNT_STATUSES
      )
    });
  }

  function sendDiagnosticsRequest(chromeApi, tabId) {
    return new Promise((resolve) => {
      const tabs = readProperty(chromeApi, "tabs");

      if (!tabs || typeof tabs.sendMessage !== "function") {
        resolve(null);
        return;
      }

      try {
        tabs.sendMessage(tabId, { type: MESSAGE_TYPE }, (response) => {
          readRuntimeLastError(chromeApi);
          resolve(normalizeGmailResponse(response));
        });
      } catch (_error) {
        resolve(null);
      }
    });
  }

  function collectGmailStates(chromeApi) {
    return new Promise((resolve) => {
      const tabs = readProperty(chromeApi, "tabs");

      if (!tabs || typeof tabs.query !== "function" || typeof tabs.sendMessage !== "function") {
        resolve({ collectionStatus: "unavailable", states: [] });
        return;
      }

      try {
        tabs.query({}, (tabList) => {
          if (readRuntimeLastError(chromeApi)) {
            resolve({ collectionStatus: "unavailable", states: [] });
            return;
          }

          const ids = [];
          const length = Math.min(
            Math.max(0, Number(readProperty(tabList, "length")) || 0),
            MAX_TABS
          );

          for (let index = 0; index < length; index += 1) {
            const tab = readProperty(tabList, String(index));
            const id = Number(readProperty(tab, "id"));

            if (Number.isInteger(id) && id >= 0) {
              ids.push(id);
            }
          }

          Promise.all(ids.map((id) => sendDiagnosticsRequest(chromeApi, id)))
            .then((responses) => {
              resolve({
                collectionStatus: "available",
                states: responses.filter(Boolean)
              });
            })
            .catch(() => {
              resolve({ collectionStatus: "unavailable", states: [] });
            });
        });
      } catch (_error) {
        resolve({ collectionStatus: "unavailable", states: [] });
      }
    });
  }

  function readStoredSettings(chromeApi, guardApi, copyRulesApi) {
    return new Promise((resolve) => {
      const storage = readProperty(readProperty(chromeApi, "storage"), "sync");
      const guardStorageKey = readProperty(guardApi, "STORAGE_KEY");
      const copyRulesStorageKey = readProperty(copyRulesApi, "SETTINGS_KEY");

      if (
        !storage ||
        typeof storage.get !== "function" ||
        !guardStorageKey ||
        !copyRulesStorageKey
      ) {
        resolve({ inboxGuard: null, replyView: null, quotedText: null, replySubject: null, copyRules: null });
        return;
      }

      try {
        storage.get([guardStorageKey, copyRulesStorageKey], (items) => {
          if (readRuntimeLastError(chromeApi)) {
            resolve({ inboxGuard: null, replyView: null, quotedText: null, replySubject: null, copyRules: null });
            return;
          }

          let guardOptions = null;
          let copyRulesSettings = null;

          try {
            const migrate = readProperty(guardApi, "migrateStoredOptions");
            const merge = readProperty(guardApi, "mergeOptions");
            const storedGuardOptions = items && items[guardStorageKey];
            const migrated = typeof migrate === "function"
              ? migrate.call(guardApi, storedGuardOptions)
              : storedGuardOptions;

            if (typeof merge === "function") {
              guardOptions = merge.call(guardApi, migrated);
            }
          } catch (_error) {
            guardOptions = null;
          }

          try {
            const normalize = readProperty(copyRulesApi, "normalizeSettings");

            if (typeof normalize === "function") {
              copyRulesSettings = normalize.call(copyRulesApi, items && items[copyRulesStorageKey]);
            }
          } catch (_error) {
            copyRulesSettings = null;
          }

          const inboxGuard = readProperty(guardOptions, "enabled");
          const quotedText = readProperty(guardOptions, "autoExpandQuotedText");
          const replySubject = readProperty(guardOptions, "autoEditReplySubject");
          const replyView = quotedText === true || replySubject === true ? true
            : quotedText === false && replySubject === false ? false : null;
          const copyRulesEnabled = readProperty(copyRulesSettings, "enabled");

          resolve({
            inboxGuard: typeof inboxGuard === "boolean" ? inboxGuard : null,
            replyView: typeof replyView === "boolean" ? replyView : null,
            quotedText: typeof quotedText === "boolean" ? quotedText : null,
            replySubject: typeof replySubject === "boolean" ? replySubject : null,
            copyRules: typeof copyRulesEnabled === "boolean" ? copyRulesEnabled : null
          });
        });
      } catch (_error) {
        resolve({ inboxGuard: null, replyView: null, quotedText: null, replySubject: null, copyRules: null });
      }
    });
  }

  function readVersion(chromeApi) {
    try {
      const runtime = readProperty(chromeApi, "runtime");
      const getManifest = readProperty(runtime, "getManifest");
      const manifest = typeof getManifest === "function"
        ? getManifest.call(runtime)
        : null;
      const version = String(readProperty(manifest, "version") || "").trim();
      return version || "unknown";
    } catch (_error) {
      return "unknown";
    }
  }

  function readUiLocale(chromeApi) {
    try {
      const i18n = readProperty(chromeApi, "i18n");
      const getUILanguage = readProperty(i18n, "getUILanguage");
      const locale = typeof getUILanguage === "function"
        ? String(getUILanguage.call(i18n) || "").trim()
        : "";
      return locale || "unknown";
    } catch (_error) {
      return "unknown";
    }
  }

  function statusCounts(states, propertyName, allowedStatuses) {
    const counts = Object.fromEntries(allowedStatuses.map((status) => [status, 0]));

    for (const state of states) {
      const status = normalizeStatus(readProperty(state, propertyName), allowedStatuses);
      counts[status] += 1;
    }

    return counts;
  }

  function formatCounts(states, propertyName, allowedStatuses) {
    if (!states.length) {
      return "not detected";
    }

    const counts = statusCounts(states, propertyName, allowedStatuses);
    return allowedStatuses
      .filter((status) => counts[status] > 0)
      .map((status) => `${status} (${counts[status]})`)
      .join(", ");
  }

  function createReport(input) {
    const settings = readProperty(input, "settings") || {};
    const gmail = readProperty(input, "gmail") || {};
    const states = Array.isArray(gmail.states) ? gmail.states : [];
    const generatedAt = String(readProperty(input, "generatedAt") || "unknown");
    const collectionStatus = gmail.collectionStatus === "available" ? "available" : "unavailable";

    return [
      "Kosaji diagnostics",
      `Generated: ${generatedAt}`,
      `Extension version: ${String(readProperty(input, "version") || "unknown")}`,
      `UI locale: ${String(readProperty(input, "uiLocale") || "unknown")}`,
      "",
      "Module settings",
      `- Inbox Guard: ${stateText(settings.inboxGuard)}`,
      `- Reply View: ${stateText(settings.replyView)}`,
      `  - Quoted text: ${stateText(settings.quotedText)}`,
      `  - Reply subject: ${stateText(settings.replySubject)}`,
      `- Copy Rules: ${stateText(settings.copyRules)}`,
      "",
      "Gmail runtime",
      `- Collection: ${collectionStatus}`,
      `- Responsive Gmail tabs: ${states.length}`,
      `- Inbox Guard: ${formatCounts(states, "inboxGuard", RUNTIME_STATUSES)}`,
      `- Reply View: ${formatCounts(states, "replyView", RUNTIME_STATUSES)}`,
      `- Reply subject: ${formatCounts(states, "replySubject", RUNTIME_STATUSES)}`,
      `- Copy Rules: ${formatCounts(states, "copyRules", RUNTIME_STATUSES)}`,
      `- Gmail account detection: ${formatCounts(states, "gmailAccountDetection", ACCOUNT_STATUSES)}`,
      "",
      "Privacy: No email addresses, message content, subjects, tab URLs, or rule values are included."
    ].join("\n");
  }

  /**
   * @param {{ chromeApi?: any, guardApi?: any, copyRulesApi?: any, now?: () => Date }} [options]
   */
  async function collectReport({ chromeApi, guardApi, copyRulesApi, now } = {}) {
    const [settings, gmail] = await Promise.all([
      readStoredSettings(chromeApi, guardApi, copyRulesApi),
      collectGmailStates(chromeApi)
    ]);
    let generatedAt = "unknown";

    try {
      const date = typeof now === "function" ? now() : new Date();
      generatedAt = date && typeof date.toISOString === "function"
        ? date.toISOString()
        : "unknown";
    } catch (_error) {
      generatedAt = "unknown";
    }

    return createReport({
      generatedAt,
      version: readVersion(chromeApi),
      uiLocale: readUiLocale(chromeApi),
      settings,
      gmail
    });
  }

  async function copyText(text, navigatorApi, documentApi, fallbackElement) {
    try {
      const clipboard = readProperty(navigatorApi, "clipboard");

      if (clipboard && typeof clipboard.writeText === "function") {
        await clipboard.writeText(String(text));
        return true;
      }
    } catch (_error) {
      // Use the selected preview as a permission-free fallback below.
    }

    try {
      if (fallbackElement && typeof fallbackElement.select === "function") {
        fallbackElement.select();
      }

      return Boolean(
        documentApi &&
        typeof documentApi.execCommand === "function" &&
        documentApi.execCommand("copy")
      );
    } catch (_error) {
      return false;
    }
  }

  return Object.freeze({
    ACCOUNT_STATUSES,
    MESSAGE_TYPE,
    RESPONSE_SOURCE,
    RUNTIME_STATUSES,
    collectGmailStates,
    collectReport,
    copyText,
    createReport,
    normalizeGmailResponse,
    readStoredSettings
  });
});
