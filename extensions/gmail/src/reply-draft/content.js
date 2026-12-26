(function () {
  "use strict";
  const api = globalThis.KosajiReplyDraft;
  const { message: t, getUiLocale } = KosajiI18n;
  const locale = getUiLocale();
  function sentences(...parts) {
    return parts.filter(Boolean).map(part => part.trim()).join(/^(ja|zh)(-|_|$)/i.test(locale) ? "" : " ");
  }
  const BODY = ".a3s";
  // Some inline bodies have a localized label and no g_editable or editable
  // marker. Require both a multiline textbox and Gmail's compose structure.
  const MULTILINE = 'div[contenteditable="true"][role="textbox"][aria-multiline="true"]';
  const EDITOR = `${globalThis.KosajiGmailComposeBodySelector}, .M9 ${MULTILINE}, .aoP ${MULTILINE}, [gh="cm"] ${MULTILINE}`;
  const EXCLUDED_EDITOR_CONTEXT = `${BODY}, .kosaji-draft-tools, [name="to"], [name="cc"], [name="bcc"], [name="subjectbox"], [role="combobox"]`;
  const EXPAND_ALL = /^(?:expand all|alle (?:maximieren|ausklappen|erweitern)|expandir tod[oa]s?|développer tout|tout développer|espandi tutto|모두 펼치기|모두 펼치기\s*버튼|alles (?:uitvouwen|uitklappen)|развернуть вс[её]|展开全部|全部展开|展開全部|全部展開|すべて展開|すべてのメールを展開|すべて開く)$/iu;
  const REPLY_ALL = /^(?:reply(?: to)? all|全員(?:に|へ)返信)(?:$|\s|：|:)|^(?:allen antworten|responder a todos|répondre à tous|rispondi a tutti|allen beantwoorden|ответить всем|전체\s?답장|回复全部|全部回复|全部回覆|回覆所有人)$/iu;
  const REPLY = /^(?:返信|reply)(?:$|\s+(?:to\b|へ)|：|:)|^(?:antworten|responder|répondre|rispondi|beantwoorden|ответить|답장|回复|回覆)$/iu;
  const SIGNATURE = '.gmail_signature, [data-smartmail="gmail_signature"]';
  const QUOTE = '.gmail_quote, .gmail_extra, [type="cite"]';
  // Gmail can render the signature separator outside the signature element.
  const REPLY_FOOTER = `${SIGNATURE}, .gmail_signature_prefix, ${QUOTE}`;
  // An unmarked blockquote may be authored text. Still keep it out of Polish.
  const PROTECTED_REPLY = `${REPLY_FOOTER}, blockquote, [contenteditable="false"], [hidden], [aria-hidden="true"]`;
  const MAIL_CONTEXT = '.a3s, .adn, [data-message-id], [data-legacy-message-id], .adx, h2.hP';
  const ACCOUNT_CONTEXT = 'a[href*="accounts.google.com"], [data-ogsr-up]';
  let config = api.settings(), loaded = false, operation = null, scanTimer;
  const controls = new Map();
  const deferredReplies = new Map();
  const polishPreviews = new Map();
  const polishEditorViews = new WeakMap();
  const editorRevisions = new WeakMap(), composingEditors = new WeakSet();
  let polishTarget, polishRefreshTimer;
  let listFormat;
  function formatList(values) {
    listFormat ??= new Intl.ListFormat(locale, { type: "conjunction" });
    return listFormat.format(values);
  }
  const MAX_DEFERRED_REPLIES = 10;
  const backgroundProgress = t("reply_draft_drafting_reply_you_can_open_another");
  const errors = {
    extension_reloaded: "reply_draft_error_extension_reloaded",
    background_unavailable: "reply_draft_error_background_unavailable",
    native_permission_missing: "reply_draft_error_native_permission_missing",
    native_api_unavailable: "reply_draft_error_native_api_unavailable",
    permission_check_failed: "reply_draft_error_permission_check_failed",
    host_not_found: "reply_draft_error_host_not_found",
    host_forbidden: "reply_draft_error_host_forbidden",
    host_start_failed: "reply_draft_error_host_start_failed",
    host_exited: "reply_draft_error_host_exited",
    host_io_error: "reply_draft_error_host_io_error",
    host_unavailable: "reply_draft_error_host_unavailable",
    cli_missing: "reply_draft_error_cli_missing",
    not_authenticated: "reply_draft_error_not_authenticated",
    cli_failed: "reply_draft_error_cli_failed",
    zoom_auth_required: "reply_draft_error_zoom_auth_required",
    zoom_access_denied: "reply_draft_error_zoom_access_denied",
    zoom_api_rejected: "reply_draft_error_zoom_api_rejected",
    zoom_unavailable: "reply_draft_error_zoom_unavailable",
    zoom_invalid_plan: "reply_draft_error_zoom_invalid_plan",
    zoom_creation_uncertain: "reply_draft_error_zoom_creation_uncertain",
    zoom_meeting_changed: "reply_draft_error_zoom_meeting_changed",
    zoom_storage_failed: "reply_draft_error_zoom_storage_failed",
    zoom_busy: "reply_draft_error_zoom_busy",
    model_unavailable: "reply_draft_error_model_unavailable",
    helper_update_required: "reply_draft_error_helper_update_required",
    gmail_cli_missing: "reply_draft_error_gmail_cli_missing",
    gmail_auth_required: "reply_draft_error_gmail_auth_required",
    gmail_access_denied: "reply_draft_error_gmail_access_denied",
    gmail_unavailable: "reply_draft_error_gmail_unavailable",
    gmail_account_unknown: "reply_draft_error_gmail_account_unknown",
    gmail_account_mismatch: "reply_draft_error_gmail_account_mismatch",
    attachment_not_found: "reply_draft_error_attachment_not_found",
    attachment_missing: "reply_draft_error_attachment_missing",
    attachment_changed: "reply_draft_error_attachment_changed",
    attachment_too_large: "reply_draft_error_attachment_too_large",
    attachment_already_present: "reply_draft_error_attachment_already_present",
    attachment_editor_changed: "reply_draft_error_attachment_editor_changed",
    attachment_upload_failed: "reply_draft_error_attachment_upload_failed",
    cancelled: "reply_draft_error_cancelled",
    invalid_output: "reply_draft_error_invalid_output",
    timeout: "reply_draft_error_timeout",
    too_large: "reply_draft_error_too_large",
    polish_too_large: "reply_draft_error_polish_too_large",
    instructions_too_large: "reply_draft_error_instructions_too_large",
    history_incomplete: "reply_draft_error_history_incomplete",
    settings_changed: "reply_draft_error_settings_changed",
    busy: "reply_draft_error_busy",
    another_draft_open: "reply_draft_another_draft_is_open_close_it",
    reply_button_missing: "reply_draft_could_not_find_the_reply_button",
    editor_not_open: "reply_draft_the_reply_editor_did_not_open",
    polish_reply_unknown: "reply_draft_could_not_identify_the_reply_to",
    polish_composing: "reply_draft_finish_typing_before_polishing",
    polish_empty: "reply_draft_enter_some_text_in_the_reply",
    attachment_selection_empty: "reply_draft_select_the_files_to_attach_update",
    reply_editor_not_empty: "reply_draft_the_reply_editor_already_contains_text"
  };
  // Retain the localized notice even after a reload invalidates Chrome APIs in this tab.
  const extensionReloaded = t(errors.extension_reloaded);
  const draftError = code => Object.hasOwn(errors, code) ? t(errors[code]) : "";
  function visible(el) { return el?.isConnected && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden"; }
  function headings(scope) {
    return [...scope.querySelectorAll("h2.hP")].filter(el => visible(el) && !el.closest(BODY) && !el.closest('[contenteditable="true"]'));
  }
  function threadContext(message) {
    // Gmail keeps earlier threads in hidden DOM caches after navigation.
    for (let scope = message?.parentElement; scope && scope !== document.body; scope = scope.parentElement) {
      const found = headings(scope);
      if (found.length === 1) return { scope, heading: found[0] };
      if (found.length > 1) return null;
    }
    return null;
  }
  function subjectIn(thread) { return thread?.heading.textContent.slice(0, 1000) || ""; }
  function editors() {
    // All Gmail body selectors require an editable div. Limit the full match
    // to fresh candidates even when Gmail changes an editor between checks.
    return [...document.querySelectorAll('div[contenteditable="true"]')]
      .filter(editor => editor.matches(EDITOR) && visible(editor) && !editor.closest(EXCLUDED_EDITOR_CONTEXT) &&
        !editor.parentElement.closest('[contenteditable="true"]'));
  }
  function hasDraftText(text) { return !!text.replace(/\p{Default_Ignorable_Code_Point}/gu, "").trim(); }
  function isGmailAttribution(node) {
    // Expanded history can put a separate attribution before the quoted block.
    // The class alone is insufficient: edits can inherit it from Gmail.
    if (!node.matches("div.gmail_attr") || !node.nextElementSibling?.matches('blockquote.gmail_quote, blockquote[type="cite"]')) return false;
    for (const child of node.children) {
      if (child.matches('a[href^="mailto:"]') || child.tagName === "BR" && child === node.lastChild) continue;
      return false;
    }
    const line = node.textContent.replace(/\p{Default_Ignorable_Code_Point}/gu, "").trim();
    return /^\d{4}[年/.-]\d{1,2}[月/.-]\d{1,2}[^<>\r\n]*<[^<>\s@]+@[^<>\s@]+>[:：]$/u.test(line);
  }
  function isGmailWritingHint(node) {
    // The inline markup is inferred. Require a separate slash key and the exact noneditable hint.
    if (!node.matches('span[contenteditable="false"]') || node.childNodes.length !== 2) return false;
    const [key, label] = node.childNodes;
    return key.matches?.("span, kbd") && !key.hasAttribute("contenteditable") && !key.children.length &&
      key.textContent === "/" && label.nodeType === 3 && label.data === " を押して文書作成サポートを利用する" && visible(node);
  }
  function hasAuthoredText(editor) {
    const { SHOW_ELEMENT, SHOW_TEXT, SHOW_CDATA_SECTION, FILTER_ACCEPT, FILTER_REJECT, FILTER_SKIP } = NodeFilter;
    const walker = document.createTreeWalker(editor, SHOW_ELEMENT | SHOW_TEXT | SHOW_CDATA_SECTION, {
      acceptNode(node) {
        if (node.nodeType === 1) {
          return node.matches(REPLY_FOOTER) || isGmailAttribution(node) || isGmailWritingHint(node) ? FILTER_REJECT : FILTER_SKIP;
        }
        return hasDraftText(node.data) ? FILTER_ACCEPT : FILTER_SKIP;
      }
    });
    return walker.nextNode() !== null;
  }
  function validSource(op, account) {
    return !op.cancelled && location.href === op.url && visible(op.message) && op.source.isConnected &&
      messageFor(op.source) === op.message && op.source.innerText === op.sourceText && (account ?? ownAccount()) === op.userEmail &&
      messageId(op.message) === op.messageId;
  }
  function validContext(op, account) {
    if (!validSource(op, account)) return false;
    if (!op.history) return true;
    const thread = threadContext(op.message);
    if ((thread?.scope ?? null) !== op.scope || subjectIn(thread) !== op.subject) return false;
    const roots = historyRoots(op.scope || document.body), index = roots.indexOf(op.message);
    if (!op.scope && roots.length !== 1) return false;
    if (index + 1 !== op.historyStart + op.history.length || !op.history.every((item, i) => item.message === roots[op.historyStart + i])) return false;
    return unchangedHistory(op.history);
  }
  function unchangedHistory(history) {
    return history.every(item => item.body.isConnected && messageFor(item.body) === item.message &&
      senderLabel(sourceSender(item.message)) === item.sender && messageText(item.body) === item.text);
  }
  function messageFor(body) { return body.closest(".adn, [data-message-id], [data-legacy-message-id]"); }
  function receivedBodies() {
    return [...document.querySelectorAll(BODY)].filter(body => visible(body) && !body.parentElement.closest(BODY) && !body.closest('[contenteditable="true"]') && messageFor(body));
  }
  function historyRoots(scope) {
    return [...scope.querySelectorAll(".adn, [data-message-id], [data-legacy-message-id], .adx")].filter(el => visible(el) && !el.closest(BODY) && !el.closest('[contenteditable="true"]') && !el.parentElement.closest(".adn, [data-message-id], [data-legacy-message-id], .adx"));
  }
  function sourceBody(message) { return [...message.querySelectorAll(BODY)].find(body => visible(body) && messageFor(body) === message && !body.parentElement.closest(BODY) && !body.closest('[contenteditable="true"]')); }
  function sourceSender(message) {
    return [...message.querySelectorAll(".gD[email], [email]")].find(el => messageFor(el) === message && !el.closest(BODY) && !el.closest('[contenteditable="true"]'));
  }
  function senderLabel(sender) { return (sender?.getAttribute("email")?.trim() || sender?.textContent || "").slice(0, 500); }
  function recentHistory(roots, selected) {
    const history = [];
    let remaining = api.MAX_HISTORY_CHARS;
    for (let i = selected; i >= 0 && history.length < api.MAX_MESSAGES && remaining > 0; i--) {
      const message = roots[i], body = message.matches(".adx") ? null : sourceBody(message);
      const visibleText = body?.innerText.trim() || "";
      const size = Math.min(visibleText.length, api.MAX_MESSAGE_CHARS);
      if (size > remaining) break;
      history.push({ message, body, visibleText });
      remaining -= size;
    }
    return history.reverse();
  }
  async function loadHistory(op) {
    const scope = threadContext(op.message)?.scope ?? null;
    const deadline = Date.now() + 15000, clicked = new Set(); let expandedAll = false;
    while (validContext(op) && Date.now() < deadline) {
      const thread = threadContext(op.message);
      const roots = historyRoots(scope || document.body), selected = roots.indexOf(op.message);
      if (selected < 0 || (thread?.scope ?? null) !== scope || !scope && roots.length !== 1) throw new Error("history_incomplete");
      const history = recentHistory(roots, selected);
      const missing = history.filter(item => !item.body);
      if (!missing.length) {
        op.scope = scope;
        op.subject = subjectIn(thread);
        op.historyStart = selected + 1 - history.length;
        op.history = history;
        return context(op);
      }
      if (!scope) throw new Error("history_incomplete");
      op.ui.status.textContent = t("reply_draft_loading_earlier_messages");
      // Native controls only: never follow a link or button inside email text.
      const expandAll = [...scope.querySelectorAll('[role="button"], button')].filter(el => visible(el) && !el.closest(BODY) && !el.closest('[contenteditable="true"]') && !el.closest('.kosaji-draft-tools') && EXPAND_ALL.test((el.getAttribute("aria-label") || el.getAttribute("data-tooltip") || "").replace(/\s+/g, " ").trim()));
      if (expandAll.length === 1 && !clicked.has(expandAll[0])) { clicked.add(expandAll[0]); expandedAll = true; expandAll[0].click(); }
      else if (!expandedAll) {
        for (const { message } of missing) {
          if (message.matches(".adx")) throw new Error("history_incomplete");
          const headers = [...message.querySelectorAll(".aju")].filter(el => visible(el) && messageFor(el) === message && !el.closest(BODY));
          if (headers.length !== 1) throw new Error("history_incomplete");
          if (!clicked.has(headers[0])) { clicked.add(headers[0]); headers[0].click(); }
        }
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (!op.cancelled) throw new Error("history_incomplete");
  }
  function ownAccount() {
    const detector = globalThis.KosajiGmailAccountContext;
    if (!detector) return "";
    const account = detector.detectCurrentGmailAccount({ querySelectorAll(selector) { return [...document.querySelectorAll(selector)].filter(el => !el.closest(BODY) && !el.closest('[contenteditable="true"]') && !el.closest('.kosaji-draft-tools')); } }, location);
    return account.status === "found" ? account.email.trim().toLowerCase() : "";
  }
  function messageId(message) {
    return message?.getAttribute("data-legacy-message-id") || message?.getAttribute("data-message-id");
  }
  function guidanceIdentity(body, account) {
    if (!account) return "";
    const id = messageId(messageFor(body));
    return id && /^[#\w:-]{1,200}$/.test(id) ? JSON.stringify([account, id]) : "";
  }
  async function guidanceStorageKey(identity) {
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(identity));
    return `kosajiReplyGuidance:${[...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, "0")).join("")}`;
  }
  async function restoreGuidance(account, entries) {
    try {
      const keys = await Promise.all(entries.map(([, ui]) => ui.guidanceKey));
      const saved = await chrome.storage.local.get(keys);
      if (ownAccount() !== account) return;
      for (const [index, [body, ui]] of entries.entries()) {
        if (ui.guidanceEdited || !body.isConnected || controls.get(body) !== ui || guidanceIdentity(body, account) !== ui.identity) continue;
        const value = saved[keys[index]];
        if (typeof value === "string" && value.length <= ui.instructions.maxLength) ui.instructions.value = value;
      }
    } catch {
      // The fields still work if local storage is unavailable.
    } finally {
      for (const [body, ui] of entries) {
        ui.restoring = false;
        updateDraftControls(body, ui);
      }
    }
  }
  function saveGuidance(body, ui) {
    if (!ui.guidanceKey || !body.isConnected || guidanceIdentity(body, ownAccount()) !== ui.identity) return;
    const value = ui.instructions.value;
    if (value.length > ui.instructions.maxLength) return;
    void ui.guidanceKey.then(key => value ? chrome.storage.local.set({ [key]: value }) : chrome.storage.local.remove(key))
      .catch(() => { /* Keep the live input even if the extension was reloaded. */ });
  }
  function closingExcerpt(body) {
    let text = body.innerText;
    for (const quote of body.querySelectorAll('.gmail_quote, blockquote, [type="cite"]')) {
      const quoted = quote.innerText?.trim(), index = quoted ? text.indexOf(quoted) : -1;
      if (index >= 0) text = text.slice(0, index);
    }
    const quotedLine = /^(?:\s*>|On .+wrote:|.+さんは書きました:)/m.exec(text);
    if (quotedLine) text = text.slice(0, quotedLine.index);
    return text.trim().slice(-800);
  }
  function quotedText(node, excluded) {
    if (node.nodeType === 3) return node.textContent;
    if (node.nodeType && node.nodeType !== 1) return "";
    if (node.matches?.('script, style, button, [role="button"], .kosaji-draft-tools') || excluded?.(node)) return "";
    if (node.tagName === "BR") return "\n";
    if (!excluded) {
      const text = node.childNodes ? [...node.childNodes].map(child => quotedText(child)).join("") : node.textContent;
      return /^(?:DIV|P|LI|BLOCKQUOTE|TR|H[1-6])$/.test(node.tagName) ? `${text}\n` : text;
    }
    if (hiddenDraftElement(node)) return "";
    let text = "";
    for (const child of node.childNodes || []) {
      const part = quotedText(child, excluded);
      if (part && text && !text.endsWith("\n") && /^(?:DIV|P|LI|TR|H[1-6])$/.test(child.tagName)) text += "\n";
      text += part;
    }
    if (!node.childNodes) text = node.textContent;
    return /^(?:DIV|P|LI|TR|H[1-6])$/.test(node.tagName) && !text.endsWith("\n") ? `${text}\n` : text;
  }
  function messageText(body, visibleText = body.innerText.trim()) {
    const hidden = [...body.querySelectorAll('.gmail_quote, .gmail_extra, blockquote')].filter(quote => !visible(quote));
    const hiddenQuotes = hidden.filter(quote => !hidden.some(parent => parent !== quote && parent.contains(quote)));
    const history = hiddenQuotes.map(quote => quotedText(quote)).filter(text => text.trim());
    return visibleText + (history.length ? `\n\nQuoted history:\n${history.join("\n\n")}` : "");
  }
  function context(op) {
    const account = op.userEmail;
    return op.history.map(item => {
      const { message, body, visibleText } = item;
      const sender = sourceSender(message), label = senderLabel(sender);
      const email = (sender?.getAttribute("email") || "").trim(), fromUser = !!account && !!sender?.matches('.gD[email]') && email.toLowerCase() === account;
      const text = messageText(body, visibleText);
      // Keep the full snapshot for cancellation and deferred result matching.
      item.id = messageId(message);
      item.text = text;
      item.sender = label;
      return { sender: label, body: visibleText || text, text, fromUser, ...(fromUser ? { signatureClosing: closingExcerpt(body) } : {}) };
    });
  }
  function findReply(message) {
    function replyType(el) {
      if (!visible(el) || el.disabled || el.getAttribute("aria-disabled") === "true" || el.closest(".kosaji-draft-tools") || el.closest(BODY) || el.closest('[contenteditable="true"]')) return 0;
      const label = (el.getAttribute("aria-label") || el.getAttribute("data-tooltip") || el.textContent).replace(/\s+/g, " ").trim();
      if (REPLY_ALL.test(label)) return 2;
      return REPLY.test(label) ? 1 : 0;
    }
    function choose(candidates) {
      if (candidates.length === 1) return candidates[0];
      // Gmail can repeat the same action in a message's header and footer.
      return candidates.find(el => (el.hasAttribute("aria-label") || el.hasAttribute("data-tooltip")) && messageFor(el) === message) || null;
    }
    const candidates = [...message.querySelectorAll('[role="button"], [role="link"], button')].filter(el => messageFor(el) === message && replyType(el));
    const all = candidates.filter(el => replyType(el) === 2);
    if (all.length) return choose(all);
    // Reply all preserves Gmail's To/Cc recipients regardless of its default
    // reply setting. Check the thread footer before choosing a header Reply.
    // Only use a thread footer for its last message, including collapsed ones;
    // an older expanded message must never reply to a newer collapsed message.
    let footer = [];
    const scope = threadContext(message)?.scope;
    if (scope && historyRoots(scope).at(-1) === message) {
      footer = [...scope.querySelectorAll('.amn [role="link"], .amn [role="button"], .amn button')].filter(el => (!messageFor(el) || messageFor(el) === message) && replyType(el));
    }
    const footerAll = footer.filter(el => replyType(el) === 2);
    if (footerAll.length) return choose(footerAll);
    return choose(candidates) || choose(footer);
  }
  function send(request) {
    return new Promise(resolve => {
      const connectionError = error => ({ ok: false, error: /extension context invalidated/i.test(error?.message || "") ? "extension_reloaded" : "background_unavailable" });
      try { chrome.runtime.sendMessage({ channel: "kosaji-reply-draft", request }, result => {
        const error = chrome.runtime.lastError;
        resolve(error ? connectionError(error) : result || { ok: false, error: "background_unavailable" });
      }); } catch (error) { resolve(connectionError(error)); }
    });
  }
  function cancel(reason) {
    const op = operation;
    if (!op || op.cancelled) return;
    const activeControls = [...controls].filter(([body, ui]) => activeDraft(body, ui) === op);
    const notice = reason + (op.zoomFlow && op.sent ? t("reply_draft_zoom_may_already_have_created_the") : "");
    op.cancelled = true;
    const status = op.preview?.feedback || op.ui.status;
    status.textContent = notice;
    operation = null;
    updateDraftControls(op.source, op.ui);
    for (const [body, ui] of activeControls) {
      if (ui !== op.ui) ui.status.textContent = notice;
      updateDraftControls(body, ui);
    }
    scheduleScan();
    if (op.sent) {
      try { chrome.runtime.sendMessage({ channel: "kosaji-reply-draft", cancel: true, request: { id: op.id } }, () => { void chrome.runtime.lastError; }); }
      catch { /* A reloaded extension has already closed its native connection. */ }
    }
  }
  function checkDraftContext(op, account) {
    if (operation !== op || op.cancelled) return false;
    account ??= ownAccount();
    // Gmail can replace a thread without unloading the tab. Keep the request,
    // but never let its result write to an editor after that transition.
    if (op.waitingInBackground && (location.href !== op.url || !visible(op.source))) {
      if (op.identity && (!account || account === op.userEmail) && location.href.split(/[?#]/, 1)[0] === op.url.split(/[?#]/, 1)[0]) {
        op.deferInsertion = true;
        return true;
      }
    } else if (validContext(op, account)) return true;
    cancel(t("reply_draft_the_email_changed_or_different_email"));
    return false;
  }
  function listenForEdits(event) {
    const op = operation, editor = event.target.closest?.(EDITOR);
    if (!editor || editor.closest(EXCLUDED_EDITOR_CONTEXT)) return;
    if (event.type === "compositionstart") composingEditors.add(editor);
    if (event.type === "compositionend") composingEditors.delete(editor);
    if (editorRevisions.has(editor)) editorRevisions.set(editor, editorRevisions.get(editor) + 1);
    if (polishTarget?.editor === editor) {
      const { body, ui } = polishTarget;
      if (event.type === "input" || event.type === "compositionend") invalidatePolishEditor(editor);
      else if (event.type === "compositionstart") updateDraftControls(body, ui);
      if (ui.polishPanel?.entry.editor.deref() === editor) {
        ui.polishPanel.apply.disabled = true;
        const note = t("reply_draft_the_draft_was_edited_you_can");
        if (ui.polishPanel.note.textContent !== note) ui.polishPanel.note.textContent = note;
      }
    }
    if (!op || op.inserting || op.kind === "polish") return;
    if (op.waitingInBackground && (editor !== op.editor || !validSource(op))) {
      op.deferInsertion = true;
      return;
    }
    cancel(t("reply_draft_drafting_stopped_because_the_reply_was"));
  }
  for (const type of ["beforeinput", "input", "compositionstart", "paste", "drop"]) document.addEventListener(type, listenForEdits, true);
  document.addEventListener("compositionend", listenForEdits, true);
  document.addEventListener("pointerdown", event => {
    if (!operation || !event.isTrusted || operation.ui.root.contains(event.target) || event.target.closest?.(".kosaji-draft-preview")) return;
    if (operation.waitingInBackground) operation.deferInsertion = true;
    else cancel(t("reply_draft_drafting_stopped_because_another_action_started"));
  }, true);
  document.addEventListener("keydown", event => {
    if (!operation || !event.isTrusted) return;
    if (operation.waitingInBackground) operation.deferInsertion = true;
    else cancel(t("reply_draft_drafting_stopped_after_keyboard_input_your"));
  }, true);
  document.addEventListener("visibilitychange", () => {
    if (operation?.waitingInBackground && document.hidden) operation.deferInsertion = true;
    if (operation?.preview && document.hidden) cancel(t("reply_draft_insert_failed"));
  });
  window.addEventListener("hashchange", () => {
    if (operation?.waitingInBackground) {
      operation.deferInsertion = true;
      checkDraftContext(operation);
    } else cancel(t("reply_draft_drafting_stopped_because_different_email_opened"));
    scheduleScan();
  });
  window.addEventListener("pagehide", () => cancel(t("reply_draft_drafting_stopped_because_you_left_the")));
  function replyEditor(message, existing) {
    if (existing.length !== 1 || !message) return null;
    const editor = existing[0];
    const owner = messageFor(editor);
    if (owner) return owner === message ? editor : null;
    // Gmail restores inline drafts next to .adn inside the same message item.
    // Require that item to contain just this message before accepting its editor.
    const item = message.closest('.h7[role="listitem"]');
    if (!item || editor.closest('.h7[role="listitem"]') !== item) return null;
    const messages = historyRoots(item);
    return messages.length === 1 && messages[0] === message ? editor : null;
  }
  function editorPending() {
    return ["data-kosaji-reply-subject-pending", "data-kosaji-copy-rules-pending"].some(name => document.documentElement.getAttribute(name) === "true");
  }
  async function getEditor(op) {
    const existing = editors();
    if (existing.length && !replyEditor(op.message, existing)) throw new Error("another_draft_open");
    if (!existing.length) {
      const reply = findReply(op.message);
      if (!reply) throw new Error("reply_button_missing");
      reply.click();
    }
    let target = existing[0], html, stableSince;
    // Opening, copy rules and subject editing can use up the whole discovery
    // window. Allow extra settling time only for the same bound editor.
    const openBy = Date.now() + 5000, readyBy = openBy + 5000;
    while (Date.now() < (target ? readyBy : openBy) && !op.cancelled && location.href === op.url) {
      const found = editors();
      if (op.preview && (!currentPreview(op.source, op.ui, op.preview) || operation !== op)) throw new Error("cancelled");
      if (found.length || (op.preview && target)) {
        const editor = replyEditor(op.message, found);
        if (!editor || (target && editor !== target)) throw new Error("another_draft_open");
        target = editor;
      }
      if (!found.length || editorPending()) html = undefined;
      else if (target.innerHTML !== html) { html = target.innerHTML; stableSince = Date.now(); }
      // Gmail can mark quoted text after the body first settles. The caller
      // still rejects persistent authored text before dispatch.
      else if (Date.now() - stableSince >= 1000 && (existing.length || Date.now() >= openBy || !hasAuthoredText(target))) return target;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error("editor_not_open");
  }
  function clearReply(ui) {
    ui.shownReply?.root?.remove();
    ui.shownReply = null;
  }
  function matchesReplySource(source, ui, entry, account) {
    const message = messageFor(source);
    return visible(source) && controls.get(source) === ui && (!ui.root.isConnected || ui.root.parentElement === source.parentElement) &&
      location.href === entry.url && account === entry.account && message && messageId(message) === entry.messageId &&
      (ui.identity ? guidanceIdentity(source, account) === ui.identity : message === entry.message) &&
      sourceBody(message) === source && matchesMail(source, entry) && messageText(source) === entry.messageText;
  }
  function previewAttached(ui, preview) {
    return preview.root.parentElement === ui.root && preview.area.parentElement === preview.root &&
      preview.copy.parentElement === preview.root && preview.apply.parentElement === preview.root;
  }
  function currentPreview(source, ui, preview) {
    return config.enabled && !document.hidden && chrome.runtime?.id && ui.shownReply === preview && ui.root.isConnected &&
      previewAttached(ui, preview) &&
      (!ui.identity || deferredReplies.get(ui.identity) === preview.entry) &&
      matchesReplySource(source, ui, preview.entry, ownAccount());
  }
  function matchesReplyThread(message, entry) {
    const scope = threadContext(message)?.scope;
    const roots = historyRoots(scope || document.body);
    if ((!scope && roots.length !== 1) || roots[entry.historyStart + entry.earlier.length] !== message) return false;
    // Gmail can rebuild the conversation with earlier mail collapsed. Match
    // those messages by ID and recheck any history that is still readable.
    return entry.earlier.every(({ id, text, sender }, index) => {
      const root = roots[entry.historyStart + index], body = sourceBody(root);
      return messageId(root) === id && (body ? messageText(body) === text && senderLabel(sourceSender(root)) === sender : !!id);
    });
  }
  async function insertPreview(source, ui, preview, event) {
    if (!event.isTrusted || operation || !currentPreview(source, ui, preview)) return;
    event.preventDefault(); event.stopPropagation();
    const op = startOperation(source, ui, event, "insert");
    if (!op) return;
    op.preview = preview;
    const { entry, feedback } = preview;
    try {
      if (!matchesReplyThread(op.message, entry)) throw new Error("history_incomplete");
      const open = editors();
      let editor = replyEditor(op.message, open);
      if (open.length && !editor) throw new Error("another_draft_open");
      if (editor && (hasAuthoredText(editor) || composingEditors.has(editor))) throw new Error("reply_editor_not_empty");
      if (!editor || editorPending()) {
        feedback.textContent = t("reply_draft_opening_the_reply_editor");
        editor = await getEditor(op);
      }
      // Opening a reply and focusing it can both cause Gmail to replace the
      // message or editor. Never follow a replacement during this click.
      function checkTarget() {
        if (operation !== op || messageFor(source) !== op.message || !currentPreview(source, ui, preview) || editorPending() ||
            !matchesReplyThread(op.message, entry) || replyEditor(op.message, editors()) !== editor) throw new Error("editor_not_open");
        if (hasAuthoredText(editor) || composingEditors.has(editor)) throw new Error("reply_editor_not_empty");
      }
      checkTarget();
      op.inserting = true;
      const count = insert(editor, entry.body, checkTarget);
      clearReply(ui);
      deferredReplies.delete(ui.identity);
      ui.status.textContent = sentences(entry.notice, entry.failure, insertedNotice(count));
    } catch (error) {
      if (!op.cancelled) feedback.textContent = draftError(error.message) || t("reply_draft_insert_failed");
    } finally { finishOperation(op); }
  }
  let latestCopy = 0;
  async function copyPreview(area, text, feedback, current, copied, selected) {
    const attempt = ++latestCopy, focus = document.activeElement;
    const valid = () => latestCopy === attempt && current();
    feedback.textContent = "";
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      if (!valid()) return;
      // A permission prompt may finish after the user has resumed editing.
      const value = text.replace(/\r\n?/g, "\n");
      let ready = false;
      if (document.activeElement === focus && visible(area)) {
        try {
          area.value = value;
          area.focus();
          if (valid() && document.activeElement === area && area.value === value) {
            area.select();
            ready = document.activeElement === area && area.value === value &&
              area.selectionStart === 0 && area.selectionEnd === value.length;
          }
        } catch { /* The preview can disappear during focus or selection. */ }
      }
      if (valid()) feedback.textContent = ready ? selected : t("reply_draft_copy_failed");
      return;
    }
    if (valid()) feedback.textContent = copied;
  }
  function showReply(source, ui, entry) {
    const shown = ui.shownReply;
    if (shown?.entry === entry && (!entry.body || previewAttached(ui, shown))) return;
    clearReply(ui);
    const status = entry.body ? sentences(entry.reason, t("reply_draft_you_can_review_and_copy_the")) : entry.reason;
    ui.status.textContent = status;
    const preview = ui.shownReply = { entry, status };
    if (!entry.body) return;
    const root = document.createElement("div"), area = document.createElement("textarea");
    const copy = document.createElement("button"), apply = document.createElement("button"), feedback = document.createElement("span");
    root.className = "kosaji-draft-preview";
    area.readOnly = true; area.value = entry.body;
    area.setAttribute("aria-label", t("reply_draft_generated_reply"));
    copy.type = apply.type = "button";
    copy.className = "kosaji-draft-copy"; copy.textContent = t("reply_draft_copy");
    apply.className = "kosaji-draft-insert"; apply.textContent = t("reply_draft_insert_into_reply");
    feedback.setAttribute("role", "status");
    Object.assign(preview, { root, area, feedback, copy, apply });
    copy.addEventListener("click", event => {
      if (!event.isTrusted || operation || !currentPreview(source, ui, preview)) return;
      event.preventDefault(); event.stopPropagation();
      void copyPreview(area, entry.body, feedback, () => !operation && currentPreview(source, ui, preview),
        t("reply_draft_copied"), t("reply_draft_selected_copy_manually"));
    });
    apply.addEventListener("click", event => { void insertPreview(source, ui, preview, event); });
    root.append(area, copy, apply, feedback); ui.root.append(root);
  }
  function syncDeferredReply(source, ui, account) {
    const shown = ui.shownReply, reply = ui.identity ? deferredReplies.get(ui.identity) : shown?.entry;
    if (reply && matchesReplySource(source, ui, reply, account)) {
      showReply(source, ui, reply);
    } else if (shown) {
      clearReply(ui);
      if (ui.status.textContent === shown.status) ui.status.textContent = t("reply_draft_the_original_email_changed_the_generated");
    }
  }
  function preserveResult(op, body, { notice = "", reason = notice || t("reply_draft_the_reply_editor_changed_so_the") } = {}) {
    const selected = op.history.at(-1);
    const earlier = op.history.slice(0, -1).map(({ id, text, sender }) => ({ id, text, sender }));
    if (body && op.historyNotice) {
      reason = sentences(op.historyNotice, reason);
      notice = sentences(op.historyNotice, notice);
    }
    const reply = { url: op.url, account: op.userEmail, messageId: op.messageId, message: op.identity ? null : op.message,
      historyStart: op.historyStart,
      sourceText: op.sourceText, subject: op.subject, sender: selected.sender, messageText: selected.text, earlier, reason, notice, body };
    const previous = op.identity ? deferredReplies.get(op.identity) : op.ui.shownReply?.entry;
    if (!body && previous?.body && previous.url === reply.url && previous.account === reply.account &&
        previous.messageId === reply.messageId && previous.sourceText === reply.sourceText && previous.messageText === reply.messageText &&
        previous.sender === reply.sender && previous.subject === reply.subject) {
      reply.body = previous.body;
      reply.historyStart = previous.historyStart;
      reply.earlier = previous.earlier;
      reply.notice = previous.notice;
      reply.failure = reason;
      reply.reason = sentences(reply.notice, reason);
    }
    if (op.identity) rememberPreview(deferredReplies, op.identity, reply);
    if (matchesReplySource(op.source, op.ui, reply, ownAccount())) showReply(op.source, op.ui, reply);
  }
  function rememberPreview(cache, identity, entry) {
    cache.delete(identity);
    cache.set(identity, entry);
    if (cache.size > MAX_DEFERRED_REPLIES) cache.delete(cache.keys().next().value);
  }
  function activeDraft(body, ui) {
    const op = operation;
    if (op?.ui === ui) return op;
    if (op?.waitingInBackground && op.identity && op.identity === ui.identity && op.sourceText === body.innerText) return op;
    return null;
  }
  function updateDraftControls(body, ui) {
    const op = activeDraft(body, ui);
    const disabled = Boolean(ui.restoring || ui.connectionInvalid || op);
    if (ui.button.disabled !== disabled) ui.button.disabled = disabled;
    if (ui.shownReply?.root) ui.shownReply.copy.disabled = ui.shownReply.apply.disabled = !!operation || !!ui.connectionInvalid;
    const label = op?.kind === "draft" ? t("reply_draft_drafting") : t("reply_draft_action");
    if (ui.button.textContent !== label) ui.button.textContent = label;
    const polishDisabled = disabled || !ui.hasPolishText || composingEditors.has(ui.polishEditor);
    if (ui.polish.disabled !== polishDisabled) ui.polish.disabled = polishDisabled;
    const polishLabel = op?.kind === "polish" ? t("reply_draft_polishing") : t("reply_draft_polish_action");
    if (ui.polish.textContent !== polishLabel) ui.polish.textContent = polishLabel;
    if (ui.stop.hidden !== !op) ui.stop.hidden = !op;
    const progress = op?.kind === "polish" ? t("reply_draft_polishing_your_reply_you_can_open") : backgroundProgress;
    if (op && op.ui !== ui && ui.status.textContent !== progress) ui.status.textContent = progress;
  }
  function protectedPolishNode(node) {
    return node.matches(PROTECTED_REPLY) || isGmailAttribution(node);
  }
  function polishText(editor) {
    return quotedText(editor, protectedPolishNode).trim();
  }
  function hiddenDraftElement(node) {
    const style = getComputedStyle(node);
    return style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse" ||
      style.opacity === "0" || style.contentVisibility === "hidden";
  }
  function plainReplyNode(node) {
    if (node.nodeType === 3) return true;
    if (node.nodeType !== 1 || !node.matches("div, p, br, span") || hiddenDraftElement(node)) return false;
    if (node.attributes.length) {
      const marker = node.textContent;
      return node.tagName === "SPAN" && node.attributes.length === 1 && node.style.length === 2 &&
        node.style.color === "rgb(197, 34, 31)" && node.style.fontWeight === "700" &&
        node.childNodes.length === 1 && node.firstChild.nodeType === 3 && api.replyMarkers(marker)[0] === marker;
    }
    return [...node.childNodes].every(plainReplyNode);
  }
  function polishPrefix(editor) {
    const nodes = [...editor.childNodes];
    let end = nodes.length;
    for (const [index, node] of nodes.entries()) {
      if (node.nodeType === 1 && (protectedPolishNode(node) || node.querySelector(PROTECTED_REPLY))) {
        // A wrapper containing both draft text and a signature has no safe
        // top-level boundary. Keep the preview available for manual copying.
        if (hasDraftText(polishText(node))) return null;
        if (end === nodes.length) end = index;
      } else if (!plainReplyNode(node) || index >= end && hasDraftText(polishText(node))) return null;
    }
    while (end > 0 && !hasDraftText(polishText(nodes[end - 1]))) end--;
    if (!end) return null;
    const snapshot = JSON.stringify(nodes.slice(0, end).map(node => node.nodeType === 3 ? node.data : [node.outerHTML]));
    return snapshot.length <= 120000 ? { end, snapshot } : null;
  }
  function polishEditorView(editor) {
    let view = polishEditorViews.get(editor);
    if (!view) {
      view = { hasText: hasDraftText(polishText(editor)) };
      polishEditorViews.set(editor, view);
    }
    return view;
  }
  function cachedPolishPrefix(editor) {
    const view = polishEditorView(editor);
    if (!Object.hasOwn(view, "prefix")) view.prefix = polishPrefix(editor);
    return view.prefix;
  }
  function invalidatePolishEditor(editor) {
    polishEditorViews.delete(editor);
    if (polishRefreshTimer) return;
    polishRefreshTimer = setTimeout(() => {
      polishRefreshTimer = null;
      const target = polishTarget;
      if (!target || !config.enabled) return;
      if (!visible(target.editor)) { scheduleScan(); return; }
      refreshPolishButton(target.body, target.ui, target.editor);
      if (target.ui.polishPanel) syncPolishPreview(target.body, target.ui, target.editor, ownAccount());
    }, 0);
  }
  function observePolishTarget(target) {
    if (polishTarget?.editor !== target?.editor) {
      polishObserver.disconnect();
      if (target) polishObserver.observe(target.editor, { childList: true, subtree: true, characterData: true, attributes: true });
    }
    polishTarget = target;
  }
  function refreshPolishButton(body, ui, editor) {
    ui.polishEditor = editor;
    ui.hasPolishText = !!editor && polishEditorView(editor).hasText;
    if (ui.polish.hidden !== !editor) ui.polish.hidden = !editor;
    updateDraftControls(body, ui);
  }
  function polishChange(entry, editor, readPrefix = cachedPolishPrefix) {
    if (entry.markersChanged) return t("reply_draft_confirmation_markers_changed_review_the_suggestion");
    if (entry.numbersChanged) return t("reply_draft_numbers_such_as_dates_or_amounts");
    if (!entry.identity) return t("reply_draft_could_not_verify_the_email_and");
    if (!entry.prefix) return t("reply_draft_copy_the_suggestion_to_preserve_the");
    if (!editor || entry.editor.deref() !== editor || composingEditors.has(editor) ||
        editorRevisions.get(editor) !== entry.revision || readPrefix(editor)?.snapshot !== entry.prefix.snapshot) {
      return t("reply_draft_the_original_reply_editor_changed_you");
    }
    return "";
  }
  function currentPolishSource(body, ui, entry, account) {
    return visible(body) && controls.get(body) === ui && ui.root.parentElement === body.parentElement && location.href === entry.url &&
      account === entry.account && guidanceIdentity(body, account) === entry.identity && matchesMail(body, entry);
  }
  function matchesMail(body, entry) {
    if (body.innerText !== entry.sourceText) return false;
    const message = messageFor(body);
    return senderLabel(sourceSender(message)) === entry.sender && subjectIn(threadContext(message)) === entry.subject;
  }
  function closePolishPreview(ui, entry) {
    if (polishPreviews.get(entry.identity) === entry) polishPreviews.delete(entry.identity);
    if (ui.polishEntry === entry) ui.polishEntry = null;
    ui.polishPanel?.root.remove();
    ui.polishPanel = null;
  }
  function polishAttached(ui, panel) {
    return panel.root.parentElement === ui.root && panel.fields.every(field => panel.root.contains(field)) &&
      panel.actions.parentElement === panel.root && panel.buttons.every(button => button.parentElement === panel.actions) &&
      panel.note.parentElement === panel.root;
  }
  function applyPolish(body, ui, entry, isCurrent) {
    if (operation || !isCurrent()) return;
    const find = () => replyEditor(messageFor(body), editors());
    const editor = find();
    if (polishChange(entry, editor, polishPrefix)) { if (editor) polishEditorViews.delete(editor); syncPolishPreview(body, ui, editor, entry.account); return; }
    editor.focus();
    if (document.activeElement !== editor || !isCurrent() || find() !== editor || polishChange(entry, editor, polishPrefix)) {
      polishEditorViews.delete(editor);
      syncPolishPreview(body, ui, find(), ownAccount());
      return;
    }
    const range = document.createRange();
    const first = editor.childNodes[0], last = editor.childNodes[entry.prefix.end - 1];
    range.setStart(first, 0);
    range.setEnd(last, last.nodeType === 3 ? last.data.length : last.childNodes.length);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    // A single native edit preserves Gmail/Chrome's undo history. The range
    // ends inside the last authored node so Chrome cannot merge the following
    // signature block into the replacement.
    const { html } = api.replyMarkup(entry.proposal);
    const changed = document.execCommand("insertHTML", false, html);
    if (!changed) {
      ui.polishPanel.note.textContent = t("reply_draft_could_not_apply_the_suggestion_you");
      return;
    }
    closePolishPreview(ui, entry);
    ui.status.textContent = t("reply_draft_suggestion_applied_use_or_ctrl_to");
    polishEditorViews.delete(editor);
    refreshPolishButton(body, ui, editor);
  }
  function syncPolishPreview(body, ui, editor, account) {
    const entry = ui.identity ? polishPreviews.get(ui.identity) : ui.polishEntry;
    if (!entry || !currentPolishSource(body, ui, entry, account)) {
      if (ui.status.textContent === ui.polishNotice?.reason ||
          ui.polishPanel && ui.status.textContent === t("reply_draft_suggested_revision_is_ready")) {
        ui.status.textContent = t("reply_draft_the_suggestion_was_hidden_because_the");
      }
      ui.polishNotice = null;
      ui.polishPanel?.root.remove();
      ui.polishPanel = null;
      return;
    }
    if (entry.notice && ui.polishNotice !== entry.notice && !activeDraft(body, ui)) {
      ui.polishNotice = entry.notice;
      ui.status.textContent = entry.notice.reason;
    }
    if (!entry.proposal) { ui.polishPanel?.root.remove(); ui.polishPanel = null; return; }
    if (ui.polishPanel?.entry !== entry || !polishAttached(ui, ui.polishPanel)) {
      ui.polishPanel?.root.remove();
      const root = document.createElement("section");
      root.className = "kosaji-polish-preview";
      root.setAttribute("aria-label", t("reply_draft_suggested_reply_revision"));
      const original = document.createElement("textarea"), proposal = document.createElement("textarea");
      original.value = entry.original;
      proposal.value = entry.proposal;
      for (const [title, field] of [[t("reply_draft_original_text"), original], [t("reply_draft_suggested_revision"), proposal]]) {
        const label = document.createElement("label"), caption = document.createElement("span");
        caption.textContent = title; field.readOnly = true;
        label.append(caption, field); root.append(label);
      }
      const actions = document.createElement("div"), copyStatus = document.createElement("span"), note = document.createElement("p");
      const apply = document.createElement("button"), copy = document.createElement("button"), dismiss = document.createElement("button");
      actions.className = "kosaji-polish-actions";
      apply.type = copy.type = dismiss.type = "button";
      apply.textContent = t("reply_draft_apply_to_draft"); copy.textContent = t("reply_draft_polish_copy"); dismiss.textContent = t("reply_draft_close_suggestion");
      copyStatus.setAttribute("role", "status");
      note.setAttribute("aria-live", "polite");
      const panel = { entry, root, apply, note, actions, fields: [original, proposal], buttons: [apply, copy, dismiss] };
      const isCurrent = () => config.enabled && !document.hidden && chrome.runtime?.id && ui.polishPanel === panel &&
        polishAttached(ui, panel) && visible(original) && visible(proposal) &&
        (ui.identity ? polishPreviews.get(ui.identity) : ui.polishEntry) === entry &&
        currentPolishSource(body, ui, entry, ownAccount());
      apply.addEventListener("click", event => { if (event.isTrusted) applyPolish(body, ui, entry, isCurrent); });
      copy.addEventListener("click", event => {
        if (!event.isTrusted || !isCurrent()) return;
        void copyPreview(proposal, entry.proposal, copyStatus, isCurrent,
          t("reply_draft_polish_copied"), t("reply_draft_suggestion_selected_press_or_ctrl_to"));
      });
      dismiss.addEventListener("click", event => { if (event.isTrusted && isCurrent()) closePolishPreview(ui, entry); });
      actions.append(apply, copy, dismiss, copyStatus);
      root.append(actions, note); ui.root.append(root);
      ui.polishPanel = panel;
      if (!entry.notice && !activeDraft(body, ui)) ui.status.textContent = t("reply_draft_suggested_revision_is_ready");
    }
    const reason = polishChange(entry, editor);
    const { apply, note } = ui.polishPanel;
    apply.disabled = !!reason || !!operation;
    const text = reason || t("reply_draft_review_the_suggestion_then_select_apply");
    if (note.textContent !== text) note.textContent = text;
  }
  function insertedNotice(count) {
    return count ? t("reply_draft_draft_inserted_fill_in_the_red", count) : t("reply_draft_draft_inserted_review_the_reply_before");
  }
  function insert(editor, text, checkTarget) {
    editor.focus();
    checkTarget?.();
    if (document.activeElement !== editor) throw new Error("editor_not_open");
    // An explicit paragraph keeps Chrome from inserting into the existing
    // signature's first block, even when the selection starts at editor offset 0.
    const paragraph = document.createElement("div"); paragraph.append(document.createElement("br"));
    editor.insertBefore(paragraph, editor.firstChild);
    const range = document.createRange(); range.selectNodeContents(paragraph); range.collapse(true);
    const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
    const before = editor.innerHTML;
    const markup = api.replyMarkup(text), html = `${markup.html}<br><br>`;
    try {
      const done = document.execCommand(markup.count ? "insertHTML" : "insertText", false, markup.count ? html : `${text}\n\n`);
      if (!done && editor.innerHTML === before) {
        // Only our escaped formatter creates HTML; generated text cannot create
        // links, images, scripts, or arbitrary attributes in the Gmail editor.
        const template = document.createElement("template"); template.innerHTML = html;
        range.insertNode(template.content);
      }
      if (editor.innerHTML === before) throw new Error("insert_failed");
    } catch (error) {
      if (editor.innerHTML === before) paragraph.remove();
      throw error;
    }
    editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
    return markup.count;
  }
  function clearAttachmentChoices(ui) { ui.attachmentChoices?.remove(); ui.attachmentChoices = null; ui.choicesContext = null; }
  function changedAttachments(ui) {
    clearAttachmentChoices(ui);
    throw new Error("attachment_changed");
  }
  function selectedAttachments(ui) {
    const group = ui.attachmentChoices, entries = ui.choicesContext?.entries;
    if (!entries || group.parentElement !== ui.root || !visible(group) || group.children.length !== entries.length + 1) {
      changedAttachments(ui);
    }
    const selected = [];
    for (const [index, entry] of entries.entries()) {
      const { label, check, text, caption, item } = entry;
      if (group.children[index + 1] !== label || label.children.length !== 2 ||
          label.children[0] !== check || label.children[1] !== text || text.textContent !== caption ||
          !visible(text) || !visible(check) || check.disabled || check.type !== "checkbox" ||
          check.value !== item.key || Boolean(check.checked) !== entry.selected) changedAttachments(ui);
      if (entry.selected) selected.push(item);
    }
    return selected;
  }
  function verifyAttachmentChoices(ui, original) {
    const selected = selectedAttachments(ui);
    if (selected.length !== original.length || selected.some((item, index) => item !== original[index])) changedAttachments(ui);
  }
  function verifyAttachmentFiles(ui, selected, files) {
    verifyAttachmentChoices(ui, selected);
    const sameFile = (item, file) => item.filename === file.filename && item.mimeType === file.mimeType && item.size === file.size;
    // The helper may collapse identical copies of one file from different messages.
    if (!Array.isArray(files) || files.some(file => !selected.some(item => item.key === file.key && sameFile(item, file))) ||
        selected.some(item => !files.some(file => sameFile(item, file)))) changedAttachments(ui);
  }
  function showAttachmentChoices(op, result) {
    const candidates = KosajiReplyAttachments.catalog(result.candidates);
    const seen = new Set(), repeated = new Set();
    for (const { filename } of candidates) {
      if (seen.has(filename)) repeated.add(filename);
      seen.add(filename);
    }
    clearAttachmentChoices(op.ui);
    const group = document.createElement("fieldset"), legend = document.createElement("legend");
    group.className = "kosaji-draft-attachments"; legend.textContent = t("reply_draft_select_files_to_attach"); group.append(legend);
    const entries = [];
    for (const item of candidates) {
      const label = document.createElement("label"), check = document.createElement("input"), text = document.createElement("span");
      check.type = "checkbox"; check.value = item.key;
      const details = repeated.has(item.filename) ? `${item.size.toLocaleString()} B, ${item.mimeType}` : `${(item.size / 1024).toFixed(1)} KB`;
      text.textContent = `${item.filename}（${details}） — ${item.subject} ／ ${item.sender} ／ ${item.date}`;
      const entry = { item, label, check, text, caption: text.textContent, selected: false };
      entries.push(entry);
      check.addEventListener("click", event => {
        if (!event.isTrusted) { event.preventDefault(); return; }
        entry.selected = check.checked;
      });
      check.addEventListener("change", () => {
        if (operation?.ui === op.ui && op.ui.attachmentChoices === group) cancel(t("reply_draft_the_attachment_selection_changed_retry_with"));
      });
      label.append(check, text); group.append(label);
    }
    op.ui.attachmentChoices = group;
    op.ui.choicesContext = {
      entries, source: op.sourceText, url: op.url, account: op.userEmail, subject: op.subject,
      sender: senderLabel(sourceSender(op.message)), guidance: op.replyInstructions, settings: JSON.stringify(config)
    };
    op.ui.root.append(group);
    op.ui.status.textContent = t("reply_draft_the_ai_could_not_identify_the");
    if (repeated.size) {
      op.ui.status.textContent += " " + t("reply_draft_choose_one_file_per_name");
    }
  }
  function startOperation(source, ui, event, kind) {
    if (!event.isTrusted || operation || !loaded || !config.enabled || (ui.restoring && kind !== "insert")) return;
    if (controls.get(source) !== ui || ui.root.parentElement !== source.parentElement || !visible(source) ||
        !ui.root.contains(ui.instructions) || !ui.root.contains(event.target)) {
      scheduleScan();
      return;
    }
    const account = ownAccount();
    if (guidanceIdentity(source, account) !== ui.identity) { scheduleScan(); return; }
    // Reloading an extension leaves its injected DOM and event handlers in
    // existing Gmail tabs, but invalidates their runtime. Stop before opening
    // a reply or expanding mail; only a full tab reload can reconnect them.
    if (!chrome.runtime?.id) {
      ui.connectionInvalid = true;
      ui.status.textContent = extensionReloaded;
      updateDraftControls(source, ui);
      return;
    }
    const message = messageFor(source);
    const op = { id: crypto.randomUUID(), kind, source, sourceText: source.innerText, message, messageId: messageId(message), url: location.href, ui, identity: ui.identity, userEmail: account, replyInstructions: ui.instructions.value, cancelled: false, sent: false };
    operation = op; updateDraftControls(source, ui);
    if (ui.polishPanel) ui.polishPanel.apply.disabled = true;
    return op;
  }
  function finishOperation(op) {
    if (operation === op) operation = null;
    updateDraftControls(op.source, op.ui);
    scheduleScan();
  }
  function aiRequest(op) {
    return { version: 1, type: op.kind, id: op.id, provider: config.provider, model: config.models[config.provider], effort: config.efforts[config.provider],
      instructions: config.instructions, replyInstructions: op.replyInstructions };
  }
  function rememberPolishFailure(entry, reason) {
    const { identity, url, account, sourceText, sender, subject } = entry;
    const previous = polishPreviews.get(identity);
    const sameMessage = previous && previous.url === url && previous.sourceText === sourceText &&
      previous.sender === sender && previous.subject === subject;
    const cached = sameMessage ? previous : { identity, url, account, sourceText, sender, subject };
    cached.notice = { reason };
    rememberPreview(polishPreviews, identity, cached);
  }
  function polishNumbers(text) {
    // Preserve signs and units tied to a number. Ignore typographic changes
    // such as full-width digits, spacing before % and AM versus a.m.
    const normalized = text.normalize("NFKC").replace(/−/gu, "-").toLowerCase();
    const values = normalized.match(/(?:(?:[+\-\p{Sc}]|午前|午後)[ \t]*){0,2}\p{Nd}+(?:[.,:/-]\p{Nd}+)*(?:[ \t]*(?:[%‰円\p{Sc}]|[ap]\.?m\b))?/gu);
    return (values || []).map(value => value.replace(/[ \t]/gu, "").replace(/([ap])\.m$/u, "$1m"));
  }
  async function polish(source, ui, event) {
    const op = startOperation(source, ui, event, "polish");
    if (!op) return;
    let entry;
    try {
      const editor = replyEditor(op.message, editors());
      if (!editor || sourceBody(op.message) !== source || ui.root.parentElement !== source.parentElement) throw new Error("polish_reply_unknown");
      if (composingEditors.has(editor)) throw new Error("polish_composing");
      const original = polishText(editor);
      if (!hasDraftText(original)) throw new Error("polish_empty");
      const request = { ...aiRequest(op), draftBody: original };
      api.nativeRequest(request);
      const revision = editorRevisions.get(editor) ?? 0;
      editorRevisions.set(editor, revision);
      entry = { original, revision, editor: new WeakRef(editor), prefix: polishPrefix(editor), account: op.userEmail,
        identity: op.identity, url: op.url, sourceText: op.sourceText, sender: senderLabel(sourceSender(op.message)),
        subject: subjectIn(threadContext(op.message)) };
      if (!checkDraftContext(op)) return;
      op.waitingInBackground = true;
      op.sent = true;
      ui.status.textContent = t("reply_draft_polishing_the_reply") + (op.identity ? t("reply_draft_you_can_open_another_email_while") : "");
      const result = await send(request);
      if (!checkDraftContext(op)) return;
      if (validSource(op) && !matchesMail(source, entry)) {
        ui.status.textContent = t("reply_draft_polishing_stopped_because_the_original_email");
        return;
      }
      if (!result.ok) throw new Error(result.error);
      if (result.polishProtocol !== 1) throw new Error("helper_update_required");
      entry.proposal = result.body;
      entry.markersChanged = JSON.stringify(api.replyMarkers(original).sort()) !== JSON.stringify(api.replyMarkers(result.body).sort());
      entry.numbersChanged = JSON.stringify(polishNumbers(original)) !== JSON.stringify(polishNumbers(result.body));
      if (entry.identity) rememberPreview(polishPreviews, entry.identity, entry);
      else ui.polishEntry = entry;
    } catch (error) {
      if (!op.cancelled) {
        const reason = draftError(error.message === "too_large" ? "polish_too_large" : error.message) || t("reply_draft_could_not_polish_the_reply");
        ui.status.textContent = reason;
        if (op.sent && entry?.identity) rememberPolishFailure(entry, reason);
      }
    } finally { finishOperation(op); }
  }
  async function generate(source, ui, event) {
    const op = startOperation(source, ui, event, "draft");
    if (!op) return;
    ui.status.textContent = t("reply_draft_opening_the_reply_editor");
    try {
      const instructions = api.draftInstructions(config.instructions, op.replyInstructions);
      const history = await loadHistory(op);
      if (!checkDraftContext(op)) return;
      const request = { ...aiRequest(op), subject: op.subject, ...(op.userEmail ? { userEmail: op.userEmail } : {}) };
      if (api.zoomIntent(instructions)) {
        request.zoomContext = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${op.url}\n${op.sourceText}`)))].map(byte => byte.toString(16).padStart(2, "0")).join("");
        request.timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
        op.zoomFlow = true;
      }
      if (api.attachmentIntent(instructions)) {
        if (!globalThis.KosajiReplyAttachments || !globalThis.KosajiReplyAttachmentUpload) throw new Error("helper_update_required");
        request.attachmentSearch = true; request.attachmentProtocol = 1; op.attachmentFlow = true;
        if (ui.attachmentChoices) {
          const context = ui.choicesContext;
          if (context.source !== op.sourceText || context.url !== op.url || context.account !== op.userEmail ||
              context.subject !== op.subject || context.sender !== senderLabel(sourceSender(op.message)) ||
              context.guidance !== op.replyInstructions || context.settings !== JSON.stringify(config)) changedAttachments(ui);
          const selected = selectedAttachments(ui);
          if (!selected.length) throw new Error("attachment_selection_empty");
          if (selected.length > KosajiReplyAttachments.MAX_FILES) throw new Error("attachment_too_large");
          op.selectedFiles = selected;
          request.attachmentSelection = KosajiReplyAttachments.selection(selected.map(item => item.key));
        }
      }
      const messages = api.draftMessages(request, history, op.historyStart > 0);
      const shortened = messages.some(message => message.earlierMessagesOmitted || message.bodyTruncated);
      op.historyNotice = shortened ? t("reply_draft_history_shortened") : "";
      request.messages = messages;
      api.nativeRequest(request);
      if (!checkDraftContext(op)) return;
      op.editor = await getEditor(op);
      if (!checkDraftContext(op)) return;
      if (op.selectedFiles) verifyAttachmentChoices(ui, op.selectedFiles);
      if (hasAuthoredText(op.editor) || composingEditors.has(op.editor)) throw new Error("reply_editor_not_empty");
      request.signaturePresent = [...op.editor.querySelectorAll(SIGNATURE)].some(el =>
        !el.closest(`${QUOTE}, blockquote`) && (hasDraftText(el.textContent) || el.querySelector("img[src]")));
      if (!request.signaturePresent) request.signatureProtocol = 1;
      const parent = op.editor.parentElement, html = op.editor.innerHTML;
      const current = () => validContext(op) && !editorPending() && op.editor.parentElement === parent &&
        replyEditor(op.message, editors()) === op.editor && !composingEditors.has(op.editor) &&
        op.editor.innerHTML === html && !hasAuthoredText(op.editor);
      op.waitingInBackground = !op.zoomFlow && !op.attachmentFlow;
      const progress = t("reply_draft_drafting_with_using_messages", api.PROVIDERS[request.provider], messages.length);
      ui.status.textContent = sentences(op.historyNotice, op.zoomFlow ? t("reply_draft_checking_the_email_and_instructions_for") : op.attachmentFlow ? t("reply_draft_searching_for_attachments_and_comparing_matches") : progress + (op.identity ? t("reply_draft_you_can_open_another_email_while_2") : ""));
      op.sent = true;
      const result = await send(request);
      if (!checkDraftContext(op)) return;
      if (op.waitingInBackground && (op.deferInsertion || document.hidden)) {
        if (result.ok) {
          const recipients = result.recipientPlan;
          const notice = recipients?.unresolved || recipients?.recipients.length ? t("reply_draft_the_reply_is_ready_review_the") : "";
          preserveResult(op, result.body, { notice, reason: notice || t("reply_draft_the_reply_is_ready") });
        } else preserveResult(op, null, { notice: draftError(result.error) || t("reply_draft_could_not_draft_reply") });
        return;
      }
      op.waitingInBackground = false;
      if (!result.ok) throw new Error(result.error);
      if (request.attachmentSearch && result.attachmentProtocol !== 1) throw new Error("helper_update_required");
      if (op.zoomFlow && result.zoomProtocol !== 1) throw new Error("helper_update_required");
      if (result.zoomMissing) {
        const labels = { topic: t("reply_draft_meeting_title"), date: t("reply_draft_date"), time: t("reply_draft_start_time"), duration: t("reply_draft_duration"), timezone: t("reply_draft_time_zone") };
        ui.status.textContent = t("reply_draft_zoom_needs_more_information_add_it", formatList(result.zoomMissing.map(field => labels[field]))); return;
      }
      if (result.candidates) { showAttachmentChoices(op, result); return; }
      if (op.selectedFiles) verifyAttachmentFiles(ui, op.selectedFiles, result.attachments);
      const plan = result.recipientPlan;
      if (plan?.unresolved) {
        preserveResult(op, result.body, { notice: t("reply_draft_could_not_identify_the_recipients_add") }); return;
      }
      if (!current()) {
        preserveResult(op, result.body, { notice: plan?.recipients.length ? t("reply_draft_the_reply_is_ready_review_the") : "" }); return;
      }
      if (plan?.recipients.length) {
        ui.status.textContent = t("reply_draft_adding_recipients_in_gmail");
        for (const recipient of plan.recipients) {
          const outcome = await globalThis.KosajiGmailRecipients?.add(op.editor, recipient, current);
          if (op.cancelled) return;
          if (!current()) { preserveResult(op, result.body, { notice: t("reply_draft_the_reply_is_ready_review_the") }); return; }
          if (outcome !== "added" && outcome !== "exists") {
            preserveResult(op, result.body, { notice: t("reply_draft_could_not_confirm_in_the_field", recipient.target, recipient.mode.toUpperCase()) }); return;
          }
        }
      }
      let attached = [];
      if (request.attachmentSearch) {
        if (!Array.isArray(result.attachments) || result.attachments.length > KosajiReplyAttachments.MAX_FILES) throw new Error("helper_update_required");
        ui.uploadedAttachments ||= new Map();
        ui.status.textContent = result.attachments.length ? t("reply_draft_attaching_files_to_the_gmail_draft", result.attachments.length) : t("reply_draft_preparing_the_reply_body");
        attached = await KosajiReplyAttachmentUpload.attach(op.editor, result.attachments, {
          current() {
            if (!current()) return false;
            if (op.selectedFiles) verifyAttachmentChoices(ui, op.selectedFiles);
            return true;
          },
          uploaded: ui.uploadedAttachments,
          dispatch(action) { op.inserting = true; try { action(); } finally { op.inserting = false; } }
        });
        if (!checkDraftContext(op)) return;
        if (!current()) { preserveResult(op, result.body); return; }
      }
      op.inserting = true;
      let count;
      try {
        count = insert(op.editor, result.body, () => {
          if (!current()) throw new Error("editor_not_open");
          if (attached.length) KosajiReplyAttachmentUpload.verify(op.editor, result.attachments, ui.uploadedAttachments);
        });
      } catch (error) {
        if (error?.message?.startsWith("attachment_")) throw error;
        if (checkDraftContext(op)) preserveResult(op, result.body, { reason: t("reply_draft_insert_failed") });
        return;
      }
      clearReply(ui);
      deferredReplies.delete(op.identity);
      clearAttachmentChoices(ui);
      const notices = [];
      if (result.zoomMeeting) {
        const time = result.zoomMeeting.type === 3 ? t("reply_draft_no_fixed_time") : new Date(result.zoomMeeting.start_time).toLocaleString(locale);
        notices.push(t("reply_draft_inserted_the_zoom_link", time));
      }
      if (attached.length) notices.push(t("reply_draft_attached", formatList(attached)));
      notices.push(insertedNotice(count));
      ui.status.textContent = sentences(op.historyNotice, ...notices);
    } catch (error) {
      if (op.cancelled) return;
      const failure = draftError(error.message) || t("reply_draft_could_not_draft_reply");
      if (op.sent && ui.shownReply?.entry.body) preserveResult(op, null, { notice: failure });
      else ui.status.textContent = failure;
    } finally { finishOperation(op); }
  }
  function scan() {
    scanTimer = null;
    const pending = operation;
    const account = loaded && config.enabled ? ownAccount() : "";
    if (pending) checkDraftContext(pending, account);
    const bodies = new Set(loaded && config.enabled ? receivedBodies() : []);
    for (const [body, ui] of controls) {
      if (!body.isConnected || !config.enabled || ui.identity !== guidanceIdentity(body, account)) {
        clearReply(ui);
        ui.root.remove(); controls.delete(body);
      }
      // Gmail may collapse the body alone or move injected controls elsewhere.
      // Keep guidance off other messages and preserve the original input.
      else if (!bodies.has(body)) ui.root.remove();
      else if (ui.root.parentElement !== body.parentElement) {
        ui.root.remove();
        body.after(ui.root);
      }
    }
    if (!loaded || !config.enabled) return;
    const restorations = [];
    for (const body of bodies) {
      if (controls.has(body)) continue;
      const root = document.createElement("div"); root.className = "kosaji-draft-tools"; root.lang = locale;
      const guidance = document.createElement("label"); guidance.className = "kosaji-draft-guidance";
      const caption = document.createElement("span"); caption.textContent = t("reply_draft_guidance");
      const instructions = document.createElement("textarea"); instructions.rows = 2; instructions.maxLength = 4000;
      instructions.placeholder = t("reply_draft_for_example_thank_them_and_politely");
      guidance.append(caption, instructions);
      const button = document.createElement("button"); button.type = "button"; button.textContent = t("reply_draft_action");
      const polishButton = document.createElement("button"); polishButton.type = "button"; polishButton.className = "kosaji-polish"; polishButton.hidden = true; polishButton.textContent = t("reply_draft_polish_action");
      const stop = document.createElement("button"); stop.type = "button"; stop.className = "kosaji-draft-stop"; stop.hidden = true; stop.textContent = t("reply_draft_stop");
      const label = document.createElement("span"); label.textContent = api.PROVIDERS[config.provider];
      const settings = document.createElement("button"); settings.type = "button"; settings.className = "kosaji-draft-settings"; settings.textContent = t("reply_draft_reply_draft_settings");
      const status = document.createElement("span"); status.setAttribute("role", "status"); status.setAttribute("aria-live", "polite");
      // Preserve the cancellation notice when the same body gets new controls.
      if (pending?.cancelled && pending.source === body) status.textContent = pending.ui.status.textContent;
      root.append(guidance, button, polishButton, label, settings, status, stop); body.after(root);
      const ui = { root, button, polish: polishButton, stop, label, status, instructions, identity: guidanceIdentity(body, account) }; controls.set(body, ui);
      if (ui.identity) {
        ui.restoring = button.disabled = true;
        ui.guidanceKey = guidanceStorageKey(ui.identity);
        restorations.push([body, ui]);
      }
      instructions.addEventListener("input", event => {
        ui.guidanceEdited = true;
        if (event.isTrusted) saveGuidance(body, ui);
        clearAttachmentChoices(ui);
        if (activeDraft(body, ui)) cancel(t("reply_draft_the_reply_instructions_changed_run_again"));
      });
      button.addEventListener("click", event => { event.preventDefault(); event.stopPropagation(); void generate(body, ui, event); });
      polishButton.addEventListener("click", event => { event.preventDefault(); event.stopPropagation(); void polish(body, ui, event); });
      stop.addEventListener("click", event => {
        if (!event.isTrusted || !activeDraft(body, ui)) return;
        event.preventDefault(); event.stopPropagation();
        cancel(t("reply_draft_reply_drafting_stopped"));
      });
      settings.addEventListener("click", event => {
        event.preventDefault(); event.stopPropagation();
        if (!event.isTrusted) return;
        const failed = () => { status.textContent = t("reply_draft_could_not_open_reply_draft_settings"); };
        try {
          chrome.runtime.sendMessage({ channel: "kosaji-reply-draft-open-settings" }, result => {
            if (chrome.runtime.lastError || !result?.ok) failed();
          });
        } catch { failed(); }
      });
    }
    if (restorations.length) void restoreGuidance(account, restorations);
    const openEditors = controls.size ? editors() : [];
    let nextPolishTarget = null;
    for (const [body, ui] of controls) {
      if (ui.label.textContent !== api.PROVIDERS[config.provider]) ui.label.textContent = api.PROVIDERS[config.provider];
      const message = messageFor(body);
      const candidate = replyEditor(message, openEditors);
      const editor = candidate && sourceBody(message) === body ? candidate : null;
      if (editor) {
        if (polishTarget?.editor !== editor) polishEditorViews.delete(editor);
        nextPolishTarget = { body, ui, editor };
      }
      refreshPolishButton(body, ui, editor);
      syncPolishPreview(body, ui, editor, account);
      if (!activeDraft(body, ui)) syncDeferredReply(body, ui, account);
    }
    observePolishTarget(nextPolishTarget);
  }
  function scheduleScan() { if (!scanTimer) scanTimer = setTimeout(scan, 120); }
  function onMutations(records) {
    const relevant = records.some(record => {
      const target = record.target.nodeType === 3 ? record.target.parentElement : record.target;
      if (target?.closest?.('.kosaji-draft-tools')) {
        return record.type === "childList" && [...record.removedNodes].some(node =>
          node.matches?.(".kosaji-draft-preview, .kosaji-polish-preview") ||
          (node.nodeType === 1 && target.closest(".kosaji-draft-preview, .kosaji-polish-preview")));
      }
      const editor = target?.closest?.(EDITOR);
      if (editor) return record.type === "attributes" && target === editor && editor !== polishTarget?.editor;
      if (target && target === polishTarget?.editor) return true;
      if (record.type === "attributes") return !!target?.closest?.(MAIL_CONTEXT) || !!target?.querySelector?.(BODY) || !!target?.closest?.(ACCOUNT_CONTEXT);
      // Text outside received mail cannot add controls or change the source.
      // Keep structural changes: they may replace messages or remove our UI.
      const textOnly = record.type === "characterData" || record.type === "childList" && ![...record.addedNodes, ...record.removedNodes].some(node => node.nodeType === 1);
      return !textOnly || !!target?.closest?.(`${MAIL_CONTEXT}, button, [role="button"]`);
    });
    if (relevant) scheduleScan();
  }
  const polishObserver = new MutationObserver(() => {
    if (polishTarget) invalidatePolishEditor(polishTarget.editor);
  });
  chrome.storage.local.get(api.KEY, values => {
    if (chrome.runtime.lastError || loaded) return;
    config = api.settings(values[api.KEY]); loaded = true; scheduleScan();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes[api.KEY]) return;
    loaded = true;
    cancel(t("reply_draft_generation_stopped_because_the_settings_changed")); config = api.settings(changes[api.KEY].newValue); scheduleScan();
    if (!config.enabled) { deferredReplies.clear(); polishPreviews.clear(); observePolishTarget(null); }
    for (const ui of controls.values()) clearAttachmentChoices(ui);
  });
  new MutationObserver(onMutations).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["class", "style", "hidden", "aria-hidden", "email", "data-email", "aria-label", "title", "href", "data-ogsr-up", "data-message-id", "data-legacy-message-id", "contenteditable", "g_editable", "role", "aria-multiline", "name", "gh"] });
})();
