(function initKosajiStorageChangeGuard(root, factory) {
  "use strict";

  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root && !root.KosajiStorageChangeGuard) root.KosajiStorageChangeGuard = api;
})(typeof globalThis === "object" ? globalThis : this, function createStorageChangeGuard() {
  "use strict";

  function install(options) {
    const storage = options && options.storage;
    const onChanged = storage && storage.onChanged;
    if (!onChanged || typeof onChanged.addListener !== "function") return false;

    const listener = (changes, areaName) => {
      try {
        if (!options.isRelevant(changes, areaName)) return;
        if (typeof options.shouldIgnore === "function" && options.shouldIgnore(changes, areaName)) return;
        if (options.hasLocalChanges()) options.onConflict(changes, areaName);
        else options.onExternalChange(changes, areaName);
      } catch (_error) {
        if (typeof options.onError === "function") options.onError();
      }
    };

    onChanged.addListener(listener);
    return true;
  }

  return Object.freeze({ install });
});
