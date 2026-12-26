(function initCommentAiOptions() {
  "use strict";

  const api = globalThis.KosajiGithubCommentAiProtocol;
  const client = globalThis.KosajiGithubCommentAiClient;
  const provider = document.getElementById("comment-ai-provider");
  const connect = document.getElementById("comment-ai-connect");
  const disconnect = document.getElementById("comment-ai-disconnect");
  const status = document.getElementById("comment-ai-settings-status");
  const command = document.getElementById("comment-ai-install-command");
  const modelForm = document.getElementById("comment-ai-model-form");
  const model = document.getElementById("comment-ai-model");
  const saveModel = document.getElementById("comment-ai-model-save");
  const modelStatus = document.getElementById("comment-ai-model-status");
  if (!provider || !connect || !disconnect || !status || !command || !modelForm || !model || !saveModel || !modelStatus) return;

  command.textContent = `npm --prefix "/path/to/kosaji/extensions/github" run comment-ai:install-host -- ${chrome.runtime.id}`;
  let connected = "";
  let granted = false;
  let busy = false;
  let saved = {};
  const modelDrafts = new Map();

  function showModel() {
    const key = api.MODEL_KEYS[provider.value];
    const storedModel = saved[key];
    model.value = modelDrafts.get(key) ?? (api.validModel(storedModel) ? storedModel : "");
    model.setAttribute("list", `comment-ai-models-${provider.value}`);
    modelStatus.textContent = "";
  }

  function render() {
    connect.disabled = busy;
    disconnect.disabled = busy || !granted;
    provider.disabled = busy;
    model.disabled = saveModel.disabled = busy;
  }

  function showConnected() {
    status.textContent = client.t(connected ? "connected" : granted ? "permission_remaining" : "disconnected");
    render();
  }

  async function update(action, output = status, errorKey = "host_unavailable") {
    if (busy) return;
    busy = true;
    render();
    try { await action(); }
    catch { output.textContent = client.t(errorKey); }
    finally { busy = false; render(); }
  }

  provider.addEventListener("change", showModel);
  model.addEventListener("input", () => {
    modelDrafts.set(api.MODEL_KEYS[provider.value], model.value);
    modelStatus.textContent = "";
  });
  modelForm.addEventListener("submit", event => {
    event.preventDefault();
    return update(async () => {
      const key = api.MODEL_KEYS[provider.value];
      const next = model.value.trim();
      if (!api.PROVIDERS.includes(provider.value) || !api.validModel(next)) {
        modelStatus.textContent = client.errorText("invalid_model");
        return;
      }
      await chrome.storage.local.set({ [key]: next });
      saved[key] = next;
      modelDrafts.delete(key);
      showModel();
      modelStatus.textContent = client.t("model_saved", next || client.t("model_default"));
    }, modelStatus, "model_save_failed");
  });

  connect.addEventListener("click", () => update(async () => {
    const selected = provider.value;
    granted = await chrome.permissions.request(api.PERMISSION) === true;
    if (!granted) {
      status.textContent = client.errorText("permission_denied");
      return;
    }
    const result = await client.request({ type: "status", provider: selected }).result;
    if (!result.ok) {
      if (connected) {
        provider.value = connected;
        showModel();
      }
      status.textContent = client.errorText(result.error, { provider: selected });
      return;
    }
    // Another tab may have disconnected while the helper was starting.
    granted = await chrome.permissions.contains(api.PERMISSION) === true;
    if (!granted) {
      connected = "";
      status.textContent = client.errorText("permission_denied");
      return;
    }
    await chrome.storage.local.set({ [api.KEY]: selected });
    connected = selected;
    showConnected();
  }));

  disconnect.addEventListener("click", () => update(async () => {
    await chrome.storage.local.remove(api.KEY);
    connected = "";
    try { await chrome.permissions.remove(api.PERMISSION); }
    catch { /* Check the actual grant in case Chrome already removed it. */ }
    try { granted = (await chrome.permissions.contains(api.PERMISSION)) !== false; }
    catch { granted = true; }
    showConnected();
  }, status, "disconnect_failed"));

  void update(async () => {
    saved = await chrome.storage.local.get([api.KEY, ...Object.values(api.MODEL_KEYS)]);
    granted = await chrome.permissions.contains(api.PERMISSION);
    connected = api.PROVIDERS.includes(saved[api.KEY]) && granted ? saved[api.KEY] : "";
    if (connected) provider.value = connected;
    showModel();
    showConnected();
  });
})();
