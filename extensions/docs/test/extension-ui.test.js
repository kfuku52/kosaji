import test from "node:test";
import assert from "node:assert/strict";

async function ui(file, response, options = {}) {
  const elements = new Map();
  const callbacks = [];
  const copied = [];
  let closed = false;
  const element = (id) => {
    if (!elements.has(id)) elements.set(id, { dataset: {}, textContent: "", listeners: {},
      addEventListener(type, fn) { this.listeners[type] = fn; }, replaceChildren(...children) { this.children = children; } });
    return elements.get(id);
  };
  globalThis.document = { documentElement: {}, querySelector: element, createElement: () => ({ textContent: "" }),
    querySelectorAll: (selector) => selector.includes("title")
      ? [{ dataset: { i18nTitle: "title" } }] : [{ dataset: { i18n: "label" } }, { dataset: { i18n: "missing" } }] };
  globalThis.chrome = { i18n: { getMessage: (key) => key === "missing" ? "" : key, getUILanguage: () => options.language ?? "ja-JP" },
    runtime: { lastError: options.lastError, sendMessage(message, callback) {
      callbacks.push({ message, callback });
      if (message.type === "kosaji.popupStatus") callback(response);
    }, openOptionsPage() { element("options").opened = true; } } };
  globalThis.window = { close() { closed = true; } };
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard: { async writeText(value) {
    if (options.clipboardFails) throw new Error("clipboard unavailable"); copied.push(value);
  } } } });
  await import(`../packages/extension/src/${file}.js`);
  return { element, callbacks, copied, closed: () => closed };
}

test("popup reports each readiness state and keeps action failures visible", async () => {
  const h = await ui("popup", null);
  const status = h.callbacks.find((entry) => entry.message.type === "kosaji.popupStatus").callback;
  for (const [response, expected] of [
    [null, "status_bridge_missing"], [{ connected: false }, "status_bridge_missing"],
    [{ connected: true }, "status_version_mismatch"],
    [{ connected: true, bridgeVersionCompatible: true }, "status_document_missing"],
    [{ connected: true, bridgeVersionCompatible: true, activeDocument: true }, "status_document_unauthorized"],
    [{ connected: true, bridgeVersionCompatible: true, activeDocument: true, documentAuthorized: true }, "status_ready"],
  ]) {
    status(response);
    assert.equal(h.element("#status").textContent, expected);
    for (const id of ["#create", "#authorize", "#choose"]) {
      h.element(id).listeners.click(); assert.equal(h.element(id).disabled, true);
      h.callbacks.at(-1).callback({ ok: false }); assert.equal(h.element(id).disabled, false);
      assert.ok(h.element("#authorization").textContent);
      h.element(id).listeners.click(); h.callbacks.at(-1).callback({ ok: true });
    }
    h.element("#settings").listeners.click();
    assert.equal(h.element("options").opened, true);
    assert.equal(h.closed(), true);
  }
});

test("options displays companion compatibility and reports clipboard and command failures", async () => {
  const options = { clipboardFails: false };
  const h = await ui("options", {}, options);
  const status = h.callbacks.find((entry) => entry.message.type === "kosaji.popupStatus").callback;
  for (const clipboardFails of [false, true]) {
    options.clipboardFails = clipboardFails;
    status({ connected: true, bridgeVersionCompatible: !clipboardFails, productVersion: "test",
      googleAuthorized: true, activeDocument: true, documentAuthorized: !clipboardFails, pickerConfigured: !clipboardFails });
    assert.equal(h.element("#setup-status").children.length, 10);
    assert.equal(h.element("#setup-status").children[8].textContent, "Google Picker page URL");
    assert.equal(h.element("#setup-status").children[9].textContent,
      clipboardFails ? "Not configured" : "Configured (live service not checked)");
    h.element("#diagnostics").listeners.click();
    await h.callbacks.at(-1).callback({ ok: true, report: "Kosaji synthetic diagnostics" });
    assert.equal(h.element("#diagnostics-output").value, "Kosaji synthetic diagnostics");
    assert.equal(h.element("#diagnostics-status").textContent, clipboardFails ? "diagnostics_failed" : "diagnostics_copied");
    h.element("#diagnostics").listeners.click(); await h.callbacks.at(-1).callback({ ok: false });
    assert.equal(h.element("#diagnostics-status").textContent, "diagnostics_failed");
    for (const id of ["#choose", "#create"]) {
      h.element(id).listeners.click(); h.callbacks.at(-1).callback({ ok: false, message: "Synthetic failure" });
      assert.equal(h.element("#diagnostics-status").textContent, "Synthetic failure");
      h.element(id).listeners.click(); h.callbacks.at(-1).callback({ ok: true });
      assert.equal(h.element(id).disabled, false);
    }
  }
});
