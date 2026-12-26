(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.KosajiCalendar = api;
})(globalThis, function () {
  "use strict";
  const QUERY = "in:anywhere label:Calendar -label:Calendared -in:spam -in:trash";
  const DEFAULTS = Object.freeze({ enabled: false, account: "", calendarAccount: "", calendarId: "", timezone: "Asia/Tokyo", intervalMinutes: 10 });
  const REASONS = Object.freeze({
    auth_required: "Googleへの接続・再認可が必要です。", access_denied: "必要なGoogle権限またはカレンダーの所有者権限がありません。",
    account_mismatch: "接続アカウントが設定または表示中のGmailと一致しません。", unavailable: "Googleへ接続できません。次回に再確認します。",
    account_locked: "登録記録があるため、アカウントと登録先は変更できません。別の接続先には独立した移行が必要です。",
    disabled: "予定登録は無効です。", busy: "別の予定登録処理が進行中です。", settings_conflict: "別の画面で設定が更新されました。再読込してください。",
    storage_failed: "Macの状態保存先またはキーチェーンを確認してください。", helper_update_required: "Mac補助プログラムを更新し、Kosajiを再読み込みしてください。",
    helper_unavailable: "Mac補助プログラムと予定登録サービスのインストールを確認してください。", invalid_request: "設定値または補助プログラムのバージョンを確認してください。",
    ambiguous: "日程を一意に確定できません。", past_only: "過去または完了した予定だけのため保留しています。", no_events: "登録できる確定予定がありません。",
    not_requested: "このメールにはCalendarラベルがなく、まだ登録依頼になっていません。「今すぐ処理・再試行」で登録依頼を開始できます。",
    already_registered: "このメールはCalendaredラベル付きです。新規の予定は作成していません。",
    changed_or_cancelled: "同じ予定の変更・取消は手動確認が必要です。", likely_duplicate: "既存予定との同一性を確認してください。", multiple_matches: "一致する既存予定が複数あります。",
    source_changed: "処理開始後にメールの内容・構成が変わりました。", authorization_revoked: "登録依頼のCalendarラベルが外れたか、メールが移動・削除されました。",
    invalid_source: "Gmailのメールまたはラベルを正しく読み取れません。元のメールを確認して再試行してください。",
    invalid_calendar: "カレンダーの予定一覧を確認できません。時間をおいて再試行してください。",
    plan_changed: "準備済みの登録内容と再抽出結果が異なります。", event_changed: "記録された予定が変更・削除されています。", verification_failed: "登録した予定の再読込・内容検証が完了していません。",
    label_pending: "Calendar登録済み・Gmailラベルの切替未完了。再実行で確認・再開します。", too_large: "安全に処理できるメール量または20予定の上限を超えています。",
    invalid_plan: "AIの抽出結果または根拠を検証できません。", invalid_output: "AI CLIの出力を検証できません。モデルと補助プログラムを確認してください。", model_unavailable: "選択したAIモデルを利用できません。返信ドラフトのモデル設定を変更し、予定登録設定を再保存してください。", cli_missing: "選択したAI CLIが見つかりません。", cli_failed: "AI CLIの認証・実行設定を確認してください。",
    not_authenticated: "予定登録に使うAI CLIへの再ログインが必要です。ログインしてから再試行してください。",
    timeout: "処理が時間切れになりました。登録記録を確認して再開します。", migration_required: "既存の登録記録をMac補助プログラムで照合してから有効にしてください。",
    legacy_busy: "以前の登録処理に実行中・未完了の書込みまたは照合処理があります。元の所有者による確認が必要です。", migration_unavailable: "旧状態の書込みゲート・停止状態を確認できません。",
    legacy_event_changed: "旧登録記録と実カレンダーが一致しません。", stopped: "サービスを停止しました。"
  });
  function fail() { throw new Error("invalid_request"); }
  function validThreadId(value) { return typeof value === "string" && /^[a-zA-Z0-9_-]{1,200}$/.test(value); }
  function email(value) { return typeof value === "string" && value.length <= 320 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value); }
  function settings(value) {
    if (!value || Object.keys(value).some(k => !Object.hasOwn(DEFAULTS, k)) || typeof value.enabled !== "boolean" || !email(value.account)
      || !email(value.calendarAccount === undefined ? value.account : value.calendarAccount) || !email(value.calendarId)
      || !Number.isInteger(value.intervalMinutes) || value.intervalMinutes < 5 || value.intervalMinutes > 1440 || typeof value.timezone !== "string" || value.timezone.length > 100) fail();
    try { new Intl.DateTimeFormat("en", { timeZone: value.timezone }); } catch { fail(); }
    return { ...value, account: value.account.toLowerCase(), calendarAccount: (value.calendarAccount || value.account).toLowerCase() };
  }
  function ai(value) {
    if (!value || !["codex", "claude", "copilot"].includes(value.provider) || typeof value.model !== "string" || value.model.length > 100 || /^-/.test(value.model) || /[\x00-\x1f]/.test(value.model)
      || !["", "low", "medium", "high", "xhigh", "max"].includes(value.effort) || Object.keys(value).some(k => !["provider", "model", "effort"].includes(k))) fail();
    return { provider: value.provider, model: value.model, effort: value.effort };
  }
  function validate(value) {
    if (!value || value.version !== 1 || value.type !== "calendar" || typeof value.id !== "string" || !/^[a-zA-Z0-9-]{1,80}$/.test(value.id)) fail();
    if (typeof value.action !== "string") fail();
    const fields = { status: ["threadId"], check: [], run: ["threadId"], preview: ["threadId"], save: ["settings", "revision", "ai"], connect: ["clientId", "clientSecret", "role"], disconnect: [], migrate: ["legacyRepo", "legacyState"], ai: ["ai"] }[value.action];
    if (!Array.isArray(fields) || Object.keys(value).some(k => !["version", "type", "id", "action", "expectedAccount", ...fields].includes(k)) || value.expectedAccount !== undefined && !email(value.expectedAccount)) fail();
    if (value.threadId !== undefined && !validThreadId(value.threadId)) fail();
    if (value.action === "save") { settings(value.settings); if (!Number.isSafeInteger(value.revision) || value.revision < 0) fail(); ai(value.ai); }
    if (value.action === "ai") ai(value.ai);
    if (value.action === "connect" && (!["gmail", "calendar"].includes(value.role) || typeof value.clientId !== "string" || !/^[a-zA-Z0-9_-]+\.apps\.googleusercontent\.com$/.test(value.clientId) || value.clientId.length > 250 || typeof value.clientSecret !== "string" || value.clientSecret.length > 250 || /[\x00-\x20]/.test(value.clientSecret))) fail();
    if (value.action === "migrate" && [value.legacyRepo, value.legacyState].some(p => typeof p !== "string" || !p.startsWith("/") || p.length > 2000 || /[\x00-\x1f]/.test(p))) fail();
    return value;
  }
  function reason(code) { return REASONS[code] || "処理を完了できません。接続とMac補助プログラムを確認してください。"; }
  function eventDetails(value) {
    if (!value || typeof value.title !== "string" || value.title.length > 240 || typeof value.location !== "string" || value.location.length > 300
      || typeof value.allDay !== "boolean" || typeof value.timezone !== "string" || value.timezone.length > 100 || typeof value.url !== "string" || value.url.length > 2048) fail();
    try {
      const url = new URL(value.url);
      if (url.protocol !== "https:" || !["www.google.com", "calendar.google.com"].includes(url.hostname) || !url.pathname.startsWith("/calendar/") || url.username || url.password || url.port) fail();
      new Intl.DateTimeFormat("ja-JP", { timeZone: value.timezone });
    } catch { fail(); }
    for (const time of [value.start, value.end]) {
      if (typeof time !== "string" || !(value.allDay ? /^\d{4}-\d\d-\d\d$/ : /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/).test(time)
        || !Number.isFinite(Date.parse(time)) || new Date(time.slice(0, 10)).toISOString().slice(0, 10) !== time.slice(0, 10)) fail();
    }
    if (Date.parse(value.end) <= Date.parse(value.start)) fail();
    return { title: value.title, start: value.start, end: value.end, allDay: value.allDay, timezone: value.timezone, location: value.location, url: value.url };
  }
  function response(value) {
    if (!value || value.protocol !== 1 || !Number.isSafeInteger(value.revision) || value.revision < 0 || !Array.isArray(value.requests) || value.requests.length > 200) fail();
    const config = value.settings?.account === "" && value.settings?.calendarId === "" && value.settings?.enabled === false ? { ...DEFAULTS } : settings(value.settings);
    const code = value => { if (value == null) return null; if (typeof value !== "string" || !Object.hasOwn(REASONS, value)) fail(); return value; };
    const timestamp = value => { if (value === null) return null; if (!Number.isFinite(value) || value < 0 || !Number.isFinite(new Date(value).getTime())) fail(); return value; };
    const requests = value.requests.map(item => {
      if (!validThreadId(item?.threadId) || !["held", "prepared", "label_pending", "done"].includes(item.state) || !Number.isInteger(item.count) || item.count < 0 || item.count > 20) fail();
      const result = { threadId: item.threadId, state: item.state, count: item.count, reason: code(item.reason), updatedAt: timestamp(item.updatedAt) };
      if (item.events !== undefined) {
        const omitted = item.eventsOmitted ?? 0;
        if (!Array.isArray(item.events) || item.events.length > item.count || !Number.isInteger(omitted) || omitted < 0 || omitted + item.events.length > item.count
          || item.events.length && (item.state !== "done" || item.reason || item.eventsError)) fail();
        Object.assign(result, { events: item.events.map(eventDetails), eventsError: code(item.eventsError), eventsOmitted: omitted });
      }
      return result;
    });
    if (requests.reduce((total, item) => total + (item.events?.length || 0), 0) > 20) fail();
    if (typeof value.running !== "boolean") fail();
    const result = { protocol: 1, revision: value.revision, settings: config, ai: ai(value.ai), running: value.running, lastAttempt: timestamp(value.lastAttempt), lastSuccess: timestamp(value.lastSuccess), error: code(value.error), requests, migration: null };
    if (value.migration) {
      const m = value.migration;
      if (typeof m.complete !== "boolean" || [m.registered, m.verified, m.skipped].some(v => !Number.isInteger(v) || v < 0 || v > 10000)) fail();
      result.migration = { complete: m.complete, registered: m.registered, verified: m.verified, skipped: m.skipped };
    }
    if (value.run) {
      if (value.run.preview !== undefined && typeof value.run.preview !== "boolean") fail();
      if (!Array.isArray(value.run.results) || value.run.results.length > 5000) fail();
      const totalResults = value.run.totalResults ?? value.run.results.length;
      if (!Number.isInteger(totalResults) || totalResults < value.run.results.length || totalResults > 10000) fail();
      result.run = { preview: Boolean(value.run.preview), error: code(value.run.error), results: value.run.results.map(item => {
        if (!validThreadId(item?.threadId) || item.count !== undefined && (!Number.isInteger(item.count) || item.count < 0 || item.count > 20)) fail();
        if (item.done !== undefined && typeof item.done !== "boolean") fail();
        return { threadId: item.threadId, count: item.count || 0, reason: code(item.reason), done: Boolean(item.done) };
      }) };
      result.run.totalResults = totalResults;
    }
    return result;
  }
  function readReply(value) {
    if (value?.ok === false && value.calendar == null && typeof value.error === "string" && Object.hasOwn(REASONS, value.error)) {
      return { ok: false, error: value.error };
    }
    if (value?.ok === true && value.error == null) {
      try { return { ok: true, calendar: response(value.calendar) }; }
      catch { /* An incompatible helper cannot confirm an operation. */ }
    }
    return { ok: false, error: "helper_update_required" };
  }
  return Object.freeze({ QUERY, DEFAULTS, REASONS, email, settings, ai, validate, response, readReply, reason, eventDetails });
});
