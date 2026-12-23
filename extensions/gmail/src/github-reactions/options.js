(function () {
  "use strict";
  const api = KosajiGitHub, t = KosajiI18n.message;
  const field = name => document.getElementById("github-" + name);
  const check = field("check"), save = field("save"), enabled = field("enabled");
  const auto = field("auto"), counts = field("counts"), status = field("status"), login = field("account");
  let saved, verified, busy = false;
  function render() {
    check.disabled = busy;
    enabled.disabled = busy || (!verified && !saved.enabled);
    auto.disabled = counts.disabled = busy;
    save.disabled = busy || (enabled.checked && !verified);
    login.textContent = verified ? "@" + verified.login : "—";
  }
  function load(settings) {
    saved = settings;
    verified = settings.account;
    enabled.checked = saved.enabled;
    auto.checked = saved.auto;
    counts.checked = saved.counts;
    render();
  }
  async function perform(action) {
    if (busy || !saved) return;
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
      status.textContent = t(api.errorKey(error.message));
    } finally {
      busy = false;
      render();
    }
  }
  check.addEventListener("click", () => perform("status"));
  save.addEventListener("click", () => perform("save"));
  enabled.addEventListener("change", render);
  chrome.storage.local.get(api.KEY).then(values => load(api.settings(values[api.KEY])))
    .catch(() => { status.textContent = t("status_could_not_load_settings"); });
})();
