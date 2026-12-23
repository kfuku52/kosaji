(function () {
  "use strict";
  const api = globalThis.KosajiReplyDraft;
  const BODY = ".a3s";
  const EDITOR = '[contenteditable="true"][role="textbox"], [contenteditable="true"][g_editable="true"]';
  let config = api.settings(), loaded = false, operation = null, scanTimer;
  const controls = new Map();
  const errors = {
    host_unavailable: "Macの補助プログラムに接続できません。設定の接続チェックとインストール手順を確認してください。",
    cli_missing: "選択したCLIが見つかりません。Mac側でインストールし、設定を確認してください。",
    not_authenticated: "Claude Codeのログインが必要です。ターミナルで「claude auth login」を実行し、ログイン後にもう一度お試しください。",
    cli_failed: "CLIで生成できませんでした。ターミナルでログイン状態とCLIの動作を確認してください。",
    model_unavailable: "選択したモデルは現在のGitHub Copilotで利用できません。返信設定でGitHub Copilotのモデルを「CLIの標準」または「Auto」に変更してください。",
    invalid_output: "返信文を取得できませんでした。もう一度試してください。",
    timeout: "生成がタイムアウトしました。もう一度試してください。",
    too_large: "メール本文が長すぎます。表示するメールを減らしてください。",
    settings_changed: "設定が変更されました。もう一度試してください。",
    busy: "別の返信を作成中です。完成後に試してください。"
  };
  function visible(el) { return el?.isConnected && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden"; }
  function editors() { return [...document.querySelectorAll(EDITOR)].filter(visible); }
  function authoredText(editor) {
    const clone = editor.cloneNode(true);
    clone.querySelectorAll('.gmail_signature, .gmail_quote, blockquote, [data-smartmail="gmail_signature"]').forEach(el => el.remove());
    return clone.textContent.replace(/\u200b|\u00a0/g, " ").trim();
  }
  function validContext(op) { return op && !op.cancelled && location.href === op.url && visible(op.message) && op.source.isConnected && op.source.innerText === op.sourceText; }
  function messageFor(body) { return body.closest(".adn, [data-message-id], [data-legacy-message-id]"); }
  function receivedBodies() {
    return [...document.querySelectorAll(BODY)].filter(body => visible(body) && !body.parentElement.closest(BODY) && !body.closest('[contenteditable="true"]') && messageFor(body));
  }
  function context(source) {
    const bodies = receivedBodies(), index = bodies.indexOf(source);
    if (index < 0) throw new Error("invalid_request");
    return bodies.slice(Math.max(0, index - 5), index + 1).map(body => {
      const message = messageFor(body), sender = message.querySelector(".gD[email], [email]");
      return { sender: (sender?.getAttribute("email") || sender?.textContent || "").slice(0, 500), body: body.innerText.trim() };
    });
  }
  function findReply(message) {
    const candidates = [...message.querySelectorAll('[role="button"], button')].filter(el => {
      if (!visible(el) || el.closest(".kosaji-draft-tools") || el.closest(BODY) || el.closest('[contenteditable="true"]')) return false;
      const label = el.getAttribute("aria-label") || el.getAttribute("data-tooltip") || el.textContent.trim();
      return /^(?:返信|Reply)(?:$|\s+(?:to\b|へ)|：|:)/i.test(label);
    });
    if (candidates.length === 1) return candidates[0];
    // Gmail can repeat the same Reply action in a message's header and footer.
    // Prefer an explicitly labelled control belonging to this exact message.
    return candidates.find(el => (el.hasAttribute("aria-label") || el.hasAttribute("data-tooltip")) && el.closest(".adn, [data-message-id], [data-legacy-message-id]") === message) || null;
  }
  function send(request) {
    return new Promise(resolve => {
      try { chrome.runtime.sendMessage({ channel: "kosaji-reply-draft", request }, result => {
        const error = chrome.runtime.lastError;
        resolve(error ? { ok: false, error: "host_unavailable" } : result || { ok: false, error: "cli_failed" });
      }); } catch { resolve({ ok: false, error: "host_unavailable" }); }
    });
  }
  function cancel(reason) {
    const op = operation;
    if (!op || op.cancelled) return;
    op.cancelled = true; op.ui.status.textContent = reason;
    if (op.sent) chrome.runtime.sendMessage({ channel: "kosaji-reply-draft", cancel: true, request: { id: op.id } }, () => { void chrome.runtime.lastError; });
    op.ui.button.disabled = false; op.ui.button.textContent = "返信をドラフト"; operation = null;
  }
  function listenForEdits(event) {
    if (!operation || operation.inserting || !event.target.closest?.(EDITOR)) return;
    cancel("返信が編集されたため、生成を停止しました。入力内容は保持されています。");
  }
  for (const type of ["beforeinput", "input", "compositionstart", "paste", "drop"]) document.addEventListener(type, listenForEdits, true);
  document.addEventListener("pointerdown", event => {
    if (operation && event.isTrusted && !operation.ui.root.contains(event.target)) cancel("別の操作をしたため、生成を停止しました。");
  }, true);
  window.addEventListener("hashchange", () => cancel("メールが切り替わったため、生成を停止しました。"));
  window.addEventListener("pagehide", () => cancel("ページを離れたため、生成を停止しました。"));
  async function getEditor(op) {
    const existing = editors();
    const owned = existing.filter(el => op.message.contains(el));
    if (owned.length === 1 && existing.length === 1) return owned[0];
    if (existing.length) throw new Error("他の下書きが開いています。閉じてからもう一度試してください。");
    const reply = findReply(op.message);
    if (!reply) throw new Error("返信ボタンを特定できません。Gmailの返信欄を開いてからもう一度試してください。");
    reply.click();
    let last = null, stableSince = 0;
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline && validContext(op)) {
      await new Promise(resolve => setTimeout(resolve, 100));
      const found = editors();
      if (found.length !== 1) { last = null; continue; }
      if (found[0] !== last) { last = found[0]; stableSince = Date.now(); }
      if (Date.now() - stableSince >= 500) return last;
    }
    throw new Error("返信欄を開けませんでした。Gmailの返信欄を開いてからもう一度試してください。");
  }
  function preserveResult(ui, body) {
    ui.status.textContent = "返信欄が変わったため自動挿入を停止しました。生成した文を確認してコピーできます。";
    const area = document.createElement("textarea"); area.readOnly = true; area.value = body;
    area.setAttribute("aria-label", "生成した返信文"); ui.root.append(area);
  }
  function insert(editor, text) {
    editor.focus();
    // An explicit paragraph keeps Chrome from inserting into the existing
    // signature's first block, even when the selection starts at editor offset 0.
    const paragraph = document.createElement("div"); paragraph.append(document.createElement("br"));
    editor.insertBefore(paragraph, editor.firstChild);
    const range = document.createRange(); range.selectNodeContents(paragraph); range.collapse(true);
    const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
    const before = editor.innerHTML;
    const done = document.execCommand("insertText", false, `${text}\n\n`);
    if (!done && editor.innerHTML === before) {
      const fragment = document.createDocumentFragment();
      `${text}\n\n`.split("\n").forEach((line, i) => { if (i) fragment.append(document.createElement("br")); fragment.append(document.createTextNode(line)); });
      range.insertNode(fragment);
    }
    editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
  }
  async function generate(source, ui, event) {
    if (!event.isTrusted || operation || !loaded || !config.enabled) return;
    ui.root.querySelector("textarea")?.remove();
    const op = { id: crypto.randomUUID(), source, sourceText: source.innerText, message: messageFor(source), url: location.href, ui, cancelled: false, sent: false };
    operation = op; ui.button.disabled = true; ui.button.textContent = "作成中…"; ui.status.textContent = "返信欄を準備しています…";
    try {
      const request = api.validate({ version: 1, type: "draft", id: op.id, provider: config.provider, model: config.models[config.provider], effort: config.efforts[config.provider], instructions: config.instructions,
        subject: (document.querySelector("h2.hP")?.textContent || "").slice(0, 1000), messages: context(source) });
      op.editor = await getEditor(op);
      if (!validContext(op)) return;
      if (authoredText(op.editor)) throw new Error("返信欄に入力内容があります。空の返信欄で実行してください。署名・引用は保持されます。");
      op.html = op.editor.innerHTML;
      ui.status.textContent = `${api.PROVIDERS[request.provider]}で返信を作成しています…`;
      op.sent = true;
      const result = await send(request);
      if (op.cancelled) return;
      if (!validContext(op)) { cancel("メールが切り替わったため、自動挿入を停止しました。"); return; }
      if (!result.ok) throw new Error(errors[result.error] || "返信を作成できませんでした。");
      if (!visible(op.editor) || op.editor.innerHTML !== op.html || authoredText(op.editor)) { preserveResult(ui, result.body); return; }
      op.inserting = true; insert(op.editor, result.body);
      ui.status.textContent = "返信欄に下書きを入れました。内容を確認してから送信してください。";
    } catch (error) {
      if (!op.cancelled) ui.status.textContent = errors[error.message] || error.message;
    } finally {
      if (operation === op) operation = null;
      if (!operation || operation === op || operation.ui !== ui) { ui.button.disabled = false; ui.button.textContent = "返信をドラフト"; }
    }
  }
  function scan() {
    scanTimer = null;
    if (operation && !validContext(operation)) cancel("メールが切り替わったため、生成を停止しました。");
    for (const [body, ui] of controls) if (!body.isConnected || !config.enabled) { ui.root.remove(); controls.delete(body); }
    if (!loaded || !config.enabled) return;
    for (const body of receivedBodies()) {
      if (controls.has(body)) continue;
      const root = document.createElement("div"); root.className = "kosaji-draft-tools";
      const button = document.createElement("button"); button.type = "button"; button.textContent = "返信をドラフト";
      const label = document.createElement("span"); label.textContent = api.PROVIDERS[config.provider];
      const link = document.createElement("a"); link.href = chrome.runtime.getURL("src/ai-reply/options.html"); link.target = "_blank"; link.rel = "noopener"; link.textContent = "返信の設定";
      const status = document.createElement("span"); status.setAttribute("role", "status"); status.setAttribute("aria-live", "polite");
      root.append(button, label, link, status); body.after(root);
      const ui = { root, button, label, status }; controls.set(body, ui);
      button.addEventListener("click", event => { event.preventDefault(); event.stopPropagation(); void generate(body, ui, event); });
    }
    for (const ui of controls.values()) if (ui.label.textContent !== api.PROVIDERS[config.provider]) ui.label.textContent = api.PROVIDERS[config.provider];
  }
  function scheduleScan() { if (!scanTimer) scanTimer = setTimeout(scan, 120); }
  chrome.storage.local.get(api.KEY, values => {
    if (chrome.runtime.lastError || loaded) return;
    config = api.settings(values[api.KEY]); loaded = true; scheduleScan();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes[api.KEY]) return;
    loaded = true;
    cancel("設定が変更されたため、生成を停止しました。"); config = api.settings(changes[api.KEY].newValue); scheduleScan();
  });
  new MutationObserver(scheduleScan).observe(document.body, { childList: true, subtree: true, characterData: true });
})();
