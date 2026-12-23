"use strict";

const { runSource } = require("../../../../packages/shared/vm-source.cjs");

function installUiLocale(context, locale = "ja") {
  const catalog = require(`../../_locales/${locale}/messages.json`);
  context.chrome.i18n = {
    getUILanguage: () => locale.replace("_", "-"),
    getMessage(key, substitutions = []) {
      const entry = catalog[key];
      if (!entry) return "";
      return entry.message.replace(/\$([a-z0-9_]+)\$/gi, (_match, name) => {
        const slot = entry.placeholders?.[name.toLowerCase()]?.content;
        return slot ? substitutions[Number(slot.slice(1)) - 1] ?? "" : "";
      });
    }
  };
  runSource("src/i18n.js", context);
}
module.exports = { installUiLocale };
