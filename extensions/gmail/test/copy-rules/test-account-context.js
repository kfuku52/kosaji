#!/usr/bin/env node
const { runSource } = require("../../../../packages/shared/vm-source.cjs");
"use strict";

const assert = require("assert/strict");
const vm = require("vm");

const sandbox = {
  crypto: {
    randomUUID: () => "test-id"
  }
};

vm.createContext(sandbox);
runSource("src/copy-rules/settings.js", sandbox);
runSource("src/copy-rules/account-context.js", sandbox);

const accountContext = sandbox.KosajiGmailAccountContext;

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

function control(attributes = {}) {
  return {
    getAttribute(name) {
      return Object.hasOwn(attributes, name) ? attributes[name] : null;
    }
  };
}

function documentWithControls(controls) {
  return {
    querySelectorAll() {
      return controls;
    }
  };
}

assert.ok(accountContext, "account context API should be exposed");

const localizedControl = control({
  "aria-label": "Google アカウント: Example User (Work@Example.COM)",
  href: "https://accounts.google.com/SignOutOptions"
});
assert.deepEqual(plain(accountContext.detectCurrentGmailAccount(
  documentWithControls([localizedControl]),
  { pathname: "/mail/u/1/#inbox" }
)), {
  status: "found",
  email: "Work@example.com",
  routeKey: "u:1"
});

const encodedHrefControl = control({
  href: "https://accounts.google.com/SignOutOptions?authuser=person%2540example.net"
});
assert.deepEqual(plain(accountContext.accountEmailsFromControl(encodedHrefControl)), [
  "person@example.net"
]);

assert.deepEqual(plain(accountContext.detectCurrentGmailAccount(
  documentWithControls([control({
    "data-email": "work@example.com",
    "aria-label": "Google Account (Work@Example.COM)"
  })]),
  { pathname: "/mail/u/0/" }
)), { status: "found", email: "work@example.com", routeKey: "u:0" });

assert.deepEqual(plain(accountContext.detectCurrentGmailAccount(
  documentWithControls([
    control({ "data-email": "first@example.com" }),
    control({ "aria-label": "Cuenta de Google (second@example.com)" })
  ]),
  { pathname: "/mail/u/0/" }
)), {
  status: "ambiguous",
  email: "",
  routeKey: "u:0"
});

assert.deepEqual(plain(accountContext.detectCurrentGmailAccount(
  documentWithControls([control({ "aria-label": "Google Account" })]),
  { pathname: "/mail/u/not-a-number/" }
)), {
  status: "unknown",
  email: "",
  routeKey: ""
});

assert.deepEqual(plain(accountContext.detectCurrentGmailAccount(null, null)), {
  status: "unknown",
  email: "",
  routeKey: ""
});
assert.equal(accountContext.gmailAccountRouteKey({ pathname: "/mail/u/12/" }), "u:12");
assert.equal(accountContext.gmailAccountRouteKey({ pathname: "/mail/b/example.com/u/0/" }), "");

process.stdout.write("account context tests ok\n");
