"use strict";
const http = require("node:http"), crypto = require("node:crypto"), { execFileSync, spawn } = require("node:child_process");
const protocol = require("../extension/calendar-shared.js");
const SCOPES = ["openid", "email", "https://www.googleapis.com/auth/gmail.modify", "https://www.googleapis.com/auth/calendar.events.owned", "https://www.googleapis.com/auth/calendar.calendarlist.readonly"];
const roleScopes = role => role === "gmail" ? SCOPES.slice(0, 3) : [...SCOPES.slice(0, 2), ...SCOPES.slice(3)];
function confirmedAccount(user, account) {
  return user?.email_verified === true && user.error == null && protocol.email(user.email)
    && user.email.toLowerCase() === account && typeof user.sub === "string" && user.sub.trim().length > 0;
}
const retryable = (error, signal) => !signal?.aborted && (error.httpStatus === 429 || error.httpStatus >= 500 || error.message === "timeout" || error.message === "unavailable" && !error.httpStatus);
// A later page can contradict an earlier ownership or reminder match.
async function readCalendarList(google) {
  const calendars = new Map(), seen = new Set();
  let pageToken;
  do {
    const page = await google.call("GET", "/calendar/v3/users/me/calendarList", { maxResults: 250, ...(pageToken ? { pageToken } : {}) });
    if (!Array.isArray(page?.items) || page.error != null) throw new Error("invalid_calendar");
    if (calendars.size + page.items.length > 5000 || seen.size >= 100) throw new Error("too_large");
    for (const calendar of page.items) {
      if (typeof calendar?.id !== "string" || !calendar.id.trim() || calendars.has(calendar.id)
        || (calendar.primary !== undefined && typeof calendar.primary !== "boolean")
        || (calendar.deleted !== undefined && calendar.deleted !== false)) throw new Error("invalid_calendar");
      calendars.set(calendar.id, calendar);
    }
    pageToken = page.nextPageToken;
    if (pageToken !== undefined && (typeof pageToken !== "string" || !pageToken.trim())) throw new Error("invalid_calendar");
    if (seen.has(pageToken)) throw new Error("too_large");
    seen.add(pageToken);
  } while (pageToken);
  return calendars;
}
async function readResponse(url, options, dependencies) {
  const response = await (dependencies.fetch || fetch)(url, { ...options, redirect: "error" });
  const chunks = []; let length = 0;
  if (response.body) for await (const chunk of response.body) { length += chunk.length; if (length > 4 * 1024 * 1024) throw new Error("too_large"); chunks.push(Buffer.from(chunk)); }
  if (!response.ok) { const e = new Error(response.status === 401 || response.status === 400 && url.endsWith("/token") ? "auth_required" : response.status === 403 ? "access_denied" : "unavailable"); e.httpStatus = response.status; throw e; }
  const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
  if (!text && dependencies.allowEmpty) return null;
  return JSON.parse(text);
}
async function request(url, options = {}, dependencies = {}) {
  const parents = [options.signal, dependencies.signal].filter(Boolean);
  if (parents.some(signal => signal.aborted)) throw new Error("timeout");
  const controller = new AbortController();
  const { promise: deadline, reject } = Promise.withResolvers();
  const expire = () => { reject(new Error("timeout")); controller.abort(); };
  // Node 22.13 can collect an inline AbortSignal.timeout used with AbortSignal.any.
  // Settle the caller at the deadline even if fetch or its body has not finished aborting.
  const timer = setTimeout(expire, dependencies.timeoutMs || 30000);
  for (const signal of parents) signal.addEventListener("abort", expire, { once: true });
  try {
    return await Promise.race([deadline, readResponse(url, { ...options, signal: controller.signal }, dependencies)]);
  } catch (error) {
    if (controller.signal.aborted) throw new Error("timeout");
    if (["auth_required", "access_denied", "too_large", "unavailable"].includes(error.message)) throw error;
    throw new Error("unavailable");
  } finally {
    clearTimeout(timer);
    for (const signal of parents) signal.removeEventListener("abort", expire);
  }
}
function keychain(value, run = execFileSync, role = "gmail") {
  const service = `com.kosaji.calendar_registration.google.${role}`, account = "Kosaji";
  const limits = { timeout: 10000, killSignal: "SIGKILL", maxBuffer: 65536 };
  try {
    if (value === null) { run("/usr/bin/security", ["delete-generic-password", "-s", service, "-a", account], { ...limits, stdio: "pipe" }); return; }
    if (value !== undefined) {
      const encoded = Buffer.from(JSON.stringify(value)).toString("base64");
      run("/usr/bin/security", ["-i"], { ...limits, input: `add-generic-password -U -s ${service} -a ${account} -w ${encoded}\n`, stdio: ["pipe", "pipe", "pipe"] }); return;
    }
    return JSON.parse(Buffer.from(run("/usr/bin/security", ["find-generic-password", "-s", service, "-a", account, "-w"], { ...limits, stdio: ["ignore", "pipe", "pipe"] }).toString().trim(), "base64").toString());
  } catch (error) { if (error.status === 44 && (value === undefined || value === null)) return null; throw new Error("storage_failed"); }
}
class Google {
  constructor(config, dependencies = {}) { this.config = config; this.dependencies = dependencies; this.vault = dependencies.vault || ((value, role) => keychain(value, execFileSync, role)); this.cached = dependencies.cached || {}; this.refreshing = {}; }
  account(role) { return role === "gmail" ? this.config.account : this.config.calendarAccount || this.config.account; }
  async token(role = "gmail") {
    this.cached ||= {};
    if (this.cached[role]?.expires > Date.now() + 60000) return this.cached[role].token;
    if (!this.refreshing[role]) {
      const cache = this.cached;
      const pending = (async () => {
        const credentials = this.vault(undefined, role);
        if (!credentials?.refreshToken || credentials.account !== this.account(role)) throw new Error("auth_required");
        const value = await this.exchange({ client_id: credentials.clientId, client_secret: credentials.clientSecret, refresh_token: credentials.refreshToken, grant_type: "refresh_token" });
        if (this.cached !== cache) throw new Error("auth_required");
        return this.cache(value, role);
      })();
      this.refreshing[role] = pending;
      const clear = () => { if (this.refreshing[role] === pending) delete this.refreshing[role]; }; pending.then(clear, clear);
    }
    return this.refreshing[role];
  }
  async exchange(params) {
    for (let attempt = 0; ; attempt++) {
      try { return await request("https://oauth2.googleapis.com/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(params).toString() }, this.dependencies); }
      catch (error) {
        if (params.grant_type !== "refresh_token" || attempt || !retryable(error, this.dependencies.signal)) throw error;
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
    }
  }
  cache(value, role) {
    if (typeof value.access_token !== "string" || !value.access_token || !Number.isFinite(value.expires_in) || value.expires_in <= 0) throw new Error("auth_required");
    this.cached[role] = { token: value.access_token, expires: Date.now() + value.expires_in * 1000 }; return value.access_token;
  }
  async call(method, resource, params = {}, body) {
    const labelsRoot = `/gmail/v1/users/${encodeURIComponent(this.config.account)}/labels`, batchResource = `/gmail/v1/users/${encodeURIComponent(this.config.account)}/messages/batchModify`;
    const gmail = /^\/gmail\/v1\/users\/[^/]+\/(?:profile|labels(?:\/[^/]+)?|messages(?:\/[^/]+(?:\/modify|\/attachments\/[^/]+)?)?|threads\/[^/]+)$/;
    const calendar = /^\/calendar\/v3\/(?:users\/me\/calendarList|calendars\/[^/]+\/events(?:\/[^/]+)?)$/;
    const readable = method === "GET" && (gmail.test(resource) && resource.startsWith(`/gmail/v1/users/${encodeURIComponent(this.config.account)}/`) || calendar.test(resource) && (resource === "/calendar/v3/users/me/calendarList" || resource.startsWith(`/calendar/v3/calendars/${encodeURIComponent(this.config.calendarId)}/events`)));
    const requestingLabels = resource === batchResource && this.completionLabels?.request
      && Object.keys(body || {}).length === 3 && Array.isArray(body.ids) && body.ids.length > 0 && body.ids.length <= 100 && new Set(body.ids).size === body.ids.length && body.ids.every(id => typeof id === "string" && /^[a-zA-Z0-9_-]{1,200}$/.test(id))
      && Array.isArray(body.addLabelIds) && body.addLabelIds.length === 1 && body.addLabelIds[0] === this.completionLabels.request
      && Array.isArray(body.removeLabelIds) && body.removeLabelIds.length === 0;
    const replacingLabels = resource === batchResource && this.completionLabels?.request && this.completionLabels?.done && this.completionLabels.request !== this.completionLabels.done
      && Object.keys(body || {}).length === 3 && Array.isArray(body.ids) && body.ids.length > 0 && body.ids.length <= 100 && new Set(body.ids).size === body.ids.length && body.ids.every(id => typeof id === "string" && /^[a-zA-Z0-9_-]{1,200}$/.test(id))
      && Array.isArray(body.addLabelIds) && body.addLabelIds.length === 1 && body.addLabelIds[0] === this.completionLabels.done
      && Array.isArray(body.removeLabelIds) && body.removeLabelIds.length === 1 && body.removeLabelIds[0] === this.completionLabels.request;
    const writable = method === "POST" && (resource === labelsRoot && ["Calendar", "Calendared"].includes(body?.name)
      || replacingLabels || requestingLabels
      || resource === `/calendar/v3/calendars/${encodeURIComponent(this.config.calendarId)}/events` && body && !body.attendees && !body.conferenceData && params.sendUpdates === "none");
    if (!readable && !writable) throw new Error("invalid_request");
    const role = resource.startsWith("/gmail") ? "gmail" : "calendar", token = await this.token(role), url = new URL(`https://${resource.startsWith("/gmail") ? "gmail.googleapis.com" : "www.googleapis.com"}${resource}`);
    url.search = new URLSearchParams(params).toString();
    for (let attempt = 0; ; attempt++) {
      try {
        const value = await request(url.href, { method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }, { ...this.dependencies, allowEmpty: method === "POST" && resource === batchResource });
        if (method === "GET" && resource === labelsRoot) {
          const named = name => { const matches = (value.labels || []).filter(label => label.name === name); return matches.length === 1 && typeof matches[0].id === "string" && /^[a-zA-Z0-9_-]{1,200}$/.test(matches[0].id) ? matches[0].id : null; };
          this.completionLabels = { request: named("Calendar"), done: named("Calendared") };
        }
        return value;
      }
      catch (error) { if (error.httpStatus === 401 && this.cached?.[role]?.token === token) delete this.cached[role]; if (method !== "GET" || attempt || !retryable(error, this.dependencies.signal)) throw error; await (this.dependencies.pause || (ms => new Promise(resolve => setTimeout(resolve, ms))))(1000); }
    }
  }
  async identityRole(role) {
    const token = await this.token(role);
    const user = await request("https://openidconnect.googleapis.com/v1/userinfo", { headers: { Authorization: `Bearer ${token}` } }, this.dependencies);
    const stored = this.vault(undefined, role);
    if (!confirmedAccount(user, this.account(role)) || user.sub !== stored?.subject) throw new Error("account_mismatch");
    if (role === "gmail") {
      const profile = await this.call("GET", `/gmail/v1/users/${encodeURIComponent(this.config.account)}/profile`);
      if (!protocol.email(profile?.emailAddress) || profile.error != null || profile.emailAddress.toLowerCase() !== this.config.account) throw new Error("account_mismatch");
      return;
    }
    const calendars = await readCalendarList(this);
    const primary = [...calendars.values()].filter(calendar => calendar.primary);
    if (primary.length !== 1 || primary[0].id.toLowerCase() !== this.account("calendar")) throw new Error("account_mismatch");
    if (calendars.get(this.config.calendarId)?.accessRole !== "owner") throw new Error("access_denied");
  }
  async identity() {
    await this.identityRole("gmail"); await this.identityRole("calendar");
    return { account: this.config.account, calendarId: this.config.calendarId };
  }
  async connect(clientId, clientSecret, role = "gmail") {
    if (!clientSecret) { const previous = this.vault(undefined, role) || this.vault(undefined, role === "gmail" ? "calendar" : "gmail"); if (previous?.clientId === clientId) clientSecret = previous.clientSecret; }
    const result = await authorize(clientId, clientSecret, this.account(role), { ...this.dependencies, scopes: roleScopes(role) });
    if (roleScopes(role).slice(2).some(scope => !String(result.scope || "").split(" ").includes(scope)) || !result.refresh_token) throw new Error("access_denied");
    // Rejected reauthorization must not poison an otherwise valid cached grant.
    const candidate = new Google(this.config, { ...this.dependencies, cached: undefined }), token = candidate.cache(result, role);
    const user = await request("https://openidconnect.googleapis.com/v1/userinfo", { headers: { Authorization: `Bearer ${token}` } }, this.dependencies);
    if (!confirmedAccount(user, this.account(role))) throw new Error("account_mismatch");
    // Validate the new identity and owner access before replacing the old grant.
    const credentials = { clientId, clientSecret, refreshToken: result.refresh_token, account: this.account(role), subject: user.sub };
    candidate.vault = () => credentials;
    await candidate.identityRole(role); this.vault(credentials, role); this.cached = { ...this.cached, [role]: candidate.cached[role] }; this.refreshing = {}; return { account: user.email };
  }
  disconnect() { this.vault(null, "gmail"); this.vault(null, "calendar"); this.cached = {}; this.refreshing = {}; }
}
function authorize(clientId, clientSecret, account, dependencies = {}) {
  return new Promise((resolve, reject) => {
    const state = crypto.randomBytes(32).toString("hex"), verifier = crypto.randomBytes(48).toString("base64url");
    let ended = false, used = false, timer, redirect;
    const finish = (error, result) => { if (ended) return; ended = true; clearTimeout(timer); server.close(); server.closeAllConnections(); error ? reject(error) : resolve(result); };
    const server = http.createServer(async (req, res) => {
      let url;
      try { url = new URL(req.url, "http://127.0.0.1"); }
      catch { res.writeHead(400); res.end("Invalid callback"); return; }
      if (used || req.method !== "GET" || req.headers.host !== `127.0.0.1:${server.address().port}` || url.pathname !== "/callback" || url.searchParams.get("state") !== state) { res.writeHead(400); res.end("Invalid callback"); return; }
      used = true; res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "Content-Security-Policy": "default-src 'none'" }); res.end("Kosaji: return to the settings page.");
      const code = url.searchParams.get("code");
      if (!code || code.length > 4096 || url.searchParams.has("error")) { finish(new Error("auth_required")); return; }
      try { finish(null, await request("https://oauth2.googleapis.com/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, grant_type: "authorization_code", code, redirect_uri: redirect, code_verifier: verifier }).toString() }, dependencies)); }
      catch (error) { finish(error); }
    });
    server.on("error", () => finish(new Error("unavailable")));
    server.listen(0, "127.0.0.1", () => {
      redirect = `http://127.0.0.1:${server.address().port}/callback`;
      const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
      url.search = new URLSearchParams({ client_id: clientId, redirect_uri: redirect, response_type: "code", scope: (dependencies.scopes || SCOPES).join(" "), access_type: "offline", prompt: "consent select_account", login_hint: account, state, code_challenge_method: "S256", code_challenge: crypto.createHash("sha256").update(verifier).digest("base64url") }).toString();
      // Initial consent can require account switching and human review of the
      // unverified-app notice. Keep the one-use PKCE listener bounded, while
      // allowing enough time for that review.
      timer = setTimeout(() => finish(new Error("timeout")), dependencies.authTimeoutMs || 600000);
      try { const child = (dependencies.open || (value => spawn("/usr/bin/open", [value], { stdio: "ignore" })))(url.href); child?.on?.("error", () => finish(new Error("unavailable"))); }
      catch { finish(new Error("unavailable")); }
    });
  });
}
module.exports = { Google, SCOPES, request, authorize, keychain, readCalendarList };
