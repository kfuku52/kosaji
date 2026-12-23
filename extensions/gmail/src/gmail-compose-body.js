(function (root) {
  "use strict";
  // Gmail also uses contenteditable textboxes for auxiliary inputs within a
  // reply. Require a marker for the actual message body.
  const selector = [
    'div[contenteditable="true"][g_editable="true"]',
    'div.editable[contenteditable="true"][role="textbox"]',
    'div[contenteditable="true"][role="textbox"][aria-label="Message Body"]'
  ].join(", ");
  if (typeof module === "object" && module.exports) module.exports = selector;
  else root.KosajiGmailComposeBodySelector = selector;
})(globalThis);
