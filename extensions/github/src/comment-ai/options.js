(function initCommentAiOptions() {
  "use strict";

  const api = globalThis.KosajiGithubCommentAiProtocol;
  const client = globalThis.KosajiGithubCommentAiClient;
  const provider = document.getElementById("comment-ai-provider");
  const connect = document.getElementById("comment-ai-connect");
  const disconnect = document.getElementById("comment-ai-disconnect");
  const retry = document.getElementById("comment-ai-retry");
  const status = document.getElementById("comment-ai-settings-status");
  const command = document.getElementById("comment-ai-install-command");
  const modelForm = document.getElementById("comment-ai-model-form");
  const model = document.getElementById("comment-ai-model");
  const saveModel = document.getElementById("comment-ai-model-save");
  const reloadModel = document.getElementById("comment-ai-model-reload");
  const modelStatus = document.getElementById("comment-ai-model-status");
  if (!provider || !connect || !disconnect || !retry || !status || !command || !modelForm || !model || !saveModel || !reloadModel || !modelStatus) return;

  command.textContent = `npm --prefix "/path/to/kosaji/extensions/github" run comment-ai:install-host -- ${chrome.runtime.id}`;
  let connected = "";
  let granted = false;
  let busy = false;
  let saved = null;
  const modelDrafts = new Map();
  const conflicts = new Map();

  // The user-facing permission prompt has no deadline. A missing response
  // from a passive Chrome operation must not lock the entire settings panel.
  async function bounded(start) {
    const deadline = Date.now() + 5000;
    let timer;
    try {
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), 5000);
      });
      const result = await Promise.race([start(), timeout]);
      if (Date.now() >= deadline) throw new Error("timeout");
      return result;
    } finally {
      clearTimeout(timer);
    }
  }

  async function readSettings(keys) {
    const values = await bounded(() => chrome.storage.local.get(keys));
    if (!values || typeof values !== "object" || Array.isArray(values)) throw new Error("unavailable");
    return values;
  }

  async function readModel(key) {
    const values = await readSettings(key);
    return api.validModel(values[key]) ? values[key] : "";
  }

  async function saveSetting(key, value) {
    try {
      await bounded(() => chrome.storage.local.set({ [key]: value }));
    } catch (error) {
      // Chrome may have persisted the write before losing the acknowledgement.
      // A missing key is not confirmation of an explicitly saved blank model.
      if ((await readSettings(key))[key] !== value) throw error;
    }
  }

  function showConflict(key) {
    reloadModel.hidden = !conflicts.has(key);
    modelStatus.textContent = reloadModel.hidden ? "" :
      client.t("model_conflict", conflicts.get(key) || client.t("model_default"));
  }

  function acceptModel(key, value) {
    saved[key] = value;
    modelDrafts.delete(key);
    conflicts.delete(key);
    showModel();
  }

  function showModel() {
    const key = api.MODEL_KEYS[provider.value];
    const storedModel = saved[key];
    model.value = modelDrafts.get(key) ?? (api.validModel(storedModel) ? storedModel : "");
    model.setAttribute("list", `comment-ai-models-${provider.value}`);
    showConflict(key);
  }

  function render() {
    const disabled = busy || !saved;
    retry.hidden = Boolean(saved) || busy;
    connect.disabled = disabled;
    disconnect.disabled = disabled || !granted;
    provider.disabled = disabled;
    model.disabled = saveModel.disabled = reloadModel.disabled = disabled;
  }

  function storedProvider(values) {
    const value = values[api.KEY];
    return value === undefined || api.PROVIDERS.includes(value) ? value : null;
  }

  function setConnection(value) {
    saved[api.KEY] = value;
    connected = granted && value ? value : "";
  }

  function showConnected(changed = false) {
    const message = connected ? client.t("connected", api.PROVIDER_NAMES[connected]) :
      client.t(granted ? "permission_remaining" : "disconnected");
    status.textContent = changed ? client.t("connection_changed") + " " + message : message;
  }

  function connectionChanged(latest) {
    if (latest === saved[api.KEY]) return false;
    setConnection(latest);
    if (connected) {
      provider.value = connected;
      showModel();
    }
    showConnected(true);
    return true;
  }

  // Keep the final read and mutation together across settings tabs. Never
  // queue a stale click or hold a lock while waiting for consent or the CLI.
  function withSettingLock(key, output, change) {
    if (!globalThis.navigator?.locks) return change();
    return navigator.locks.request(key, { ifAvailable: true }, lock => {
      if (lock) return change();
      output.textContent = client.t("settings_busy");
    });
  }

  async function update(action, output = status, errorKey = "host_unavailable") {
    if (busy || (!saved && action !== loadSettings)) return;
    busy = true;
    render();
    try { await action(); }
    catch { output.textContent = client.t(errorKey); }
    finally { busy = false; render(); }
  }

  provider.addEventListener("change", showModel);
  model.addEventListener("input", () => {
    const key = api.MODEL_KEYS[provider.value];
    modelDrafts.set(key, model.value);
    showConflict(key);
  });
  reloadModel.addEventListener("click", () => update(async () => {
    const key = api.MODEL_KEYS[provider.value];
    acceptModel(key, await readModel(key));
  }, modelStatus, "model_reload_failed"));
  modelForm.addEventListener("submit", event => {
    event.preventDefault();
    return update(async () => {
      const key = api.MODEL_KEYS[provider.value];
      const next = model.value.trim();
      if (!api.PROVIDERS.includes(provider.value) || !api.validModel(next)) {
        modelStatus.textContent = client.errorText("invalid_model");
        return;
      }
      await withSettingLock(key, modelStatus, async () => {
        const latest = await readModel(key);
        const reviewed = conflicts.get(key) ?? (api.validModel(saved[key]) ? saved[key] : "");
        if (latest !== reviewed && latest !== next) {
          conflicts.set(key, latest);
          showConflict(key);
          return;
        }
        await saveSetting(key, next);
        acceptModel(key, next);
        modelStatus.textContent = client.t("model_saved", next || client.t("model_default"));
      });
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
    await withSettingLock(api.KEY, status, async () => {
      // Another tab may have disconnected while the helper was starting.
      granted = await bounded(() => chrome.permissions.contains(api.PERMISSION)) === true;
      if (!granted) {
        connected = "";
        status.textContent = client.errorText("permission_denied");
        return;
      }
      if (connectionChanged(storedProvider(await readSettings(api.KEY)))) return;
      await saveSetting(api.KEY, selected);
      setConnection(selected);
      showConnected();
    });
  }, status, "connection_failed"));

  async function disconnectProvider() {
    const latest = storedProvider(await readSettings(api.KEY));
    if (latest !== undefined) {
      if (connectionChanged(latest)) return;
      try { await bounded(() => chrome.storage.local.remove(api.KEY)); }
      catch { /* Confirm the saved CLI was cleared before revoking access. */ }
      const remaining = storedProvider(await readSettings(api.KEY));
      if (remaining !== undefined) {
        if (connectionChanged(remaining)) return;
        throw new Error("unavailable");
      }
    }
    setConnection(undefined);
    try { await bounded(() => chrome.permissions.remove(api.PERMISSION)); }
    catch { /* Check the actual grant in case Chrome already removed it. */ }
    try { granted = (await bounded(() => chrome.permissions.contains(api.PERMISSION))) !== false; }
    catch { granted = true; }
    showConnected();
  }

  disconnect.addEventListener("click", () =>
    update(() => withSettingLock(api.KEY, status, disconnectProvider), status, "disconnect_failed"));

  async function loadSettings() {
    const values = await readSettings([api.KEY, ...Object.values(api.MODEL_KEYS)]);
    granted = await bounded(() => chrome.permissions.contains(api.PERMISSION));
    if (typeof granted !== "boolean") throw new Error("unavailable");
    saved = values;
    setConnection(storedProvider(values));
    if (connected) provider.value = connected;
    showModel();
    showConnected();
  }

  const load = () => update(loadSettings, status, "settings_load_failed");
  retry.addEventListener("click", load);
  void load();
})();
