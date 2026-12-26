(() => {
  "use strict";

  const DOCUMENT_ID = /^[A-Za-z0-9_-]{10,256}$/;
  const STATE = /^[A-Za-z0-9_-]{32,128}$/;
  const MIME_TYPE = "application/vnd.google-apps.document";
  const MAX_DOCUMENTS = 32;
  const PICKER_TIMEOUT_MS = 15_000;
  const RECOVERY_HINT_MS = 30_000;
  const messages = {
    en: {
      title: "Kosaji Cite — Select documents",
      single: "Choose one Google Doc to grant per-file access.",
      multiple: `Choose up to ${MAX_DOCUMENTS} Google Docs to grant per-file access.`,
      loading: "Loading Google Drive Picker…",
      ready: "Kosaji keeps access to previously selected documents.",
      opening: "Opening the selected Google Doc…",
      openingMany: "Opening the selected Google Docs…",
      cancelled: "No document was selected.",
      failed: "Google Drive Picker could not complete the selection.",
      invalid: "This Picker request is invalid. Close this window and try again.",
      retry: "Picker not responding? Close and try again",
      privacy: "The short-lived Google token stays in this browser window and is sent only to Google. Kosaji returns only the selected document IDs to the extension.",
    },
    ja: {
      title: "Kosaji Cite — 文書の選択",
      single: "アクセスを許可する Google ドキュメントを 1 件選択してください。",
      multiple: `アクセスを許可する Google ドキュメントを最大 ${MAX_DOCUMENTS} 件選択してください。`,
      loading: "Google Drive のファイル選択画面を読み込んでいます…",
      ready: "以前に選択した文書へのアクセス権は維持されます。",
      opening: "選択した文書を開いています…",
      openingMany: "選択した複数の文書を開いています…",
      cancelled: "文書は選択されませんでした。",
      failed: "文書を選択できませんでした。",
      invalid: "文書の選択リクエストが無効です。この画面を閉じてやり直してください。",
      retry: "応答がない場合は画面を閉じてやり直す",
      privacy: "Google の一時トークンはこの画面でのみ扱い、Google にだけ送信します。拡張機能に返すのは、選択した文書の ID のみです。",
    },
  };
  const status = document.querySelector("#status");
  const recovery = document.querySelector("#picker-recovery");
  let request;
  let copy = messages.en;
  let completed = false;
  let recoveryTimeout;

  recovery.addEventListener("click", () => finish({ error: "unavailable" }));

  try {
    const parameters = new URLSearchParams(location.hash.slice(1));
    history.replaceState(null, "", `${location.pathname}${location.search}`);
    const locale = pickerLocale(parameters.get("hl"));
    const language = locale === "ja" ? "ja" : "en";
    copy = messages[language];
    document.documentElement.lang = language;
    document.title = copy.title;
    recovery.textContent = copy.retry;
    document.querySelector(".privacy-note").textContent = copy.privacy;
    request = readRequest(parameters, locale);
    validateConfiguration(globalThis.kosajiPickerConfig);
    document.querySelector("#instructions").textContent = request.multiselect ? copy.multiple : copy.single;
    status.textContent = copy.loading;
  } catch {
    showError(copy.invalid);
    return;
  }

  const timeout = setTimeout(() => {
    finish({ error: "unavailable" });
  }, PICKER_TIMEOUT_MS);

  loadGooglePickerApi();

  function loadGooglePickerApi() {
    const script = document.createElement("script");
    script.src = "https://apis.google.com/js/api.js";
    script.async = true;
    script.referrerPolicy = "strict-origin";
    script.addEventListener("load", () => {
      if (completed) return;
      if (!globalThis.gapi?.load) {
        pickerUnavailable();
        return;
      }
      try {
        globalThis.gapi.load("picker", { callback: showPicker, onerror: pickerUnavailable });
      } catch {
        pickerUnavailable();
      }
    }, { once: true });
    script.addEventListener("error", pickerUnavailable, { once: true });
    document.head.append(script);
  }

  function showPicker() {
    if (completed) return;
    const pickerApi = globalThis.google?.picker;
    if (!pickerApi) {
      pickerUnavailable();
      return;
    }
    try {
      const view = new pickerApi.DocsView()
        .setMimeTypes(MIME_TYPE)
        .setMode(pickerApi.DocsViewMode.LIST);
      const builder = new pickerApi.PickerBuilder()
        .addView(view)
        .setOAuthToken(request.oauthToken)
        .setDeveloperKey(globalThis.kosajiPickerConfig.developerKey)
        .setAppId(globalThis.kosajiPickerConfig.appId)
        .setOrigin(location.origin)
        .setLocale(request.locale)
        .setSelectableMimeTypes(MIME_TYPE)
        .setCallback(pickerCallback)
        .setSize(Math.min(1000, innerWidth), Math.min(650, innerHeight));
      if (request.multiselect) builder.enableFeature(pickerApi.Feature.MULTISELECT_ENABLED).setMaxItems(MAX_DOCUMENTS);
      const picker = builder.build();
      clearTimeout(timeout);
      status.textContent = copy.ready;
      picker.setVisible(true);
      if (!completed) {
        recoveryTimeout = setTimeout(() => {
          if (!completed) recovery.hidden = false;
        }, RECOVERY_HINT_MS);
      }
    } catch {
      pickerUnavailable();
    }
  }

  function pickerCallback(data) {
    const pickerApi = globalThis.google?.picker;
    if (!pickerApi || completed) return;
    if (data?.action === pickerApi.Action.CANCEL) {
      finish({ error: "cancelled" });
      return;
    }
    if (data?.action === pickerApi.Action.ERROR) {
      finish({ error: "unavailable" });
      return;
    }
    if (data?.action !== pickerApi.Action.PICKED) return;
    const documents = Array.isArray(data.docs) ? data.docs : [];
    if (documents.length < 1 || documents.length > (request.multiselect ? MAX_DOCUMENTS : 1)) {
      finish({ error: "invalid_selection" });
      return;
    }
    const ids = new Set();
    for (const selected of documents) {
      const id = selected?.id;
      if (typeof id !== "string" || !DOCUMENT_ID.test(id) || ids.has(id)
        || (selected.mimeType ?? selected[pickerApi.Document.MIME_TYPE]) !== MIME_TYPE) {
        finish({ error: "invalid_selection" });
        return;
      }
      ids.add(id);
    }
    finish({ documentIds: [...ids] });
  }

  function pickerUnavailable() {
    finish({ error: "unavailable" });
  }

  function finish(result) {
    if (completed) return;
    completed = true;
    clearTimeout(timeout);
    clearTimeout(recoveryTimeout);
    recovery.hidden = true;
    const callback = new URL(request.redirectUri);
    callback.searchParams.set("state", request.state);
    request = undefined;
    if (result.documentIds) {
      for (const documentId of result.documentIds) callback.searchParams.append("document_id", documentId);
      status.textContent = result.documentIds.length === 1 ? copy.opening : copy.openingMany;
    } else {
      callback.searchParams.set("error", result.error ?? "unavailable");
      status.textContent = result.error === "cancelled" ? copy.cancelled : copy.failed;
    }
    location.replace(callback.toString());
  }

  function pickerLocale(value) {
    return typeof value === "string" && /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(value)
      ? value.split("-")[0].toLowerCase()
      : "en";
  }

  function readRequest(parameters, locale) {
    const allowed = new Set(["access_token", "redirect_uri", "state", "hl", "multiselect"]);
    if ([...parameters.keys()].some((key) => !allowed.has(key))) throw new Error("unexpected");
    for (const key of ["access_token", "redirect_uri", "state", "hl"]) {
      if (parameters.getAll(key).length !== 1) throw new Error("missing-or-duplicate");
    }
    const oauthToken = parameters.get("access_token");
    const redirectUri = parameters.get("redirect_uri");
    const state = parameters.get("state");
    const multiValues = parameters.getAll("multiselect");
    if (multiValues.length > 1 || (multiValues.length === 1 && multiValues[0] !== "1")) throw new Error("multiselect");
    if (typeof oauthToken !== "string" || oauthToken.length < 16 || oauthToken.length > 4096) {
      throw new Error("token");
    }
    if (typeof redirectUri !== "string" || !allowedCallback(redirectUri)) {
      throw new Error("redirect");
    }
    if (typeof state !== "string" || !STATE.test(state)) throw new Error("state");
    return { oauthToken, redirectUri, state, locale, multiselect: multiValues.length === 1 };
  }

  function allowedCallback(value) {
    try {
      const callback = new URL(value);
      return globalThis.kosajiPickerConfig?.callbackUrls?.includes(callback.toString())
        && callback.protocol === "https:"
        && callback.username === ""
        && callback.password === ""
        && callback.search === ""
        && callback.hash === "";
    } catch {
      return false;
    }
  }

  function validateConfiguration(value) {
    if (
      !value
      || typeof value.developerKey !== "string"
      || !/^AIza[A-Za-z0-9_-]{35}$/.test(value.developerKey)
      || typeof value.appId !== "string"
      || !/^[1-9][0-9]{5,30}$/.test(value.appId)
      || !Array.isArray(value.callbackUrls)
      || value.callbackUrls.length !== 1
      || !/^https:\/\/[a-p]{32}\.chromiumapp\.org\/picker$/.test(value.callbackUrls[0])
    ) {
      throw new Error("configuration");
    }
  }

  function showError(message) {
    completed = true;
    status.textContent = message;
  }
})();
