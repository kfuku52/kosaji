// Google Docs draws pages on a canvas. Use its own literal Find control to
// position even off-screen hits. Never operate on a Replace field or button.
(() => {
  const quick = "#docs-slidingdialog-content.appsDocsUiWizFindbarFindBarContainer";
  const fieldUrl = /^https?:\/\/(?:www\.)?zotero\.org\/google-docs\/\?([A-Za-z0-9]{6})$/;
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  let sequence = 0;
  let pending, badge, follow, closeTimer;

  function context() {
    return {
      documentId: location.pathname.match(/^\/document\/d\/([A-Za-z0-9_-]{10,256})(?:\/|$)/)?.[1],
      tabId: new URLSearchParams(location.search).get("tab"),
    };
  }

  function visible(element) {
    return element?.isConnected && element.checkVisibility({ checkVisibilityCSS: true });
  }

  function current(request) {
    const { documentId, tabId } = context();
    return request.id === sequence && Date.now() < request.deadlineAt && request.documentId === documentId &&
      (tabId === request.tabId || (!tabId && request.tabId === "t.0"));
  }

  function findBar() {
    for (const selector of [".kosaji-find", quick]) {
      const bar = document.querySelector(selector);
      const input = bar?.querySelector('input[type="text"]');
      if (visible(input) && !input.disabled && !input.readOnly) return { bar, input, spaces: selector === ".kosaji-find" };
    }
  }

  function requestFind() {
    const frame = document.querySelector("iframe.docs-texteventtarget-iframe");
    const target = frame?.contentDocument?.activeElement;
    if (!target || document.querySelector('[role="dialog"] [aria-modal="true"]')) return;
    const mac = /Mac/i.test(navigator.platform);
    target.dispatchEvent(new KeyboardEvent("keydown", {
      key: "f", code: "KeyF", keyCode: 70, which: 70, metaKey: mac, ctrlKey: !mac,
      bubbles: true, cancelable: true, composed: true,
    }));
  }

  function position(bar) {
    const counts = bar.textContent.match(/\d+/g);
    if (counts?.length !== 2) return;
    const [first, second] = counts.map(Number);
    return /件中/.test(bar.textContent) ? [second, first] : [first, second];
  }

  // Docs can leave the old count visible while it searches. Observe before
  // dispatch, including a re-render of identical counts for a different query.
  // Some versions leave an unchanged counter untouched, so keep the timeout.
  async function waitForCounter(bar, action, timeout) {
    const previous = position(bar);
    let observer, timer;
    try {
      await new Promise(resolve => {
        observer = new MutationObserver(records => {
          const next = position(bar);
          if (!next || next[0] === 0 || next[0] > next[1]) return;
          if (next[0] !== previous?.[0] || next[1] !== previous?.[1] ||
              records.some(record => record.target !== bar && position(record.target))) resolve();
        });
        observer.observe(bar, { childList: true, characterData: true, subtree: true });
        timer = setTimeout(resolve, timeout);
        action();
      });
    } finally {
      observer.disconnect();
      clearTimeout(timer);
    }
  }

  async function locate(request, initial) {
    await pause(0);
    if (!current(request)) return false;
    const ui = findBar() ?? initial;
    if (!ui || !visible(ui.input)) return false;
    pending = undefined;
    const { input, bar } = ui;
    input.value = request.needle;
    await waitForCounter(bar, () => input.dispatchEvent(new Event("input", { bubbles: true })), 200);
    let last, steps = 0;
    for (let i = 0; i < 40 && current(request); i++) {
      const active = findBar();
      if (!active || active.input.value !== request.needle) return false;
      const [at, count] = position(active.bar) ?? [];
      // The existing Kosaji bar matches NBSP and ordinary spaces together.
      // Docs' own literal bar can have a different number of earlier hits.
      const target = active.spaces ? request.spaceOccurrence : request.occurrence;
      if (at > 0 && at <= count && count >= target) {
        if (at === target) return true;
        if (last !== at) {
          const controls = active.bar.querySelectorAll("button");
          if (controls.length !== 4 || ++steps > count) return false;
          const next = controls[(target - at + count) % count <= count / 2 ? 1 : 0];
          last = at;
          if (!next.disabled) {
            await waitForCounter(active.bar, () => next.click(), 60);
            continue;
          }
        }
      }
      await pause(60);
    }
    return false;
  }

  async function jump(message) {
    const request = { ...message, id: ++sequence };
    pending = undefined;
    if (!current(request) || !request.needle?.trim() || request.needle.length > 160) return false;
    if (!findBar()) requestFind();
    for (let i = 0; i < 16 && current(request); i++) {
      const bar = findBar();
      if (bar) return locate(request, bar);
      await pause(50);
    }
    // Some Docs versions ignore the editor shortcut. The next user-opened
    // quick Find may complete this explicit jump for a short time.
    if (current(request)) {
      pending = request;
      setTimeout(() => { if (pending === request) pending = undefined; }, 12000);
    }
    return false;
  }

  chrome.runtime.onMessage.addListener((message, _sender, respond) => {
    if (message?.type === "kosaji.referenceTab") respond(context());
    if (message?.type === "kosaji.readSelection" && context().documentId === message.documentId) {
      const text = window.getSelection()?.toString() ?? "";
      respond({ text: text.length <= 12000 ? text : "" });
    }
    if (message?.type === "kosaji.referenceJump") {
      jump(message).then(found => respond({ found })).catch(() => respond({ found: false }));
      return true;
    }
  });
  document.addEventListener("focusin", event => {
    if (pending && event.isTrusted && event.target === findBar()?.input) {
      const request = pending;
      pending = undefined;
      void locate(request).catch(() => {});
    }
  }, true);

  function notify(fieldId, open) {
    chrome.runtime.sendMessage({ type: "kosaji.citationClicked", fieldId, documentId: context().documentId, open })
      .catch(() => {});
  }

  function clickedField(anchor) {
    const href = anchor?.getAttribute("href");
    if (!href || href.length > 4096) return;
    // Some link previews put the original destination inside Google's URL
    // wrapper. Decode one such wrapper locally without following the link.
    const match = /^https:\/\/(?:www\.)?google\.com\/url\?([^#]*)$/.exec(href);
    if (!match) return fieldUrl.exec(href)?.[1];
    const params = new URLSearchParams(match[1]);
    const urls = [...params.getAll("q"), ...params.getAll("url")];
    if (urls.length === 1) return fieldUrl.exec(urls[0])?.[1];
  }

  function clearBadge() {
    follow?.disconnect();
    clearTimeout(closeTimer);
    badge?.remove();
    badge = undefined;
  }

  function showCitation(anchor, fieldId) {
    follow?.disconnect();
    notify(fieldId, false);
    const rect = anchor.getBoundingClientRect();
    const control = document.createElement("button");
    control.className = "kosaji-reference-badge";
    control.type = "button";
    control.textContent = chrome.i18n.getMessage("panel_citation");
    control.style.left = Math.max(4, Math.min(rect.left, innerWidth - 205)) + "px";
    control.style.top = Math.max(4, Math.min(rect.bottom + 6, innerHeight - 45)) + "px";
    control.addEventListener("click", event => {
      if (event.isTrusted) notify(fieldId, true);
      clearBadge();
    });
    badge = control;
    document.body.append(control);
    closeTimer = setTimeout(clearBadge, 6000);
  }

  // In the canvas editor, the field link is often only exposed in the link
  // preview that appears immediately after the user clicks the citation.
  document.addEventListener("pointerdown", event => {
    if (!event.isTrusted || badge?.contains(event.target)) return;
    clearBadge();
    const link = event.target.closest?.("a[href]");
    const id = clickedField(link);
    if (id) return showCitation(link, id);
    if (!event.target.closest?.("#docs-editor,.kix-appview-editor,.kix-page")) return;
    follow = new MutationObserver(records => {
      for (const record of records) {
        for (const node of record.type === "attributes" ? [record.target] : record.addedNodes) {
          if (node.nodeType !== 1) continue;
          const anchor = node.matches("a[href]") ? node : node.querySelector('a[href*="zotero.org"]');
          const fieldId = clickedField(anchor);
          if (fieldId && visible(anchor)) return showCitation(anchor, fieldId);
        }
      }
    });
    follow.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["href"] });
    closeTimer = setTimeout(clearBadge, 900);
  }, true);
})();
