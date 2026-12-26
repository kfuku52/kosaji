(function () {
  "use strict";
  const api = KosajiGitHub, t = KosajiI18n.message;
  const SENDER = '.gD[email="notifications@github.com" i]';
  const MESSAGE = ".adn, [data-message-id], [data-legacy-message-id]";
  const EXCLUDED = '.gmail_quote, .gmail_extra, blockquote, [type="cite" i], [contenteditable]:not([contenteditable="false" i]), [hidden], [aria-hidden="true" i], [inert]';
  const controls = new Map();
  const labels = { "+1": "up", "-1": "down" };
  let config, timer, loading = 0;

  function parseLink(anchor) {
    try {
      let url = new URL(anchor.href);
      if (url.origin === "https://www.google.com" && url.pathname === "/url") {
        url = new URL(url.searchParams.get("q") || url.searchParams.get("url"));
      }
      if (url.origin !== "https://github.com" || url.username || url.password) return;
      const path = /^\/([^/]+)\/([^/]+)\/(issues|pull)\/(\d+)$/.exec(url.pathname);
      const hash = /^#issuecomment-(\d+)$/.exec(url.hash);
      if (!path || !hash) return;
      const target = api.target({ owner: path[1], repo: path[2], kind: path[3], number: path[4], comment: hash[1] });
      const label = (anchor.innerText ?? anchor.textContent).trim().toLowerCase().replace(/^\(|\)$/g, "");
      const header = label === `${target.owner}/${target.repo}#${target.number}`;
      const footer = label === "view it on github" || url.searchParams.get("email_source")?.startsWith("notifications");
      if (header || footer) return { target, header, footer };
    } catch { /* Ignore malformed and unsupported links. */ }
  }

  function messageOf(el) {
    return el.closest(".adn") || el.closest("[data-message-id], [data-legacy-message-id]");
  }

  // The author's comment can itself contain links to other comments. Match
  // the notification's repository label and footer, never just the first URL.
  function notification(body, message) {
    let header, footer;
    for (const anchor of body.querySelectorAll('a[href*="#issuecomment-"], a[href*="google.com/url" i]')) {
      if (messageOf(anchor) !== message || anchor.closest(EXCLUDED) ||
          anchor.checkVisibility?.({ checkVisibilityCSS: true, checkOpacity: true }) === false) continue;
      const parsed = parseLink(anchor);
      if (!parsed) continue;
      if (parsed.header) {
        if (header && api.link(header) !== api.link(parsed.target)) return;
        header = parsed.target;
      } else if (parsed.footer) {
        if (footer && api.link(footer) !== api.link(parsed.target)) return;
        footer = parsed.target;
      }
    }
    if (header && footer && api.link(header) === api.link(footer)) return header;
  }

  function source(sender) {
    if (!sender.isConnected || !sender.matches(SENDER) || sender.closest(".a3s, " + EXCLUDED)) return;
    if (sender.checkVisibility?.({ checkVisibilityCSS: true, checkOpacity: true }) === false) return;
    const message = messageOf(sender);
    let body;
    for (const candidate of message?.querySelectorAll(".a3s") ?? []) {
      if (messageOf(candidate) !== message || candidate.closest(EXCLUDED) || !candidate.getClientRects().length ||
          getComputedStyle(candidate).visibility === "hidden" ||
          candidate.checkVisibility?.({ checkVisibilityCSS: true, checkOpacity: true }) === false) continue;
      if (body) return;
      body = candidate;
    }
    if (!body) return;
    const target = notification(body, message);
    if (!target) return;
    const id = message.getAttribute("data-legacy-message-id") || message.getAttribute("data-message-id");
    return { sender, body, target, key: JSON.stringify([location.href, id, api.link(target)]) };
  }

  // Gmail may redraw individual controls while the message and bar survive.
  // Keep the rendered labels and elements paired with their original handlers.
  function intact(ui) {
    const children = ui.root.childNodes;
    return children.length === ui.parts.length && ui.parts.every(({ el, text, attrs }, i) =>
      children[i] === el && !el.children.length && el.textContent === text &&
      Object.entries(attrs).every(([key, value]) => el.getAttribute(key) === value));
  }
  function currentMessage(ui) {
    if (controls.get(ui.body) !== ui || !ui.root.isConnected || ui.body.nextElementSibling !== ui.root) return false;
    const current = source(ui.sender);
    return current?.body === ui.body && current.key === ui.key;
  }
  function valid(ui) {
    if (!currentMessage(ui)) return false;
    if (intact(ui)) return true;
    schedule();
    return false;
  }
  function discard(ui) {
    ui.root.remove();
    for (const { el } of ui.parts) if (el.isConnected) el.remove();
  }
  function draw(ui) {
    for (const part of ui.parts) {
      const { el, attrs, content } = part;
      if (content) {
        const count = config.counts && ui.result?.counts[content];
        part.text = api.EMOJI[content] + (count ? " " + count : "");
        attrs["aria-pressed"] = String(!!ui.result?.mine.includes(content));
      }
      if (attrs.type === "button") el.disabled = ui.pending;
      if (el.children.length || el.textContent !== part.text) el.textContent = part.text;
      for (const [key, value] of Object.entries(attrs)) {
        if (el.getAttribute(key) !== value) el.setAttribute(key, value);
      }
    }
  }
  async function request(ui, content) {
    if (ui.pending || !valid(ui)) return;
    const action = !content ? "list" : ui.result?.mine.includes(content) ? "remove" : "add";
    ui.pending = true;
    ui.waiting = false;
    ui.status.text = "…";
    draw(ui);
    // Allow the worker's three 15 s checks and 45 s helper deadline. A lost
    // reply must not hold the bar or an automatic loading slot indefinitely.
    let result, timeout;
    try {
      const limit = new Promise(resolve => {
        timeout = setTimeout(() => resolve({ ok: false, error: "timeout" }), 95000);
      });
      result = await Promise.race([chrome.runtime.sendMessage({
        channel: api.CHANNEL, accountId: config.account.id, action, target: ui.target, content
      }), limit]);
    } catch { result = null; }
    finally { clearTimeout(timeout); }
    ui.pending = false;
    if (!currentMessage(ui)) {
      // Gmail may move the controls back into place on the next scan.
      ui.status.text = "";
      draw(ui);
      return;
    }
    if (result?.ok) ui.result = result;
    const error = content && result?.error === "timeout" ? "unavailable" : result?.error;
    ui.status.text = result?.ok ? "" : t(api.errorKey(error));
    draw(ui);
  }

  function create(info) {
    const root = document.createElement("div");
    root.className = "kosaji-github-reactions";
    root.lang = KosajiI18n.getUiLocale();
    root.setAttribute("translate", "no");
    const ui = { ...info, root, parts: [], pending: false, waiting: config.auto };
    function part(tag, text, attrs, content) {
      const item = { el: document.createElement(tag), text, attrs, content };
      ui.parts.push(item);
      root.append(item.el);
      return item;
    }
    part("strong", "GitHub", { title: "@" + config.account.login });
    function button(label, content) {
      const { el } = part("button", "↻", {
        type: "button", title: label + " · @" + config.account.login, "aria-label": label
      }, content);
      el.addEventListener("click", event => {
        event.stopPropagation();
        event.preventDefault();
        if (event.isTrusted) void request(ui, content);
      });
    }
    for (const content of Object.keys(api.EMOJI)) {
      button(t(`github_${labels[content] || content}`), content);
    }
    button(t("calendar_refresh"));
    const link = part("a", t("github_open") + " ↗", {
      href: api.link(info.target), target: "_blank", rel: "noopener noreferrer"
    });
    function guard(event) {
      if (event.isTrusted && valid(ui)) return;
      event.preventDefault();
      event.stopPropagation();
    }
    link.el.addEventListener("click", guard);
    link.el.addEventListener("auxclick", guard);
    ui.status = part("span", "", { role: "status" });
    draw(ui);
    return ui;
  }

  // Bound automatic helper launches even when a user expands a whole thread.
  function loadNext() {
    for (const ui of controls.values()) {
      if (loading >= 2) break;
      if (!ui.waiting) continue;
      ui.waiting = false;
      loading++;
      request(ui).finally(() => { loading--; loadNext(); });
    }
  }
  function scan() {
    timer = null;
    const active = new Set();
    for (const sender of document.querySelectorAll(SENDER)) {
      const info = source(sender);
      if (!info) continue;
      const { body, key } = info;
      // Duplicate sender labels must not replace each other's controls and
      // trigger another automatic lookup on every mutation.
      if (active.has(body)) continue;
      active.add(body);
      let ui = controls.get(body);
      if (!ui || ui.key !== key || ui.sender !== sender) {
        if (ui) discard(ui);
        ui = create(info);
        controls.set(body, ui);
      } else if (!intact(ui)) {
        ui.root.replaceChildren(...ui.parts.map(part => part.el));
        draw(ui);
      }
      if (body.nextElementSibling !== ui.root) body.after(ui.root);
    }
    for (const [body, ui] of controls) {
      if (!active.has(body)) { discard(ui); controls.delete(body); }
    }
    loadNext();
  }
  function schedule() {
    if (!timer) timer = setTimeout(scan, 100);
  }
  function affectsMail(record) {
    const el = record.target;
    const own = el.closest(".kosaji-github-reactions, .kosaji-draft-tools");
    if (own) {
      for (const ui of controls.values()) if (ui.root === own) return !intact(ui);
      return false;
    }
    if (el.closest(MESSAGE)) return true;
    // Gmail changes toolbar, sidebar and compose state frequently. Outside
    // message containers only a changed ancestor or moved message matters.
    if (record.type === "attributes") return !!el.querySelector(SENDER);
    for (const nodes of [record.addedNodes, record.removedNodes]) {
      for (const node of nodes) {
        if (node.nodeType === 1 && (node.matches(SENDER) || node.querySelector(SENDER))) return true;
      }
    }
    return false;
  }
  const observer = new MutationObserver(records => {
    if (!timer && records.some(affectsMail)) schedule();
  });
  function configure(value) {
    observer.disconnect();
    clearTimeout(timer);
    timer = null;
    for (const ui of controls.values()) discard(ui);
    controls.clear();
    config = api.settings(value);
    if (!config.enabled) return;
    observer.observe(document.body, {
      childList: true, subtree: true, attributes: true,
      attributeFilter: ["class", "style", "hidden", "aria-hidden", "inert", "email", "href", "data-message-id", "data-legacy-message-id",
        "contenteditable", "aria-label", "aria-pressed", "title", "target", "rel", "type", "role"]
    });
    schedule();
  }
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes[api.KEY]) configure(changes[api.KEY].newValue);
  });
  chrome.storage.local.get(api.KEY).then(values => {
    if (!config) configure(values[api.KEY]);
  }).catch(() => { /* Unavailable settings leave reactions off. */ });
})();
