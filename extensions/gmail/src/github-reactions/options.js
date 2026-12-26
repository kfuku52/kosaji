(function () {
  "use strict";
  const api = KosajiGitHub, t = KosajiI18n.message;
  const field = name => document.getElementById("github-" + name);
  const check = field("check"), save = field("save"), enabled = field("enabled");
  const auto = field("auto"), counts = field("counts"), status = field("status"), login = field("account");
  const reload = field("reload");
  let saved, verified, busy = false, conflict = false;
  function render() {
    const locked = busy || !saved || conflict;
    check.disabled = auto.disabled = counts.disabled = locked;
    enabled.disabled = locked || (!verified && !saved.enabled);
    save.disabled = locked || (enabled.checked && !verified);
    reload.disabled = busy;
    reload.hidden = !conflict && (busy || !!saved);
    reload.textContent = conflict ? t("github_discard_reload") : t("github_retry_load");
    login.textContent = verified ? "@" + verified.login : "—";
  }
  function load(settings) {
    saved = settings;
    verified = settings.account;
    enabled.checked = saved.enabled;
    auto.checked = saved.auto;
    counts.checked = saved.counts;
  }
  async function readSettings() {
    if (busy) return;
    busy = true;
    render();
    let timer;
    try {
      const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), 15000); });
      const values = await Promise.race([chrome.storage.local.get(api.KEY), limit]);
      load(api.settings(values[api.KEY]));
      conflict = false;
      status.textContent = "";
    } catch {
      status.textContent = t("status_could_not_load_settings");
    } finally {
      clearTimeout(timer);
      busy = false;
      render();
    }
  }
  async function perform(action) {
    if (busy || !saved || conflict) return;
    busy = true;
    render();
    status.textContent = "…";
    try {
      const request = { channel: api.CHANNEL, action };
      if (action === "status") {
        if (!await chrome.permissions.request({ permissions: ["nativeMessaging"] })) throw new Error("permission");
      } else {
        request.expected = saved;
        request.next = { enabled: enabled.checked, account: enabled.checked ? verified : null, auto: auto.checked, counts: counts.checked };
      }
      const result = await chrome.runtime.sendMessage(request);
      if (!result?.ok) throw new Error(result?.error || "helper");
      if (action === "status") {
        if (saved.enabled && result.account.id !== saved.account.id) throw new Error("mismatch");
        verified = result.account;
        status.textContent = t("github_verified");
      } else {
        load(result.settings);
        status.textContent = t("reply_draft_saved_the_gmail_buttons_will_update");
      }
    } catch (error) {
      if (action === "status" || error.message === "mismatch") verified = null;
      conflict = error.message === "conflict";
      status.textContent = conflict ? t("github_settings_conflict") : t(api.errorKey(error.message));
    } finally {
      busy = false;
      render();
    }
  }
  check.addEventListener("click", () => perform("status"));
  save.addEventListener("click", () => perform("save"));
  enabled.addEventListener("change", render);
  reload.addEventListener("click", readSettings);
  void readSettings();
})();
