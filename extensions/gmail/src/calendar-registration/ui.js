(function () {
  "use strict";
  if (globalThis.__KosajiCalendarUI) return;
  globalThis.__KosajiCalendarUI = true;
  const api = KosajiCalendar, options = location.protocol === "chrome-extension:";
  const panel = options ? null : document.createElement("details");
  // Only the extension settings page owns the whole document.
  const panelControls = new Map();
  const get = id => options ? document.getElementById(`calendar-${id}`) : panelControls.get(id);
  const { message: t, getUiLocale } = KosajiI18n;
  const locale = getUiLocale();
  const panelHiddenKey = "kosajiCalendarPanelHidden";

  function reason(code) {
    return t(Object.hasOwn(api.REASONS, code) ? `calendar_reason_${code}` : "calendar_reason_unknown");
  }

  function bindPanelVisibility(control, panel) {
    let hidden;
    const status = panel ? null : get("panel-visibility-status");
    control.disabled = true;

    function apply(value) {
      if (hidden === undefined) control.disabled = false;
      hidden = value === true;
      if (panel) {
        if (hidden) panel.open = false;
        panel.hidden = hidden;
      } else {
        control.checked = !hidden;
      }
    }

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === "local" && changes[panelHiddenKey]) apply(changes[panelHiddenKey].newValue);
    });
    chrome.storage.local.get(panelHiddenKey, values => {
      const error = chrome.runtime.lastError;
      if (hidden === undefined) apply(!error && values?.[panelHiddenKey]);
    });

    control.addEventListener(panel ? "click" : "change", event => {
      if (panel) event.preventDefault();
      if (!event.isTrusted || control.disabled) return;
      control.disabled = true;
      chrome.storage.local.set({ [panelHiddenKey]: panel ? true : !control.checked }, () => {
        const error = chrome.runtime.lastError;
        control.disabled = false;
        const message = error ? t("calendar_could_not_save_the_panel_visibility") : "";
        if (status) {
          if (error) control.checked = !hidden;
          status.textContent = message;
        } else if (error) {
          control.title = message;
        }
      });
    });
  }

  function enablePanelDragging(panel, summary) {
    const key = "kosajiCalendarPanelPosition";
    let position, drag, draggedPointer;

    function place(point) {
      if (!point) {
        panel.style.removeProperty("inset");
        panel.style.removeProperty("transform");
        return;
      }
      const { clientWidth, clientHeight } = document.documentElement;
      const { width, height } = panel.getBoundingClientRect();
      const x = Math.max(0, Math.min(point.x, clientWidth - width));
      const y = Math.max(0, Math.min(point.y, clientHeight - height));
      // Anchor once and translate the panel without laying it out on each move.
      const inset = "0px auto auto 0px";
      if (panel.style.inset !== inset) panel.style.inset = inset;
      const translation = `translate(${x}px, ${y}px)`;
      if (panel.style.transform !== translation) panel.style.transform = translation;
      return { x, y };
    }

    function pointForPointer(event) {
      const dx = event.clientX - drag.startX, dy = event.clientY - drag.startY;
      if (!drag.point && Math.hypot(dx, dy) < 5) return;
      return { x: drag.left + dx, y: drag.top + dy };
    }

    const reposition = () => place(drag?.point ?? position);
    new ResizeObserver(reposition).observe(panel);
    window.addEventListener("resize", reposition);
    chrome.storage.local.get(key, values => {
      if (chrome.runtime.lastError || position) return;
      const saved = values[key];
      if (Number.isFinite(saved?.x) && Number.isFinite(saved?.y)) {
        position = saved;
        if (!drag) reposition();
      }
    });

    summary.addEventListener("pointerdown", event => {
      if (!event.isTrusted || !event.isPrimary || event.button !== 0 || drag) return;
      const { left, top } = panel.getBoundingClientRect();
      draggedPointer = undefined;
      drag = { id: event.pointerId, startX: event.clientX, startY: event.clientY, left, top };
      summary.setPointerCapture(event.pointerId);
    });
    summary.addEventListener("pointermove", event => {
      if (!event.isTrusted || event.pointerId !== drag?.id) return;
      const point = pointForPointer(event);
      if (!point) return;
      drag.point = point;
      reposition();
    });
    summary.addEventListener("pointerup", event => {
      if (!event.isTrusted || event.pointerId !== drag?.id) return;
      const point = pointForPointer(event);
      drag = undefined;
      if (!point) { reposition(); return; }
      draggedPointer = event.pointerId;
      position = place(point);
      chrome.storage.local.set({ [key]: position }, () => { const ignored = chrome.runtime.lastError; });
    });
    const cancel = event => {
      if (!event.isTrusted || event.pointerId !== drag?.id) return;
      drag = undefined;
      reposition();
    };
    summary.addEventListener("pointercancel", cancel);
    summary.addEventListener("lostpointercapture", cancel);
    summary.addEventListener("click", event => {
      if (!event.isTrusted || draggedPointer === undefined || event.pointerId !== draggedPointer) return;
      draggedPointer = undefined;
      event.preventDefault();
    });
  }
  if (panel) {
    panel.id = "kosaji-calendar-panel";
    panel.hidden = true;
    panel.lang = locale;
    const summary = document.createElement("summary"); summary.textContent = t("calendar_panel_title"); summary.title = t("calendar_panel_drag"); panel.append(summary);
    const close = document.createElement("button");
    close.id = "calendar-hide-panel";
    close.type = "button";
    close.textContent = "×";
    close.setAttribute("aria-label", t("calendar_panel_hide"));
    close.title = t("calendar_panel_hide_hint");
    close.addEventListener("pointerdown", event => event.stopPropagation());
    summary.append(close);
    function addControl(tag, id) {
      const control = document.createElement(tag);
      control.id = `calendar-${id}`;
      panelControls.set(id, control);
      panel.append(control);
      return control;
    }
    const status = addControl("p", "status");
    status.setAttribute("role", "status");
    status.textContent = t("calendar_calendar_registration_for_email_labeled_calendar");
    for (const [id, label] of [["run", t("calendar_run")], ["preview", t("calendar_preview")], ["refresh", t("calendar_refresh")], ["settings", t("calendar_settings")]]) {
      const button = addControl("button", id);
      button.type = "button";
      button.textContent = label;
    }
    addControl("ul", "requests");
    document.body.append(panel);
    enablePanelDragging(panel, summary);
    panel.addEventListener("toggle", () => {
      if (!panel.hidden && panel.open) send("status", {}, false);
      else clearConversation();
    });
    bindPanelVisibility(close, panel);
    get("settings").addEventListener("click", event => {
      if (!event.isTrusted) return;
      const failed = () => { status.textContent = t("popup_could_not_open_options"); };
      try {
        chrome.runtime.sendMessage({ channel: "kosaji-calendar-settings" }, result => {
          if (chrome.runtime.lastError || !result?.ok) failed();
        });
      } catch { failed(); }
    });
  }
  let revision = 0, latestRevision = 0, dirty = false, editVersion = 0, actionVersion = 0, statusVersion = 0;
  const commands = (options
    ? ["run", "preview", "save", "reload", "connect", "connect-calendar", "check", "disconnect"]
    : ["run", "preview"]).map(get);
  let actionPending = false;
  let settingsConflict = false;
  function showConflict(conflict) {
    if (conflict && settingsConflict) return;
    settingsConflict = conflict;
    get("conflict").textContent = conflict ? t("calendar_edits_conflict") : "";
    get("reload").hidden = !conflict;
    get("save").disabled = conflict || actionPending;
  }
  function setActionPending(pending) {
    actionPending = pending;
    for (const button of commands) button.disabled = pending;
    if (options && settingsConflict) get("save").disabled = true;
  }
  const output = get("status"), form = get("form");
  let activeAccount, activeThread;
  function currentAccount() {
    const account = globalThis.KosajiGmailAccountContext?.detectCurrentGmailAccount(document, location);
    return account?.status === "found" && api.email(account.email) ? account.email.toLowerCase() : null;
  }
  function invalidateStatus() {
    actionVersion++;
    statusVersion++;
    get("refresh").disabled = false;
    return actionVersion;
  }
  function clearConversation() {
    // A pending helper operation may finish, but its reply belongs to the old view.
    invalidateStatus();
    activeAccount = activeThread = null;
    get("requests").replaceChildren();
    output.textContent = "";
  }
  function currentThread() {
    const ids = new Set();
    for (const heading of document.querySelectorAll("h2[data-legacy-thread-id]")) {
      if (heading.closest('.a3s, .gmail_quote, .gmail_extra, blockquote, [type="cite"], [contenteditable], [role=textbox], [hidden], [aria-hidden="true" i], [inert]')) continue;
      if (!heading.getClientRects().length || heading.checkVisibility?.({ checkVisibilityCSS: true, checkOpacity: true }) === false) continue;
      const id = heading.getAttribute("data-legacy-thread-id");
      if (!/^[a-f0-9]{1,32}$/i.test(id || "")) return null;
      ids.add(id.toLowerCase());
    }
    return ids.size === 1 ? [...ids][0] : null;
  }
  function eventTime(event, formatters) {
    const { allDay, start, end, timezone } = event;
    const zone = allDay ? "UTC" : timezone;
    const key = allDay ? "allDay" : zone;
    let formatter = formatters.get(key);
    if (!formatter) {
      formatter = new Intl.DateTimeFormat(locale, {
        timeZone: zone,
        year: "numeric",
        month: "numeric",
        day: "numeric",
        ...(!allDay ? { hour: "2-digit", minute: "2-digit", hourCycle: "h23" } : {})
      });
      formatters.set(key, formatter);
    }
    const formattedStart = formatter.format(new Date(start));
    if (!allDay) return t("calendar_timed_event", formattedStart, formatter.format(new Date(end)), timezone);
    const lastDay = new Date(Date.parse(end) - 86400000).toISOString().slice(0, 10);
    const formattedEnd = lastDay === start ? "" : t("calendar_all_day_range_end", formatter.format(new Date(lastDay)));
    return t("calendar_all_day", formattedStart, formattedEnd);
  }

  function showEvents(item, li, formatters) {
    if (item.events?.length) {
      const events = document.createElement("ul"); events.className = "calendar-event-list";
      for (const event of item.events) {
        const row = document.createElement("li"), title = document.createElement("strong"), time = document.createElement("div"), link = document.createElement("a");
        title.textContent = event.title || t("calendar_untitled_event"); time.textContent = eventTime(event, formatters);
        row.append(title, time);
        if (event.location) { const location = document.createElement("div"); location.textContent = t("calendar_location", event.location); row.append(location); }
        link.textContent = t("calendar_open_in_calendar"); link.href = event.url; link.target = "_blank"; link.rel = "noopener noreferrer"; row.append(link); events.append(row);
      }
      li.append(events);
    }
    if (item.eventsError || item.eventsOmitted) {
      const note = document.createElement("div"); note.className = "calendar-event-note";
      note.textContent = item.eventsError ? t("calendar_could_not_load_event_details", reason(item.eventsError)) : t("calendar_details_for_more_events_are_omitted", item.eventsOmitted);
      li.append(note);
    }
  }
  function render(value) {
    const config = value.settings;
    let statusFormat;
    const format = timestamp => {
      if (!timestamp) return t("calendar_never");
      statusFormat ??= new Intl.DateTimeFormat(locale, {
        timeZone: config.timezone, year: "numeric", month: "numeric", day: "numeric",
        hour: "numeric", minute: "numeric", second: "numeric"
      });
      return statusFormat.format(new Date(timestamp));
    };
    output.textContent = t("calendar_last_check_last_success", config.account || t("calendar_not_set"), config.calendarId || t("calendar_not_set"), config.enabled ? t("calendar_enabled") : t("calendar_disabled"), value.running ? t("calendar_running") : t("calendar_idle"), format(value.lastAttempt), format(value.lastSuccess), value.error ? "\n" + reason(value.error) : "", value.run?.error ? "\n" + reason(value.run.error) : "");
    if (value.run && value.run.totalResults > value.run.results.length) output.textContent += t("calendar_showing_the_first_of_results_refresh", value.run.totalResults, value.run.results.length);
    if (options && !dirty && !settingsConflict) {
      revision = value.revision;
      for (const key of Object.keys(api.DEFAULTS)) { const field = get(key); if (key === "enabled") field.checked = config[key]; else field.value = key === "calendarAccount" ? config.calendarAccount || config.account : config[key]; }
    }
    const list = get("requests"), thread = options ? null : currentThread(); list.replaceChildren();
    const eventFormatters = new Map();
    const items = value.run?.preview ? value.run.results : [...(value.requests || [])];
    if (!value.run?.preview) for (const result of value.run?.results || []) if (result.reason && !items.some(item => item.threadId === result.threadId)) items.push(result);
    for (const item of items) {
      if (!options && item.threadId !== thread) continue;
      const li = document.createElement("li"), link = document.createElement("a"); link.textContent = t("calendar_open_original_email");
      if (!/^[a-zA-Z0-9_-]{1,200}$/.test(item.threadId)) continue;
      link.href = `https://mail.google.com/mail/?authuser=${encodeURIComponent(config.account)}#all/${item.threadId}`; link.target = "_blank"; link.rel = "noopener noreferrer";
      const pending = item.state === "label_pending" && item.reason !== "label_pending" ? reason("label_pending") + " " : "";
      const count = ["not_requested", "already_registered"].includes(item.reason) ? "" : t("calendar_events", item.count || 0);
      li.textContent = `${pending}${item.reason ? reason(item.reason) : item.state === "done" || item.done ? t("calendar_registered") : item.state === "label_pending" ? reason("label_pending") : t("calendar_checked_and_awaiting_registration")}${count} `; li.append(link); showEvents(item, li, eventFormatters); list.append(li);
    }
    if (!options && !list.children.length) { const empty = document.createElement("li"); empty.textContent = t("calendar_no_thread_records"); list.append(empty); }
  }
  function send(action, fields = {}, requestPermission = true) {
    const isStatus = action === "status";
    if (!isStatus && actionPending) return;
    // Reload uses a read-only status request, but it owns the form until
    // completion. A periodic status refresh never discards drafts.
    const reload = action === "reload";
    const request = { version: 1, type: "calendar", id: crypto.randomUUID(), action: reload ? "status" : action, ...fields };
    if (!options) {
      request.expectedAccount = currentAccount();
      request.threadId = currentThread();
      if (request.expectedAccount !== activeAccount || request.threadId !== activeThread) {
        clearConversation();
        activeAccount = request.expectedAccount;
        activeThread = request.threadId;
      }
      if (!activeAccount || !activeThread) {
        output.textContent = t(activeAccount ? "calendar_open_the_email_whose_calendar_events" : "calendar_kosaji_could_not_identify_the_gmail");
        return;
      }
    }
    const startedEditVersion = editVersion;
    const startedAction = isStatus ? actionVersion : invalidateStatus();
    const startedStatus = isStatus ? ++statusVersion : 0;
    // The helper accepts one operation at a time. Keep status reads available during it.
    if (isStatus) get("refresh").disabled = true;
    else setActionPending(true);
    if (action === "connect") get("clientSecret").value = "";
    const current = () => startedAction === actionVersion && (!isStatus || startedStatus === statusVersion)
      && (options || currentThread() === request.threadId);
    let timer, deadline, settled = false, dispatched = false;
    const timeout = () => finish({ ok: false, error: "timeout" });
    const arm = ms => {
      clearTimeout(timer);
      deadline = Date.now() + ms;
      timer = setTimeout(timeout, ms);
    };
    const finish = result => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (Date.now() >= deadline) result = { ok: false, error: "timeout" };
      if (!isStatus) setActionPending(false);
      else if (startedStatus === statusVersion) get("refresh").disabled = false;
      if (!current()) return;
      if (!isStatus) invalidateStatus();
      if (!result?.ok) {
        const conflict = action === "save" && result?.error === "settings_conflict";
        if (conflict) {
          latestRevision = Math.max(latestRevision, revision + 1);
          showConflict(true);
        }
        get("requests").replaceChildren();
        output.textContent = conflict ? "" : reason(result?.error || "helper_unavailable");
        return;
      }
      if (result.calendar?.protocol !== 1) {
        output.textContent = reason("helper_update_required");
        return;
      }
      if (!options && (currentAccount() !== request.expectedAccount || result.calendar.settings?.account !== request.expectedAccount)) {
        get("requests").replaceChildren();
        output.textContent = reason("account_mismatch");
        return;
      }
      if (options) {
        if (result.calendar.revision < latestRevision) {
          output.textContent = settingsConflict ? "" : reason("settings_conflict");
          return;
        }
        latestRevision = result.calendar.revision;
        if (action === "save" || (reload && startedEditVersion === editVersion)) {
          revision = latestRevision;
          dirty = startedEditVersion !== editVersion;
          showConflict(false);
        } else if (dirty && latestRevision > revision) {
          showConflict(true);
        }
      }
      render(result.calendar);
    };
    const invoke = granted => {
      const error = chrome.runtime.lastError;
      if (settled || dispatched) return;
      if (options && Date.now() >= deadline) { timeout(); return; }
      if (error || granted !== true || !current()) { finish(null); return; }
      dispatched = true;
      // Allow the bridge its 15-second setup and full native operation window,
      // then release the UI if Chrome lost the response. Never replay a write.
      arm(["run", "preview", "connect"].includes(action) ? 680000 : 65000);
      output.textContent = action === "connect" ? t("calendar_allow_the_google_connection_in_your") : t("calendar_checking_calendar_registration_on_your_mac");
      try {
        chrome.runtime.sendMessage({ channel: "kosaji-calendar", request }, result => finish(chrome.runtime.lastError ? null : result));
      } catch { finish(null); }
    };
    if (!options) invoke(true);
    else {
      arm(requestPermission ? 600000 : 15000);
      try {
        (requestPermission ? chrome.permissions.request : chrome.permissions.contains)({ permissions: ["nativeMessaging"] }, invoke);
      } catch { finish(null); }
    }
  }
  if (panel) {
    const changed = () => {
      if (panel.hidden || !panel.open) return;
      if (currentThread() !== activeThread || currentAccount() !== activeAccount) send("status", {}, false);
    };
    new MutationObserver(records => {
      if (records.some(record => record.type !== "attributes" || record.target !== panel)) changed();
    }).observe(document.body, {
      subtree: true, childList: true, attributes: true,
      attributeFilter: ["data-legacy-thread-id", "hidden", "aria-hidden", "style", "class", "inert", "contenteditable",
        "role", "type", "aria-label", "title", "href", "data-email", "data-ogsr-up"]
    });
    window.addEventListener("hashchange", changed);
  }
  for (const [id, action] of [["refresh", "status"], ["run", "run"], ["preview", "preview"]]) get(id).addEventListener("click", event => { if (event.isTrusted) send(action); });
  if (options) {
    bindPanelVisibility(get("show-panel"));
    showConflict(false);
    get("reload").addEventListener("click", event => {
      if (event.isTrusted && settingsConflict) send("reload");
    });
    form.addEventListener("input", () => { dirty = true; editVersion++; });
    form.addEventListener("submit", event => {
      event.preventDefault(); if (!event.isTrusted || settingsConflict) return;
      const settings = Object.fromEntries(Object.keys(api.DEFAULTS).map(k => [k, k === "enabled" ? get(k).checked : k === "intervalMinutes" ? Number(get(k).value) : get(k).value.trim()]));
      try { api.settings(settings); send("save", { settings, revision, ai: { provider: "codex", model: "", effort: "" } }); }
      catch { output.textContent = reason("invalid_request"); }
    });
    for (const [id, role] of [["connect", "gmail"], ["connect-calendar", "calendar"]]) get(id).addEventListener("click", event => { if (event.isTrusted) send("connect", { role, clientId: get("clientId").value.trim(), clientSecret: get("clientSecret").value.trim() }); });
    get("check").addEventListener("click", event => { if (event.isTrusted) send("check"); });
    get("disconnect").addEventListener("click", event => { if (event.isTrusted) send("disconnect"); });
    send("status", {}, false);
  }
  setInterval(() => {
    // Helper status reads can take longer than one polling interval.
    if (document.visibilityState === "visible" && !get("refresh").disabled && (options || (panel.open && !panel.hidden))) {
      send("status", {}, false);
    }
  }, 20000);
})();
