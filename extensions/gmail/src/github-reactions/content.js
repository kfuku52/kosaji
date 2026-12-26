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

  function valid(ui) {
    if (controls.get(ui.body) !== ui || !ui.root.isConnected || ui.body.nextElementSibling !== ui.root) return false;
    const current = source(ui.sender);
    return current?.body === ui.body && current.key === ui.key;
  }
  function draw(ui) {
    for (const [content, button] of ui.buttons) {
      const count = config.counts && ui.result?.counts[content];
      button.textContent = api.EMOJI[content] + (count ? " " + count : "");
      button.setAttribute("aria-pressed", String(!!ui.result?.mine.includes(content)));
      button.disabled = ui.pending;
    }
    ui.refresh.disabled = ui.pending;
  }
  async function request(ui, content) {
    if (ui.pending || !valid(ui)) return;
    const action = !content ? "list" : ui.result?.mine.includes(content) ? "remove" : "add";
    ui.pending = true;
    ui.waiting = false;
    ui.status.textContent = "…";
    draw(ui);
    let result;
    try {
      result = await chrome.runtime.sendMessage({
        channel: api.CHANNEL, accountId: config.account.id, action, target: ui.target, content
      });
    } catch { result = null; }
    ui.pending = false;
    if (!valid(ui)) {
      // Gmail may move the controls back into place on the next scan.
      ui.status.textContent = "";
      draw(ui);
      return;
    }
    if (result?.ok) ui.result = result;
    ui.status.textContent = result?.ok ? "" : t(api.errorKey(result?.error));
    draw(ui);
  }

  function create(info) {
    const root = document.createElement("div");
    root.className = "kosaji-github-reactions";
    root.lang = KosajiI18n.getUiLocale();
    const name = document.createElement("strong");
    name.textContent = "GitHub";
    name.title = "@" + config.account.login;
    root.append(name);
    const status = document.createElement("span");
    status.setAttribute("role", "status");
    const ui = { ...info, root, status, buttons: new Map(), pending: false, waiting: config.auto };
    function button(label, content) {
      const el = document.createElement("button");
      el.type = "button";
      el.title = label + " · @" + config.account.login;
      el.setAttribute("aria-label", label);
      el.addEventListener("click", event => {
        event.stopPropagation();
        event.preventDefault();
        if (event.isTrusted) void request(ui, content);
      });
      root.append(el);
      return el;
    }
    for (const content of Object.keys(api.EMOJI)) {
      ui.buttons.set(content, button(t(`github_${labels[content] || content}`), content));
    }
    ui.refresh = button(t("calendar_refresh"));
    ui.refresh.textContent = "↻";
    const link = document.createElement("a");
    link.href = api.link(info.target);
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = t("github_open") + " ↗";
    root.append(link, status);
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
        ui?.root.remove();
        ui = create(info);
        controls.set(body, ui);
      }
      if (body.nextElementSibling !== ui.root) body.after(ui.root);
    }
    for (const [body, ui] of controls) {
      if (!active.has(body)) { ui.root.remove(); controls.delete(body); }
    }
    loadNext();
  }
  function schedule() {
    if (!timer) timer = setTimeout(scan, 100);
  }
  function affectsMail(record) {
    const el = record.target;
    if (el.closest(".kosaji-github-reactions, .kosaji-draft-tools")) return false;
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
    for (const ui of controls.values()) ui.root.remove();
    controls.clear();
    config = api.settings(value);
    if (!config.enabled) return;
    observer.observe(document.body, {
      childList: true, subtree: true, attributes: true,
      attributeFilter: ["class", "style", "hidden", "aria-hidden", "inert", "email", "href", "data-message-id", "data-legacy-message-id", "contenteditable"]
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
