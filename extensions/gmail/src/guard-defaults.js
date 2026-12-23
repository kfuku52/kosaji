(function initKosajiGuardDefaults(root, factory) {
  "use strict";

  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root && !root.KosajiGuardDefaults) root.KosajiGuardDefaults = api;
})(typeof globalThis === "object" ? globalThis : this, function createGuardDefaults() {
  "use strict";

  const SETTINGS_VERSION = 5;
  const STORAGE_KEY = "kosajiInboxGuardOptions";
  const DEFAULT_OPTIONS = Object.freeze({
    settingsVersion: SETTINGS_VERSION,
    enabled: true,
    guardListShifts: true,
    guardUntilPointerMovesAfterInsertion: true,
    holdNewRowsUntilLoaded: false,
    autoExpandQuotedText: true,
    autoEditReplySubject: true,
    confirmListDeletes: false,
    confirmUnreadDeletes: false,
    confirmStarredImportantDeletes: false,
    confirmAttachmentDeletes: false,
    requireSecondClickDeletes: false,
    secondClickWindowMs: 3000,
    rapidDeleteGuard: false,
    rapidDeleteThreshold: 3,
    rapidDeleteWindowMs: 10000,
    senderRulesEnabled: false,
    trustedSenders: Object.freeze([]),
    protectedSenders: Object.freeze([]),
    recentInsertionBlockMs: 600,
    recentRemovalBlockMs: 0,
    pointerIntentTtlMs: 2000,
    pointerCoordinateTolerancePx: 4,
    duplicatePressWindowMs: 250,
    suppressFollowupMs: 650
  });
  const OPTION_KEYS = Object.freeze(Object.keys(DEFAULT_OPTIONS));
  const BOOLEAN_OPTION_KEYS = Object.freeze([
    "enabled", "guardListShifts", "guardUntilPointerMovesAfterInsertion", "holdNewRowsUntilLoaded",
    "autoExpandQuotedText", "autoEditReplySubject", "confirmListDeletes", "confirmUnreadDeletes",
    "confirmStarredImportantDeletes", "confirmAttachmentDeletes", "requireSecondClickDeletes",
    "rapidDeleteGuard", "senderRulesEnabled"
  ]);

  return Object.freeze({ BOOLEAN_OPTION_KEYS, DEFAULT_OPTIONS, OPTION_KEYS, SETTINGS_VERSION, STORAGE_KEY });
});
