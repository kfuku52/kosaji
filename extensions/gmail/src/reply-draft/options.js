(function () {
  "use strict";
  const api = KosajiReplyDraft, form = document.querySelector("#reply-draft-settings"), status = document.querySelector("#reply-draft-status"), save = document.querySelector("#reply-draft-save");
  const { message: t } = KosajiI18n;
  const defaultInstructions = t("reply_draft_default_instructions");
  const modelAliases = new Set(["sonnet", "opus", "haiku", "fable", "auto"]);
  let saved, dirty = false, writing = false;
  let checkingZoom = false;
  function requestHelper(request, complete) {
    try {
      chrome.permissions.request({ permissions: ["nativeMessaging"] }, granted => {
        if (chrome.runtime.lastError || !granted) { complete(null, "native_permission_missing", true); return; }
        try {
          chrome.runtime.sendMessage({ channel: "kosaji-reply-draft", request }, result => {
            if (chrome.runtime.lastError) complete(null, "background_unavailable");
            else if (result?.ok === true) complete(result, null);
            else complete(null, typeof result?.error === "string" && result.error ? result.error : "invalid_output");
          });
        } catch { complete(null, "background_unavailable"); }
      });
    } catch { complete(null, "background_unavailable"); }
  }
  document.querySelector("#reply-draft-zoom-docs").addEventListener("click", () => { chrome.tabs.create({ url: "https://marketplace.zoom.us/develop/create" }); });
  for (const [action, type] of [["connect", "zoom_connect"], ["check", "zoom_status"], ["disconnect", "zoom_disconnect"]]) {
    document.querySelector(`#reply-draft-zoom-${action}`).addEventListener("click", () => {
      if (checkingZoom) return;
      const status = document.querySelector("#reply-draft-zoom-status"), client = document.querySelector("#reply-draft-zoom-client");
      const request = { version: 1, type, id: crypto.randomUUID() };
      if (type === "zoom_connect") {
        try { request.clientId = api.zoomClientId(client.value.trim()); }
        catch { status.textContent = t("reply_draft_enter_the_zoom_public_client_id"); return; }
      }
      checkingZoom = true;
      for (const name of ["connect", "check", "disconnect"]) document.querySelector(`#reply-draft-zoom-${name}`).disabled = true;
      client.disabled = true; status.textContent = type === "zoom_connect" ? t("reply_draft_authorize_the_zoom_connection_in_your") : t("reply_draft_checking_the_zoom_connection");
      function complete(result, error) {
        checkingZoom = false; client.disabled = false;
        for (const name of ["connect", "check", "disconnect"]) document.querySelector(`#reply-draft-zoom-${name}`).disabled = false;
        if (!error && result?.zoom?.connected) { status.textContent = t("reply_draft_connected_as_meetings_will_be_created", result.zoom.email); return; }
        if (!error && result?.zoom?.connected === false) { status.textContent = type === "zoom_disconnect" ? t("reply_draft_credentials_were_removed_from_your_mac") : t("reply_draft_disconnected_enter_the_public_client_id"); return; }
        const messages = { zoom_auth_required: t("reply_draft_reconnect_to_zoom"), zoom_access_denied: t("reply_draft_check_the_three_required_zoom_app"), zoom_storage_failed: t("reply_draft_check_your_mac_keychain_and_storage"), zoom_busy: t("reply_draft_wait_for_the_other_zoom_action"), native_permission_missing: t("reply_draft_allow_the_mac_helper_connection"), timeout: t("reply_draft_the_connection_timed_out_try_again") };
        status.textContent = error === "background_unavailable" ? t("reply_draft_could_not_start_kosajis_connection_check")
          : Object.hasOwn(messages, error) ? messages[error] : t("reply_draft_could_not_connect_to_zoom_check");
      }
      requestHelper(request, complete);
    });
  }
  let catalog = null, checkingModels = false;
  const modelsCheck = document.querySelector("#reply-draft-models-check"), modelsStatus = document.querySelector("#reply-draft-models-status");
  function showHelperUpdate(event) {
    event.preventDefault();
    const instructions = document.querySelector("#reply-draft-helper-update");
    instructions.open = true;
    instructions.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  document.querySelector("#reply-draft-models-docs").addEventListener("click", () => {
    chrome.tabs.create({ url: "https://docs.github.com/en/copilot/reference/ai-models/supported-models#supported-ai-models-per-copilot-plan" });
  });
  document.querySelector("#reply-draft-gmail-docs").addEventListener("click", () => {
    chrome.tabs.create({ url: "https://github.com/googleworkspace/cli/blob/v0.16.0/README.md#authentication" });
  });
  document.querySelector("#reply-draft-gmail-check").addEventListener("click", () => {
    const button = document.querySelector("#reply-draft-gmail-check"), status = document.querySelector("#reply-draft-gmail-status");
    if (button.disabled) return;
    button.disabled = true; status.replaceChildren(); status.textContent = t("reply_draft_checking_the_gmail_attachment_connection");
    function complete(result, code) {
      button.disabled = false;
      if (!code && typeof result?.gmail?.email === "string") { status.textContent = t("reply_draft_connected_as_you_can_search_attachments", result.gmail.email); return; }
      const messages = {
        background_unavailable: t("reply_draft_could_not_start_kosajis_connection_check"),
        gmail_cli_missing: t("reply_draft_install_google_workspace_cli"),
        gmail_auth_required: t("reply_draft_set_up_read_only_gmail_access"),
        gmail_access_denied: t("reply_draft_check_that_the_gmail_api_is"),
        native_permission_missing: t("reply_draft_allow_the_mac_helper_connection"),
        invalid_request: t("reply_draft_update_kosaji_and_the_mac_helper"),
        invalid_output: t("calendar_reason_helper_update_required")
      };
      status.textContent = t("reply_draft_disconnected", Object.hasOwn(messages, code) ? messages[code] : t("reply_draft_check_the_mac_helper_and_gmail"));
      const link = document.createElement("a"); link.href = "#reply-draft-gmail-setup"; link.className = "helper-update-link"; link.textContent = t("reply_draft_gmail_connection_setup");
      link.addEventListener("click", event => { event.preventDefault(); const details = document.querySelector("#reply-draft-gmail-setup"); details.open = true; details.scrollIntoView({ behavior: "smooth", block: "start" }); }); status.append(link);
    }
    requestHelper({ version: 1, type: "gmail_status", id: crypto.randomUUID() }, complete);
  });
  function write(next) {
    writing = true; save.disabled = true;
    for (const field of form.elements) field.disabled = true;
    function complete(result) {
      writing = false; save.disabled = false;
      for (const field of form.elements) field.disabled = false;
      modelsCheck.disabled = checkingModels;
      if (result?.ok !== true) {
        if (result?.error === "settings_conflict") { save.disabled = true; status.textContent = t("reply_draft_settings_changed_on_another_page_copy"); }
        else status.textContent = t("reply_draft_could_not_save_try_again");
        return;
      }
      saved = next; dirty = false; fill(saved); status.textContent = t("reply_draft_saved_the_gmail_buttons_will_update");
    }
    try {
      chrome.runtime.sendMessage({ channel: "kosaji-reply-draft-settings", expected: saved, next },
        result => complete(chrome.runtime.lastError ? null : result));
    } catch { complete(null); }
  }
  function option(value, label) {
    const item = document.createElement("option"); item.value = value; item.textContent = label; return item;
  }
  function modelChoices(provider) {
    const choices = api.MODELS[provider].map(choice => modelAliases.has(choice.id)
      ? { ...choice, label: t(`reply_draft_model_${choice.id}`) } : choice);
    if (provider === "copilot" && catalog) {
      const listed = new Set(choices.map(choice => choice.id));
      for (const item of catalog.values()) if (!listed.has(item.id)) choices.push(item);
    }
    return choices;
  }
  function availability(id) {
    if (!catalog) return { label: t("reply_draft_access_unknown"), state: "unknown" };
    const entry = catalog.get(id);
    if (entry?.available === null) return { label: t("reply_draft_access_unknown"), state: "unknown" };
    return entry?.available ? { label: t("reply_draft_available"), state: "available" } : { label: t("reply_draft_unavailable"), state: "unavailable" };
  }
  function fillModels(provider, selected) {
    const select = document.querySelector(`#reply-draft-${provider}-model`), choices = modelChoices(provider);
    if (selected && !choices.some(choice => choice.id === selected)) choices.push({ id: selected, label: t("reply_draft_previously_selected_model", selected) });
    select.replaceChildren(option("", t("reply_draft_cli_default")), ...choices.map(choice => option(choice.id, provider === "copilot" ? `${choice.label} — ${availability(choice.id).label}` : choice.label)));
    select.value = selected;
  }
  function showAvailability() {
    const selected = document.querySelector("#reply-draft-copilot-model").value, summary = document.querySelector("#reply-draft-copilot-selected"), choices = modelChoices("copilot");
    const access = availability(selected);
    summary.dataset.availability = selected ? access.state : "unknown";
    summary.textContent = selected ? t("reply_draft_selected_model", access.label, catalog && access.state === "unavailable" ? t("reply_draft_unavailable_for_this_account_and_cli") : "") : t("reply_draft_cli_default_lets_the_cli_choose");
    if (selected && !choices.some(choice => choice.id === selected)) choices.push({ id: selected, label: t("reply_draft_previously_selected_model", selected) });
    document.querySelector("#reply-draft-models-list").replaceChildren(...choices.map(choice => {
      const row = document.createElement("tr"), name = document.createElement("td"), state = document.createElement("td"), plans = document.createElement("td"), value = availability(choice.id);
      name.textContent = choice.label; state.textContent = value.label; state.dataset.availability = value.state;
      plans.textContent = choice.id === "auto" ? t("reply_draft_all_plans")
        : choice.id === "claude-sonnet-4.6" ? t("reply_draft_annual_plans")
          : api.COPILOT_PLANS[choice.id] || t("reply_draft_see_the_official_model_list");
      row.append(name, state, plans); return row;
    }));
  }
  function fillEffort(provider, selected) {
    const model = document.querySelector(`#reply-draft-${provider}-model`).value, select = document.querySelector(`#reply-draft-${provider}-effort`), note = document.querySelector(`#reply-draft-${provider}-note`);
    const choices = api.effortChoices(provider, model);
    select.replaceChildren(option("", t("reply_draft_cli_default")), ...choices.map(effort => option(effort, t(`reply_draft_effort_${effort}`))));
    select.value = choices.includes(selected) ? selected : "";
    note.textContent = provider === "copilot" && model === "auto" ? t("reply_draft_auto_lets_the_cli_choose_the")
      : model && !api.MODELS[provider].some(choice => choice.id === model) ? t("reply_draft_the_saved_model_is_not_on")
        : !choices.length ? t("reply_draft_this_model_does_not_support_setting") : "";
  }
  function fill(value) {
    document.querySelector("#reply-draft-enabled").checked = value.enabled;
    document.querySelector("#reply-draft-provider").value = value.provider;
    document.querySelector("#reply-draft-instructions").value = value.instructions === api.DEFAULTS.instructions
      ? defaultInstructions : value.instructions;
    for (const p of Object.keys(api.PROVIDERS)) {
      fillModels(p, value.models[p]); fillEffort(p, value.efforts[p]);
    }
    showAvailability();
  }
  for (const p of Object.keys(api.PROVIDERS)) document.querySelector(`#reply-draft-${p}-model`).addEventListener("change", () => {
    fillEffort(p, document.querySelector(`#reply-draft-${p}-effort`).value); if (p === "copilot") showAvailability();
  });
  modelsCheck.addEventListener("click", () => {
    if (checkingModels) return;
    checkingModels = true; modelsCheck.disabled = true; catalog = null;
    fillModels("copilot", document.querySelector("#reply-draft-copilot-model").value); showAvailability();
    modelsStatus.replaceChildren();
    modelsStatus.textContent = t("reply_draft_checking_which_copilot_models_are_available");
    function complete(result, code) {
      checkingModels = false; modelsCheck.disabled = writing;
      if (code && !["not_authenticated", "cli_missing", "host_not_found", "host_forbidden", "native_api_unavailable", "native_permission_missing", "timeout", "invalid_output", "invalid_request", "cli_failed", "too_large", "busy", "host_unavailable", "host_start_failed", "background_unavailable"].includes(code)) code = "invalid_output";
      if (!code) { try { catalog = new Map(api.modelCatalog(result?.models).map(item => [item.id, item])); } catch { code = "invalid_output"; } }
      fillModels("copilot", document.querySelector("#reply-draft-copilot-model").value); showAvailability();
      if (code) {
        const messages = {
          background_unavailable: t("reply_draft_could_not_start_kosajis_connection_check"),
          not_authenticated: t("reply_draft_sign_in_to_copilot_cli_and"),
          cli_missing: t("reply_draft_install_copilot_cli_and_check_again"),
          host_not_found: t("reply_draft_install_the_mac_helper_and_check"),
          host_forbidden: t("reply_draft_register_this_extension_id_with_the"),
          native_api_unavailable: t("reply_draft_reload_kosaji_reopen_settings_and_check"),
          native_permission_missing: t("reply_draft_grant_permission_to_connect_to_the"),
          invalid_request: t("reply_draft_reload_kosaji_reopen_settings_and_check_2"),
          invalid_output: t("reply_draft_could_not_read_the_model_list"),
          busy: t("reply_draft_another_reply_or_model_check_is"),
          timeout: t("reply_draft_the_check_timed_out_check_your")
        };
        modelsStatus.textContent = t("reply_draft_unchecked", messages[code] || t("reply_draft_update_copilot_cli_and_the_mac"), code);
        if (["invalid_output", "invalid_request", "cli_failed", "cli_missing", "host_not_found", "host_forbidden", "host_unavailable", "host_start_failed"].includes(code)) {
          const link = document.createElement("a");
          link.href = "#reply-draft-helper-update"; link.className = "helper-update-link"; link.textContent = t("reply_draft_update_the_mac_helper");
          link.addEventListener("click", showHelperUpdate);
          modelsStatus.append(link);
        }
      } else modelsStatus.textContent = t("reply_draft_checked_models_are_available_for_this", [...catalog.values()].filter(item => item.available).length);
    }
    requestHelper({ version: 1, type: "models", provider: "copilot", id: crypto.randomUUID() }, complete);
  });
  document.querySelector("#reply-draft-extension-id").textContent = chrome.runtime.id;
  document.querySelector("#reply-draft-helper-command").textContent = `npm run reply-draft:install-host -- ${chrome.runtime.id}`;
  function loadFailed() {
    save.disabled = true;
    status.textContent = t("reply_draft_could_not_load_settings_reopen_this");
  }
  function applyStored(value) {
    const initial = !saved;
    try { saved = api.settings(value); }
    catch { loadFailed(); return; }
    save.disabled = dirty;
    if (dirty) {
      status.textContent = t("reply_draft_settings_changed_on_another_page_copy_2");
    } else {
      fill(saved);
      if (initial) status.textContent = t("reply_draft_settings_are_saved_in_chrome_on");
    }
  }
  save.disabled = true;
  try {
    chrome.storage.local.get(api.KEY, values => {
      const error = chrome.runtime.lastError;
      if (saved) return;
      if (error || !values || typeof values !== "object" || Array.isArray(values)) { loadFailed(); return; }
      applyStored(values[api.KEY]);
    });
  } catch { loadFailed(); }
  form.addEventListener("input", () => { dirty = true; });
  form.addEventListener("change", () => { dirty = true; });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes[api.KEY] && !writing) applyStored(changes[api.KEY].newValue);
  });
  form.addEventListener("submit", event => {
    event.preventDefault(); if (!saved || save.disabled) return;
    const instructions = document.querySelector("#reply-draft-instructions").value;
    const next = api.settings({ enabled: document.querySelector("#reply-draft-enabled").checked, provider: document.querySelector("#reply-draft-provider").value,
      instructions: saved.instructions === api.DEFAULTS.instructions && instructions === defaultInstructions
        ? api.DEFAULTS.instructions : instructions,
      models: Object.fromEntries(Object.keys(api.PROVIDERS).map(p => [p, document.querySelector(`#reply-draft-${p}-model`).value])),
      efforts: Object.fromEntries(Object.keys(api.PROVIDERS).map(p => [p, document.querySelector(`#reply-draft-${p}-effort`).value])) });
    if (Object.values(next.models).some(model => /^-/.test(model) || /[\x00-\x1f]/.test(model))) { status.textContent = t("reply_draft_check_the_model_name"); return; }
    write(next);
  });
  const check = document.querySelector("#reply-draft-check");
  check.addEventListener("click", () => {
    if (check.disabled) return;
    check.disabled = true;
    const connection = document.querySelector("#reply-draft-connection");
    connection.textContent = t("reply_draft_checking");
    requestHelper({ version: 1, type: "status", id: crypto.randomUUID() }, (result, error, denied) => {
      check.disabled = false;
      if (denied) { connection.textContent = t("reply_draft_permission_to_connect_to_the_mac"); return; }
      const providers = Object.keys(api.PROVIDERS);
      if (error || !providers.some(p => typeof result?.providers?.[p] === "boolean")
        || providers.some(p => result.providers[p] !== undefined && typeof result.providers[p] !== "boolean")) {
        const messages = {
          native_api_unavailable: t("reply_draft_permission_was_granted_reload_kosaji_at"),
          native_permission_missing: t("reply_draft_permission_to_connect_to_the_mac_2"),
          permission_check_failed: t("reply_draft_error_permission_check_failed"),
          host_not_found: t("reply_draft_the_mac_helper_registration_was_not"),
          host_forbidden: t("reply_draft_this_extension_id_is_not_authorized"),
          host_start_failed: t("reply_draft_could_not_start_the_mac_helper"),
          host_exited: t("reply_draft_the_mac_helper_stopped_before_responding"),
          host_io_error: t("reply_draft_communication_with_the_mac_helper_stopped"),
          background_unavailable: t("reply_draft_could_not_start_kosajis_connection_check")
        };
        const code = Object.hasOwn(messages, error) || ["busy", "timeout"].includes(error) ? error : "unknown";
        connection.textContent = `${messages[code] || t("reply_draft_could_not_connect_to_the_mac")}（${code}）`;
        return;
      }
      connection.textContent = Object.entries(api.PROVIDERS).map(([p, name]) => {
        const found = result.providers[p];
        return `${name}: ${found === undefined ? t("reply_draft_access_unknown") : found ? t("reply_draft_found") : t("reply_draft_not_installed")}`;
      }).join(" ／ ") + " " + t("reply_draft_check_sign_in_separately_in_each");
    });
  });
})();
