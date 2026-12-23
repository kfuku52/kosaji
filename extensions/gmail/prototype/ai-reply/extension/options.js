(function () {
  "use strict";
  const api = KosajiReplyDraft, form = document.querySelector("#settings"), status = document.querySelector("#status"), save = document.querySelector("#save");
  let saved, dirty = false, writing = false;
  function option(value, label) {
    const item = document.createElement("option"); item.value = value; item.textContent = label; return item;
  }
  function fillEffort(provider, selected) {
    const model = document.querySelector(`#${provider}-model`).value, select = document.querySelector(`#${provider}-effort`), note = document.querySelector(`#${provider}-note`);
    const choices = api.effortChoices(provider, model);
    select.replaceChildren(option("", "CLIの標準"), ...choices.map(effort => option(effort, api.EFFORT_LABELS[effort])));
    select.value = choices.includes(selected) ? selected : "";
    note.textContent = provider === "copilot" && model === "auto" ? "Autoでは、モデルと推論強度をCLIの自動選択に任せます。"
      : model && !api.MODELS[provider].some(choice => choice.id === model) ? "以前に入力したモデルを保持しています。一覧のモデルを選ぶと推論強度も指定できます。"
        : !choices.length ? "このモデルは推論強度の指定に対応していません。" : "";
  }
  function fill(value) {
    document.querySelector("#enabled").checked = value.enabled;
    document.querySelector("#provider").value = value.provider;
    document.querySelector("#instructions").value = value.instructions;
    for (const p of Object.keys(api.PROVIDERS)) {
      const select = document.querySelector(`#${p}-model`), choices = api.MODELS[p];
      select.replaceChildren(option("", "CLIの標準"), ...choices.map(choice => option(choice.id, choice.label)));
      if (value.models[p] && !choices.some(choice => choice.id === value.models[p])) select.append(option(value.models[p], `以前の設定：${value.models[p]}`));
      select.value = value.models[p]; fillEffort(p, value.efforts[p]);
    }
  }
  for (const p of Object.keys(api.PROVIDERS)) document.querySelector(`#${p}-model`).addEventListener("change", () => fillEffort(p, document.querySelector(`#${p}-effort`).value));
  document.querySelector("#extension-id").textContent = chrome.runtime.id;
  function applyStored(value) {
    const initial = !saved;
    saved = api.settings(value);
    save.disabled = dirty;
    if (dirty) {
      status.textContent = "別のページで設定が変更されました。入力を控えてから、このページを開き直してください。";
    } else {
      fill(saved);
      if (initial) status.textContent = "設定はこのMacのChromeに保存します。";
    }
  }
  chrome.storage.local.get(api.KEY, values => {
    const error = chrome.runtime.lastError;
    if (saved) return;
    if (error) { status.textContent = "設定を読み込めません。ページを開き直してください。"; return; }
    applyStored(values[api.KEY]);
  });
  form.addEventListener("input", () => { dirty = true; });
  form.addEventListener("change", () => { dirty = true; });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes[api.KEY] && !writing) applyStored(changes[api.KEY].newValue);
  });
  form.addEventListener("submit", event => {
    event.preventDefault(); if (!saved || save.disabled) return;
    const next = api.settings({ enabled: document.querySelector("#enabled").checked, provider: document.querySelector("#provider").value,
      instructions: document.querySelector("#instructions").value,
      models: Object.fromEntries(Object.keys(api.PROVIDERS).map(p => [p, document.querySelector(`#${p}-model`).value])),
      efforts: Object.fromEntries(Object.keys(api.PROVIDERS).map(p => [p, document.querySelector(`#${p}-effort`).value])) });
    if (Object.values(next.models).some(model => /^-/.test(model) || /[\x00-\x1f]/.test(model))) { status.textContent = "モデル名を確認してください。"; return; }
    writing = true; save.disabled = true;
    for (const field of form.elements) field.disabled = true;
    chrome.storage.local.set({ [api.KEY]: next }, () => {
      writing = false; save.disabled = false;
      for (const field of form.elements) field.disabled = false;
      if (chrome.runtime.lastError) status.textContent = "保存できませんでした。もう一度試してください。";
      else { saved = next; dirty = false; status.textContent = "保存しました。Gmailのボタンに反映されます。"; }
    });
  });
  document.querySelector("#check").addEventListener("click", () => {
    const connection = document.querySelector("#connection"); connection.textContent = "確認中…";
    chrome.runtime.sendMessage({ channel: "kosaji-reply-draft", request: { version: 1, type: "status", id: crypto.randomUUID() } }, result => {
      const error = chrome.runtime.lastError;
      if (error || !result?.ok) { connection.textContent = "接続できません。補助プログラムをインストールしてChromeを再起動してください。"; return; }
      connection.textContent = Object.entries(api.PROVIDERS).map(([p, name]) => `${name}: ${result.providers?.[p] ? "見つかりました" : "未インストール"}`).join(" ／ ") + "（ログイン状態は各CLIで確認してください）";
    });
  });
})();
