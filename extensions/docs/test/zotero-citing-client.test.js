import test from "node:test";
import assert from "node:assert/strict";
import { runZoteroCitingCommand } from "../packages/core/src/zotero-citing-client.js";

const documentId = "1Abcdefghijklmnop";

function response(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

test("completes the documented Zotero citing command loop", async () => {
  const commands = [
    { command: "Application.getActiveDocument", arguments: [] },
    { command: "Document.getFields", arguments: ["Http"] },
    { command: "Document.complete", arguments: [] },
  ];
  const requests = [];
  const adapterCalls = [];
  const result = await runZoteroCitingCommand(
    "refresh",
    documentId,
    async (command, args) => {
      adapterCalls.push({ command, args });
      if (command === "Application.getActiveDocument") {
        return { documentID: documentId, outputFormat: "html", supportedNotes: [] };
      }
      if (command === "Document.getFields") return [];
      return null;
    },
    {
      fetch: async (url, init) => {
        requests.push({ url, body: JSON.parse(init.body) });
        return response(commands.shift());
      },
    },
  );
  assert.deepEqual(result, { completed: true, steps: 3 });
  assert.equal(adapterCalls.length, 3);
  assert.deepEqual(requests[0].body, { command: "refresh", docId: documentId });
  assert.deepEqual(requests[1].body, {
    documentID: documentId,
    outputFormat: "html",
    supportedNotes: [],
  });
  assert.deepEqual(requests[2].body, []);
});

test("failed Zotero command responses release stalled HTTP bodies without changing the outcome", { timeout: 2000 }, async () => {
  for (const [status, code] of [[503, "ZOTERO_BUSY"], [500, "ZOTERO_PROTOCOL_ERROR"]]) {
    let cancelled = false;
    const body = new ReadableStream({ cancel() { cancelled = true; return new Promise(() => {}); } });
    await assert.rejects(runZoteroCitingCommand("refresh", documentId, () => assert.fail("no command"), {
      fetch: async () => new Response(body, { status }),
    }), { code });
    assert.equal(cancelled, true);
  }
});

test("allows only the documented preferences command for explicit reapplication", async () => {
  const requests = [];
  const result = await runZoteroCitingCommand("setDocPrefs", documentId, async () => null, {
    fetch: async (_url, init) => {
      requests.push(JSON.parse(init.body));
      return response({ command: "Document.complete", arguments: [] });
    },
  });
  assert.deepEqual(requests, [{ command: "setDocPrefs", docId: documentId }]);
  assert.equal(result.completed, false);
  assert.equal(result.outcome, "regenerationNotConfirmed");
  await assert.rejects(runZoteroCitingCommand("removeCodes", documentId, async () => null), { code: "UNKNOWN_ZOTERO_COMMAND" });
});

test("reports an adapter failure after Zotero cleanly completes cancellation", async () => {
  const commands = [
    { command: "Document.getFields", arguments: ["Http"] },
    { command: "Document.displayAlert", arguments: ["Failed", 0, 0] },
    { command: "Document.complete", arguments: [] },
  ];
  const responses = [];
  await assert.rejects(
    runZoteroCitingCommand(
      "addEditBibliography",
      documentId,
      async (command) => {
        if (command === "Document.getFields") {
          const error = new Error("Adapter mutation failed.");
          error.code = "ADAPTER_FAILED";
          throw error;
        }
        return command === "Document.displayAlert" ? 1 : null;
      },
      {
        fetch: async (_url, init) => {
          responses.push(JSON.parse(init.body));
          return response(commands.shift());
        },
      },
    ),
    { code: "ADAPTER_FAILED", message: "Document.getFields: Adapter mutation failed." },
  );
  assert.deepEqual(responses[1], {
    error: "ADAPTER_FAILED",
    message: "Adapter mutation failed.",
  });
});

test("preserves the first mutation failure when fallback alert display also fails", async () => {
  const commands = [
    { command: "Document.getFields", arguments: ["Http"] },
    { command: "Document.displayAlert", arguments: ["Failed", 0, 0] },
    { command: "Document.complete", arguments: [] },
  ];
  await assert.rejects(
    runZoteroCitingCommand(
      "refresh",
      documentId,
      async (command) => {
        if (command === "Document.complete") return null;
        const error = new Error(
          command === "Document.getFields" ? "Original mutation failed." : "Alert failed.",
        );
        error.code = command === "Document.getFields" ? "ORIGINAL_FAILURE" : "ALERT_FAILURE";
        throw error;
      },
      {
        fetch: async () => response(commands.shift()),
      },
    ),
    { code: "ORIGINAL_FAILURE", message: "Document.getFields: Original mutation failed." },
  );
});

test("local completion failure preserves an earlier mutation error and marks only local cleanup incomplete", async () => {
  for (const mode of ["throw", "reply"]) {
    const commands = [{ command: "Field.setCode", arguments: [documentId, "Ab3xY9", "{}"] },
      { command: "Document.complete", arguments: [documentId] }];
    let requests = 0;
    await assert.rejects(runZoteroCitingCommand("refresh", documentId, async command => {
      if (command === "Field.setCode") throw Object.assign(new Error("Synthetic write failure"), { code: "WRITE_FAILED" });
      if (mode === "throw") throw Object.assign(new Error("Synthetic cleanup error"), { code: "CLEANUP_FAILED" });
      return { error: "CLEANUP_FAILED", message: "Synthetic cleanup error" };
    }, { fetch: async () => { requests++; return response(commands.shift()); } }), error => {
      assert.equal(error.code, "WRITE_FAILED");
      assert.match(error.message, /^Field\.setCode: Synthetic write failure/);
      assert.deepEqual(error.details, { zoteroLocalCleanupIncomplete: true });
      return true;
    });
    assert.equal(requests, 2);
  }
});

test("a failed STOP-dialog display sends No instead of trapping native recovery in another alert", async () => {
  let phase = 0, requests = 0, busy = false;
  const calls = [];
  await assert.rejects(runZoteroCitingCommand("addEditBibliography", documentId, async command => {
    calls.push(command);
    if (command === "Document.insertField") throw Object.assign(new Error("Synthetic insertion failure"), { code: "CURSOR_UNAVAILABLE" });
    if (command === "Document.displayAlert") throw Object.assign(new Error("Synthetic dialog unavailable"), { code: "ALERT_UNAVAILABLE" });
    return null;
  }, { fetch: async (url, init) => {
    requests += 1;
    const body = JSON.parse(init.body);
    if (url.endsWith("/execCommand")) {
      busy = true;
      return response({ command: "Document.insertField", arguments: [documentId, "Http", 0] });
    }
    if (phase === 0) {
      assert.equal(body.error, "CURSOR_UNAVAILABLE"); phase = 1;
    } else if (body === 0) {
      busy = false;
      return response({ command: "Document.complete", arguments: [documentId] });
    }
    return response({ command: "Document.displayAlert", arguments: [documentId, "Synthetic STOP troubleshooting", 0, 2] });
  } }), { code: "CURSOR_UNAVAILABLE", message: "Document.insertField: Synthetic insertion failure" });
  assert.equal(busy, false);
  assert.equal(requests, 3);
  assert.deepEqual(calls, ["Document.insertField", "Document.displayAlert", "Document.complete"]);
});

test("a Zotero STOP alert fails after cleanup even when the adapter succeeds", async () => {
  for (const prefixed of [false, true]) {
    for (const choice of [0, 1]) {
      const alertArgs = ["Synthetic update error. View troubleshooting?", 0, 2];
      const commands = [
        { command: "Document.displayAlert", arguments: prefixed ? [documentId, ...alertArgs] : alertArgs },
        { command: "Document.complete", arguments: [documentId] },
      ];
      const responses = [];
      let cleanedUp = false;
      await assert.rejects(runZoteroCitingCommand("refresh", documentId, async (command) => {
        if (command === "Document.displayAlert") return choice;
        cleanedUp = true;
        return null;
      }, {
        fetch: async (_url, init) => {
          responses.push(JSON.parse(init.body));
          return response(commands.shift());
        },
      }), { code: "ZOTERO_UPDATE_FAILED", message: "Zotero reported that the document update failed." });
      assert.equal(cleanedUp, true);
      assert.equal(responses.length, 2, "cleanup does not POST another protocol response");
      assert.equal(responses[1], choice, "the user's troubleshooting choice is still sent to Zotero");
    }
  }
});

test("Zotero NOTICE and CAUTION confirmations can still complete successfully", async () => {
  for (const icon of [1, 2]) {
    const commands = [
      { command: "Document.displayAlert", arguments: [documentId, "Synthetic confirmation", icon, 1] },
      { command: "Document.complete", arguments: [documentId] },
    ];
    const result = await runZoteroCitingCommand("refresh", documentId,
      async (command) => command === "Document.displayAlert" ? 1 : null,
      { fetch: async () => response(commands.shift()) });
    assert.deepEqual(result, { completed: true, steps: 2 });
  }
});

test("explicit Cancel is a terminal non-success, but No and unchanged refresh are not Cancel", async () => {
  for (const [buttons, choice, cancelled] of [[1, 0, true], [3, 0, true], [2, 0, false], [3, 1, false]]) {
    const commands = [{ command: "Document.displayAlert", arguments: [documentId, "Synthetic", 2, buttons] },
      { command: "Document.complete", arguments: [documentId] }];
    const result = await runZoteroCitingCommand("refresh", documentId, async c => c === "Document.displayAlert" ? choice : null,
      { fetch: async () => response(commands.shift()) });
    assert.equal(result.completed, !cancelled);
    assert.equal(result.outcome, cancelled ? "cancelled" : undefined);
  }
  const commands = [{ command: "Field.setText", arguments: [documentId, "Ab3xY9", "X", true] },
    { command: "Document.complete", arguments: [documentId] }];
  assert.equal((await runZoteroCitingCommand("setDocPrefs", documentId, async () => null,
    { fetch: async () => response(commands.shift()) })).completed, true);
});

test("malformed or foreign Zotero controls cannot open prompts or close the current document", async () => {
  for (const [command, args] of [
    ["Document.displayAlert", [documentId, "Synthetic", 0, 2, "unexpected"]],
    ["Document.displayAlert", ["OtherDocumentId", "Synthetic", 0, 2]],
    ["Document.displayAlert", [documentId, "Synthetic", 2, 4]],
    ["Document.displayAlert", [documentId, "Synthetic", "0", 2]],
    ["Document.activate", [documentId, "extra"]],
    ["Document.activate", ["OtherDocumentId"]],
    ["Document.complete", ["OtherDocumentId"]],
    ["Document.complete", [documentId, true]],
  ]) {
    let calls = 0, posts = 0;
    await assert.rejects(runZoteroCitingCommand("refresh", documentId, async () => { calls++; return 1; }, {
      fetch: async () => response(++posts === 1 ? { command, arguments: args } : { command: "Document.complete", arguments: [documentId] }),
    }), error => error.code === "INVALID_ZOTERO_PROTOCOL" && error.details?.zoteroCleanupIncomplete === true);
    assert.equal(calls, 0);
    assert.equal(posts, 1);
  }
});

test("an unprefixed alert whose message matches the document ID still respects Cancel", async () => {
  const commands = [{ command: "Document.displayAlert", arguments: [documentId, 1, 1] },
    { command: "Document.complete", arguments: [] }];
  const outcome = await runZoteroCitingCommand("refresh", documentId, async () => 0,
    { fetch: async () => response(commands.shift()) });
  assert.equal(outcome.outcome, "cancelled");
});

test("Cancel and STOP allow only passive native cleanup after the user's answer", async () => {
  for (const [icon, buttons, choice] of [[2, 1, 0], [1, 3, 0], [0, 2, 1], [0, 0, 1]]) {
    const commands = [
      { command: "Document.displayAlert", arguments: [documentId, "Synthetic prompt", icon, buttons] },
      { command: "Document.activate", arguments: [documentId] },
      { command: "Document.getFields", arguments: [documentId, "Http"] },
      { command: "Field.delete", arguments: [documentId, "Ab3xY9"] },
      { command: "Document.setDocumentData", arguments: [documentId, "{}"] },
      { command: "Document.displayAlert", arguments: [documentId, "Unexpected retry?", 2, 2] },
      { command: "Document.complete", arguments: [documentId] },
    ];
    const calls = [], bodies = [];
    const outcome = runZoteroCitingCommand("refresh", documentId, async command => {
      calls.push(command);
      return command === "Document.displayAlert" ? choice : null;
    }, { fetch: async (_url, init) => { bodies.push(JSON.parse(init.body)); return response(commands.shift()); } });
    if (icon === 0) await assert.rejects(outcome, { code: "ZOTERO_UPDATE_FAILED" });
    else assert.deepEqual(await outcome, { completed: false, outcome: "cancelled", steps: 7 });
    assert.deepEqual(calls, ["Document.displayAlert", "Document.complete"]);
    assert.equal(bodies.length, 7);
    assert.deepEqual(bodies.slice(1, 3), [choice, null]);
    assert.ok(bodies.slice(3, 6).every(body => body.error === (icon === 0 ? "ZOTERO_UPDATE_FAILED" : "CANCELLED")));
    assert.equal(bodies[6], 0);
  }
});

test("Cancel is not confirmed after lost cleanup, foreign commands or failed local completion", async () => {
  for (const stage of ["foreign", "lost", "local", "rejected", "limit"]) {
    let posts = 0;
    const calls = [];
    await assert.rejects(runZoteroCitingCommand("refresh", documentId, async command => {
      calls.push(command);
      if (command === "Document.displayAlert") return 0;
      if (stage === "local") throw new Error("unavailable");
      return { error: "UNAVAILABLE" };
    }, { fetch: async () => {
      posts++;
      if (posts === 1) return response({ command: "Document.displayAlert", arguments: [documentId, "Confirm?", 1, 1] });
      if (stage === "lost" && posts === 3) throw new Error("lost");
      if (stage === "foreign") return response({ command: "Field.delete", arguments: ["2OtherDocumentId", "Ab3xY9"] });
      if (stage === "limit" || stage === "lost") return response({ command: "Field.delete", arguments: [documentId, "Ab3xY9"] });
      return response({ command: "Document.complete", arguments: [documentId] });
    } }), error => {
      assert.equal(error.code, "CANCELLED");
      assert.deepEqual(error.details, ["local", "rejected"].includes(stage)
        ? { zoteroLocalCleanupIncomplete: true } : { zoteroCleanupIncomplete: true });
      return true;
    });
    assert.deepEqual(calls, ["local", "rejected"].includes(stage)
      ? ["Document.displayAlert", "Document.complete"] : ["Document.displayAlert"]);
    assert.equal(posts, stage === "limit" ? 66 : stage === "lost" ? 3 : 2);
  }
});

test("a missing or impossible confirmation cannot be forwarded as a real user choice", async () => {
  for (const [buttons, choice] of [[0, 0], [1, 2], [2, null], [2, "1"], [3, undefined], [3, false], [3, 1.5], [3, 3]]) {
    const commands = [
      { command: "Document.displayAlert", arguments: [documentId, "Synthetic prompt", 1, buttons] },
      { command: "Document.displayAlert", arguments: [documentId, "Retry?", 1, 3] },
      { command: "Field.delete", arguments: [documentId, "Ab3xY9"] },
      { command: "Document.complete", arguments: [documentId] },
    ];
    const calls = [], bodies = [];
    await assert.rejects(runZoteroCitingCommand("refresh", documentId, async command => {
      calls.push(command);
      return command === "Document.displayAlert" ? choice : null;
    }, { fetch: async (_url, init) => { bodies.push(JSON.parse(init.body)); return response(commands.shift()); } }),
    { code: "ALERT_UNAVAILABLE" });
    assert.deepEqual(calls, ["Document.displayAlert", "Document.complete"]);
    assert.deepEqual(bodies.slice(1, 3), [buttons === 0 ? 1 : 0, 0]);
    assert.equal(bodies[3].error, "ALERT_UNAVAILABLE");
  }
});

test("No to a Yes/No question leaves subsequent processor commands active", async () => {
  const commands = [
    { command: "Document.displayAlert", arguments: [documentId, "Synthetic prompt", 2, 2] },
    { command: "Field.setText", arguments: [documentId, "Ab3xY9", "Synthetic", true] },
    { command: "Document.complete", arguments: [documentId] },
  ];
  const calls = [];
  const outcome = await runZoteroCitingCommand("refresh", documentId, async command => {
    calls.push(command);
    return command === "Document.displayAlert" ? 0 : null;
  }, { fetch: async () => response(commands.shift()) });
  assert.deepEqual(outcome, { completed: true, steps: 3 });
  assert.deepEqual(calls, ["Document.displayAlert", "Field.setText", "Document.complete"]);
});

test("unsupported commands drain without writes while an unidentifiable command leaves cleanup explicitly uncertain", async () => {
  for (const bad of [{ command: "Document.unknownCommand", arguments: [] }, { invalid: true }]) {
    const commands = [bad, { command: "Field.delete", arguments: [documentId, "Ab3xY9"] },
      { command: "Document.complete", arguments: [documentId] }];
    const requests = [];
    const calls = [];
    await assert.rejects(runZoteroCitingCommand("refresh", documentId, async c => { calls.push(c); return null; }, {
      fetch: async (url, init) => { requests.push({ url, body: JSON.parse(init.body) }); return response(commands.shift()); },
    }), { code: bad.command ? "UNSUPPORTED_ZOTERO_COMMAND" : "INVALID_ZOTERO_PROTOCOL" });
    assert.deepEqual(calls, bad.command ? ["Document.complete"] : []);
    assert.equal(requests.length, bad.command ? 3 : 1);
    assert.ok(requests.slice(1).every(r => r.url.endsWith("/respond") && r.body.error));
  }
});

test("timeout at a known STOP alert sends the documented bounded choice and releases BUSY without writes", async () => {
  for (const buttons of [0, 1, 2, 3]) {
    const controller = new AbortController();
    const alert = { command: "Document.displayAlert", arguments: [documentId, "Synthetic update failure", 0, buttons] };
    const bodies = [], calls = [];
    let busy = false, execs = 0;
    const fetch = async (url, init) => {
      const body = JSON.parse(init.body); bodies.push(body);
      assert.equal(init.signal.aborted, false, "cleanup uses an independent live signal");
      if (url.endsWith("/execCommand")) {
        if (busy) return response({}, 503);
        execs += 1;
        if (execs > 1) return response({ command: "Document.complete", arguments: [documentId] });
        busy = true;
        return response(alert);
      }
      if (body === (buttons === 0 ? 1 : 0)) {
        busy = false;
        return response({ command: "Document.complete", arguments: [documentId] });
      }
      return response(alert);
    };
    await assert.rejects(runZoteroCitingCommand("refresh", documentId, async command => {
      calls.push(command);
      if (command === "Document.displayAlert") { controller.abort(); throw new Error("expired confirmation"); }
      return null;
    }, { signal: controller.signal, fetch }), error => {
      assert.equal(error.code, "ZOTERO_TIMEOUT");
      assert.equal(error.details?.zoteroCleanupIncomplete, undefined);
      return true;
    });
    assert.equal(busy, false);
    assert.deepEqual(calls, ["Document.displayAlert", "Document.complete"]);
    assert.equal(bodies.length, 2, "no HTTP response follows Document.complete");
    assert.equal(bodies[1], buttons === 0 ? 1 : 0);
    assert.equal((await runZoteroCitingCommand("refresh", documentId, async () => null, { fetch })).completed, true);
  }
});

test("expired STOP recovery acknowledges the native-shaped final activation and allows the next transaction", async () => {
  for (const activationArgs of [[], [documentId]]) {
    const controller = new AbortController();
    const calls = [], bodies = [];
    let busy = false, phase = 0, executions = 0;
    const fetch = async (url, init) => {
      const body = JSON.parse(init.body); bodies.push(body);
      assert.equal(init.signal.aborted, false);
      if (url.endsWith("/execCommand")) {
        if (busy) return response({}, 503);
        executions += 1;
        if (executions > 1) return response({ command: "Document.complete", arguments: [documentId] });
        busy = true;
        return response({ command: "Document.getFields", arguments: [documentId, "Http"] });
      }
      if (phase === 0) {
        assert.deepEqual(body, []); phase = 1;
        return response({ command: "Document.displayAlert", arguments: [documentId, "Synthetic STOP", 0, 0] });
      }
      if (phase === 1) {
        assert.equal(body, 1); phase = 2;
        return response({ command: "Document.activate", arguments: activationArgs });
      }
      assert.equal(body, null, "native final activation must not trigger another error dialog");
      busy = false;
      return response({ command: "Document.complete", arguments: [documentId] });
    };
    await assert.rejects(runZoteroCitingCommand("addEditBibliography", documentId, async command => {
      calls.push(command);
      if (command === "Document.displayAlert") { controller.abort(); return new Promise(() => {}); }
      return command === "Document.getFields" ? [] : null;
    }, { signal: controller.signal, fetch }), error => {
      assert.equal(error.code, "ZOTERO_TIMEOUT");
      assert.equal(error.details?.zoteroCleanupIncomplete, undefined);
      return true;
    });
    assert.deepEqual(calls, ["Document.getFields", "Document.displayAlert", "Document.complete"]);
    assert.equal(busy, false);
    assert.equal(bodies.length, 4, "complete is not answered");
    assert.deepEqual(await runZoteroCitingCommand("refresh", documentId, async () => null, { fetch }), { completed: true, steps: 1 });
  }
});

test("only a failed transaction's matching activation bypasses the adapter", async () => {
  for (const activationArgs of [[], [documentId], ["2OtherDocumentId"], [documentId, "extra"]]) {
    const valid = activationArgs.length <= 1 && activationArgs[0] !== "2OtherDocumentId";
    const commands = [{ command: "Document.insertField", arguments: [documentId, "Http", 0] },
      { command: "Document.activate", arguments: activationArgs },
      { command: "Document.complete", arguments: [documentId] }];
    const calls = [], bodies = [];
    await assert.rejects(runZoteroCitingCommand("addEditBibliography", documentId, async command => {
      calls.push(command);
      if (command === "Document.insertField") throw Object.assign(new Error("Synthetic cursor failure"), { code: "CURSOR_UNAVAILABLE" });
      return null;
    }, { fetch: async (_url, init) => { bodies.push(JSON.parse(init.body)); return response(commands.shift()); } }), error => {
      assert.equal(error.code, "CURSOR_UNAVAILABLE");
      assert.equal(error.message.startsWith("Document.insertField: Synthetic cursor failure"), true);
      assert.equal(error.details?.zoteroCleanupIncomplete, valid ? undefined : true);
      return true;
    });
    assert.deepEqual(calls, valid ? ["Document.insertField", "Document.complete"] : ["Document.insertField"]);
    assert.equal(bodies.length, valid ? 3 : 2);
    if (valid) assert.equal(bodies[2], null);
  }
  const calls = [];
  const commands = [{ command: "Document.activate", arguments: [documentId] }, { command: "Document.complete", arguments: [documentId] }];
  await runZoteroCitingCommand("refresh", documentId, async command => { calls.push(command); return null; }, {
    fetch: async () => response(commands.shift()),
  });
  assert.deepEqual(calls, ["Document.activate", "Document.complete"], "normal activation still validates the live adapter context");
});

test("lost cleanup activation reply cannot answer a new native transaction", async () => {
  const controller = new AbortController();
  let requests = 0, newOwner = false;
  await assert.rejects(runZoteroCitingCommand("refresh", documentId, async command => {
    assert.equal(command, "Document.displayAlert"); controller.abort(); return new Promise(() => {});
  }, { signal: controller.signal, fetch: async (_url, init) => {
    assert.equal(newOwner, false, "cleanup must not redispatch after losing its next-command reply");
    requests += 1;
    if (requests === 1) return response({ command: "Document.displayAlert", arguments: [documentId, "Synthetic STOP", 0, 0] });
    if (requests === 2) {
      assert.equal(JSON.parse(init.body), 1);
      return response({ command: "Document.activate", arguments: [documentId] });
    }
    assert.equal(JSON.parse(init.body), null);
    newOwner = true;
    throw new Error("Synthetic activation reply loss");
  } }), error => error.code === "ZOTERO_TIMEOUT" && error.details.zoteroCleanupIncomplete === true);
  assert.equal(requests, 3);
});

test("an adapter rejection without an Error still stops subsequent Zotero writes", async () => {
  for (const reason of [undefined, null, false, ""]) {
    const commands = [
      { command: "Document.getFields", arguments: [documentId, "Http"] },
      { command: "Field.delete", arguments: [documentId, "Ab3xY9"] },
      { command: "Document.complete", arguments: [documentId] },
    ];
    const calls = [];
    await assert.rejects(runZoteroCitingCommand("refresh", documentId, async command => {
      calls.push(command);
      if (command === "Document.getFields") return Promise.reject(reason);
      return null;
    }, { fetch: async () => response(commands.shift()) }),
    { code: "KOSAJI_ADAPTER_ERROR", message: "Document.getFields: Kosaji document adapter failed." });
    assert.deepEqual(calls, ["Document.getFields", "Document.complete"]);
  }
});

test("a failed adapter suppresses later document writes while preserving the first failure", async () => {
  const commands = [
    { command: "Document.insertField", arguments: [documentId, "Http", 0] },
    { command: "Field.delete", arguments: [documentId, "Ab3xY9"] },
    { command: "Document.setDocumentData", arguments: [documentId, "{}"] },
    { command: "Document.displayAlert", arguments: [documentId, "Synthetic failure", 0, 0] },
    { command: "Document.complete", arguments: [documentId] },
  ];
  const calls = [], bodies = [];
  await assert.rejects(runZoteroCitingCommand("addEditBibliography", documentId, async command => {
    calls.push(command);
    if (command === "Document.insertField") throw Object.assign(new Error("Synthetic cursor failure"), { code: "CURSOR_UNAVAILABLE" });
    return command === "Document.displayAlert" ? 1 : null;
  }, { fetch: async (_url, init) => { bodies.push(JSON.parse(init.body)); return response(commands.shift()); } }), {
    code: "CURSOR_UNAVAILABLE", message: "Document.insertField: Synthetic cursor failure",
  });
  assert.deepEqual(calls, ["Document.insertField", "Document.displayAlert", "Document.complete"]);
  assert.equal(bodies[2].error, "CURSOR_UNAVAILABLE");
  assert.equal(bodies[3].error, "CURSOR_UNAVAILABLE");
});

test("lost initial dispatch or response cannot answer or cancel a newly owned native transaction", async () => {
  for (const stage of ["dispatch", "response", "response-json"]) {
    const requests = [], calls = [];
    let newOwner = false;
    await assert.rejects(runZoteroCitingCommand("refresh", documentId, async command => {
      calls.push(command); return [];
    }, { fetch: async (url, init) => {
      requests.push({ url, body: JSON.parse(init.body) });
      if (url.endsWith("/execCommand") && stage !== "dispatch") {
        return response({ command: "Document.getFields", arguments: [documentId, "Http"] });
      }
      if (newOwner) assert.fail("an extra response would steal another native transaction");
      newOwner = true;
      if (stage === "response-json") return new Response("incomplete JSON", { status: 200 });
      throw new Error("synthetic response loss");
    } }), error => {
      assert.equal(error.code, stage === "response-json" ? "INVALID_ZOTERO_PROTOCOL" : "ZOTERO_UNAVAILABLE");
      assert.equal(error.details.zoteroCleanupIncomplete, true);
      assert.equal(error.details.zoteroTransactionStarted, undefined);
      assert.match(error.message, /cleanup could not be confirmed/);
      return true;
    });
    assert.equal(requests.length, stage === "dispatch" ? 1 : 2);
    assert.deepEqual(calls, stage === "dispatch" ? [] : ["Document.getFields"]);
  }
});

test("invalid and exhausted citing deadlines cannot dispatch a native command", async () => {
  for (const timeoutMs of [0, -1, 1.5, "20", Infinity, 2 ** 31]) {
    let requests = 0;
    await assert.rejects(runZoteroCitingCommand("refresh", documentId, async () => null, {
      timeoutMs, fetch: async () => { requests++; return response({ command: "Document.complete", arguments: [] }); },
    }), { code: timeoutMs === 0 ? "ZOTERO_TIMEOUT" : "INVALID_DEADLINE" });
    assert.equal(requests, 0);
  }
});

test("an expired native response or document callback cannot outrun the citing timer after sleep", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  for (const stage of ["native", "adapter", "completion"]) {
    const calls = [], bodies = [];
    const pending = stage === "completion" ? "Document.complete" : "Field.setText";
    await assert.rejects(runZoteroCitingCommand("refresh", documentId, async command => {
      calls.push(command);
      if (stage !== "native" && command === pending) t.mock.timers.tick(5000);
      return null;
    }, { timeoutMs: 5000, fetch: async (_url, init) => {
      bodies.push(JSON.parse(init.body));
      if (bodies.length === 1 && stage === "native") t.mock.timers.tick(5000);
      return response({ command: bodies.length === 1 ? pending : "Document.complete", arguments: [documentId] });
    } }), { code: "ZOTERO_TIMEOUT" });
    assert.deepEqual(calls, stage === "adapter" ? [pending, "Document.complete"] : ["Document.complete"]);
    assert.equal(bodies.length, stage === "completion" ? 1 : 2);
    if (bodies.length === 2) assert.equal(bodies[1].error, "ZOTERO_TIMEOUT");
  }
});

test("a suspended cleanup cannot respond again or confirm a late local release", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  for (const stage of ["remote", "local"]) {
    const calls = [];
    let requests = 0;
    await assert.rejects(runZoteroCitingCommand("refresh", documentId, async command => {
      calls.push(command);
      if (command === "Document.complete") t.mock.timers.tick(20_000);
      return command === "Document.displayAlert" ? 0 : null;
    }, { fetch: async () => {
      requests++;
      if (requests === 1) return response({ command: "Document.displayAlert", arguments: [documentId, "Synthetic", 2, 1] });
      if (requests === 2) return response({ command: "Document.activate", arguments: [documentId] });
      if (stage === "remote" && requests === 3) {
        t.mock.timers.tick(20_000);
        return response({ command: "Field.delete", arguments: [documentId, "Ab3xY9"] });
      }
      return response({ command: "Document.complete", arguments: [documentId] });
    } }), error => {
      assert.deepEqual(error.details, stage === "remote" ? { zoteroCleanupIncomplete: true } : { zoteroLocalCleanupIncomplete: true });
      return true;
    });
    assert.equal(requests, 3);
    assert.deepEqual(calls, stage === "remote" ? ["Document.displayAlert"] : ["Document.displayAlert", "Document.complete"]);
  }
});

test("deadline bounds an unresponsive adapter and drains only its known pending command", { timeout: 1000 }, async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  const calls = [], requests = [];
  let finishOriginal;
  await assert.rejects(runZoteroCitingCommand("refresh", documentId, async command => {
    calls.push(command);
    if (command !== "Document.getFields") return null;
    // Expire the request only once the adapter has a pending command.
    const pending = new Promise(resolve => { finishOriginal = resolve; });
    queueMicrotask(() => t.mock.timers.tick(5));
    return pending;
  }, { timeoutMs: 5, fetch: async (url, init) => {
    requests.push({ url, body: JSON.parse(init.body) });
    return response({ command: requests.length === 1 ? "Document.getFields" : "Document.complete", arguments: [documentId] });
  } }), { code: "ZOTERO_TIMEOUT" });
  assert.deepEqual(calls, ["Document.getFields", "Document.complete"]);
  assert.equal(requests.length, 2);
  assert.equal(requests[1].body.error, "ZOTERO_TIMEOUT");
  finishOriginal([]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests.length, 2, "a late browser callback cannot answer a later native transaction");
});

test("cleanup refuses malformed and foreign alerts without selecting actions in another document", async () => {
  for (const next of [
    { invalid: true },
    { command: "Document.displayAlert", arguments: [documentId, "Synthetic", 0, 4] },
    { command: "Document.displayAlert", arguments: ["2OtherDocumentId", "Synthetic", 0, 2] },
    { command: "Document.complete", arguments: ["2OtherDocumentId"] },
    { command: "Document.complete", arguments: [documentId, "unexpected"] },
    { command: "Document.activate", arguments: ["2OtherDocumentId"] },
    { command: "Document.activate", arguments: [documentId, "unexpected"] },
    { command: "Field.delete", arguments: ["2OtherDocumentId", "Ab3xY9"] },
  ]) {
    const commands = [{ command: "Document.unsupported", arguments: [documentId] }, next];
    let posts = 0;
    await assert.rejects(runZoteroCitingCommand("refresh", documentId, async () => assert.fail("cleanup must not access a document"), {
      fetch: async () => { posts += 1; return response(commands.shift()); },
    }), error => error.code === "UNSUPPORTED_ZOTERO_COMMAND" && error.details.zoteroCleanupIncomplete === true);
    assert.equal(posts, 2);
  }
});

test("a completion received with the final permitted cleanup response still releases the document", async () => {
  for (const cancel of [false, true]) {
    let replies = 0;
    const calls = [];
    const run = runZoteroCitingCommand("refresh", documentId, async command => {
      calls.push(command);
      return command === "Document.displayAlert" ? 0 : null;
    }, { fetch: async url => {
      if (url.endsWith("/execCommand")) return response(cancel
        ? { command: "Document.displayAlert", arguments: [documentId, "Synthetic", 1, 1] }
        : { command: "Document.unsupported", arguments: [documentId] });
      replies++;
      return response(replies === 64 + Number(cancel)
        ? { command: "Document.complete", arguments: [documentId] }
        : { command: "Field.delete", arguments: [documentId, "Ab3xY9"] });
    } });
    if (cancel) assert.deepEqual(await run, { completed: false, outcome: "cancelled", steps: 66 });
    else await assert.rejects(run, error => error.code === "UNSUPPORTED_ZOTERO_COMMAND" && !error.details?.zoteroCleanupIncomplete);
    assert.deepEqual(calls, cancel ? ["Document.displayAlert", "Document.complete"] : ["Document.complete"]);
    assert.equal(replies, 64 + Number(cancel));
  }
});

test("cleanup is bounded to 64 responses and never executes repeated mutation commands", async () => {
  let responses = 0;
  await assert.rejects(runZoteroCitingCommand("refresh", documentId, async () => assert.fail("failed workflow must not mutate a document"), {
    fetch: async url => {
      if (url.endsWith("/respond")) responses += 1;
      return response({ command: url.endsWith("/respond") ? "Field.delete" : "Document.unsupported", arguments: [documentId, "Ab3xY9"] });
    },
  }), error => error.code === "UNSUPPORTED_ZOTERO_COMMAND" && error.details.zoteroCleanupIncomplete === true);
  assert.equal(responses, 64);
});

test("native completion cannot be responded to even when local cleanup fails", async () => {
  const commands = [{ command: "Document.unsupported", arguments: [documentId] },
    { command: "Document.complete", arguments: [documentId] }];
  let requests = 0;
  await assert.rejects(runZoteroCitingCommand("refresh", documentId, async () => { throw new Error("local cleanup unavailable"); }, {
    fetch: async () => { requests += 1; return response(commands.shift()); },
  }), error => {
    assert.equal(error.code, "UNSUPPORTED_ZOTERO_COMMAND");
    assert.equal(error.details.zoteroLocalCleanupIncomplete, true);
    assert.equal(error.details.zoteroCleanupIncomplete, undefined);
    return true;
  });
  assert.equal(requests, 2);
});

test("an aborted response stream is cancelled without an ambiguous cleanup response", { timeout: 1000 }, async () => {
  let cancelled = false, requests = 0;
  const controller = new AbortController();
  const body = new ReadableStream({
    pull() { controller.abort(); },
    cancel() { cancelled = true; },
  }, { highWaterMark: 0 });
  await assert.rejects(runZoteroCitingCommand("refresh", documentId, async () => assert.fail("incomplete response cannot dispatch a command"), {
    signal: controller.signal, fetch: async () => { requests += 1; return new Response(body, { status: 200 }); },
  }), error => error.code === "ZOTERO_TIMEOUT" && error.details.zoteroCleanupIncomplete === true);
  assert.equal(cancelled, true);
  assert.equal(requests, 1);
});

test("an aborted stream preserves timeout when its asynchronous cancellation fails", async () => {
  const controller = new AbortController();
  let requests = 0, cancellations = 0;
  const body = new ReadableStream({
    pull() { controller.abort(); },
    cancel() { cancellations += 1; return Promise.reject(new Error("Synthetic cancellation failure")); },
  }, { highWaterMark: 0 });
  await assert.rejects(runZoteroCitingCommand("refresh", documentId,
    async () => assert.fail("an incomplete reply cannot dispatch a document command"), {
      signal: controller.signal,
      fetch: async () => { requests += 1; return new Response(body); },
    }), error => error.code === "ZOTERO_TIMEOUT" && error.details.zoteroCleanupIncomplete === true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(cancellations, 1);
  assert.equal(requests, 1, "failed cancellation cannot trigger an ownership-ambiguous response");
});

test("non-stream response bodies obey JSON, byte and deadline bounds without extra native responses", async () => {
  const complete = JSON.stringify({ command: "Document.complete", arguments: [documentId] });
  for (const mode of ["complete", "invalid-command", "oversized", "read-failure", "timeout"]) {
    const controller = new AbortController();
    let requests = 0, completions = 0;
    const operation = runZoteroCitingCommand("refresh", documentId, async command => {
      assert.equal(command, "Document.complete"); completions += 1; return null;
    }, { signal: controller.signal, fetch: async () => {
      requests += 1;
      return { ok: true, status: 200, headers: new Headers(), body: null, text: async () => {
        if (mode === "oversized") return " ".repeat(2 * 1024 * 1024 + 1);
        if (mode === "read-failure") throw new Error("Synthetic private response data must not escape.");
        if (mode === "timeout") { controller.abort(); return new Promise(() => {}); }
        return mode === "invalid-command" ? JSON.stringify("invalid nested JSON command") : complete;
      } };
    } });
    if (mode === "complete") assert.deepEqual(await operation, { completed: true, steps: 1 });
    else await assert.rejects(operation, error => {
      assert.equal(error.code, mode === "read-failure" ? "ZOTERO_PROTOCOL_ERROR" : mode === "timeout" ? "ZOTERO_TIMEOUT" : "INVALID_ZOTERO_PROTOCOL");
      assert.equal(error.details.zoteroCleanupIncomplete, true);
      assert.doesNotMatch(error.message, /private response data/);
      return true;
    });
    assert.equal(completions, mode === "complete" ? 1 : 0);
    assert.equal(requests, 1, "completion and unknown replies must not be answered again");
  }
});

test("pre-dispatch cancellation has no native ownership and complete callback failure never posts again", async () => {
  const controller = new AbortController(); controller.abort();
  let requests = 0;
  await assert.rejects(runZoteroCitingCommand("refresh", documentId,
    async () => assert.fail("pre-dispatch cancellation cannot access a document"), {
      signal: controller.signal,
      fetch: async () => { requests += 1; assert.fail("a cancelled request cannot be dispatched"); },
    }), error => error.code === "ZOTERO_TIMEOUT" && error.details?.zoteroCleanupIncomplete === undefined);
  await assert.rejects(runZoteroCitingCommand("refresh", documentId, async () => {
    throw Object.assign(new Error("Synthetic local completion failure"), { code: "LOCAL_COMPLETE_FAILED" });
  }, { fetch: async () => { requests += 1; return response({ command: "Document.complete", arguments: [documentId] }); } }), {
    code: "LOCAL_COMPLETE_FAILED", message: "Synthetic local completion failure",
  });
  assert.equal(requests, 1, "a failed completion callback cannot reply to a later native transaction");
});

test("fails closed for busy, unknown, or malformed Zotero protocol responses", async () => {
  await assert.rejects(
    runZoteroCitingCommand("refresh", documentId, async () => null, {
      fetch: async () => response({ error: true }, 503),
    }),
    { code: "ZOTERO_BUSY" },
  );
  await assert.rejects(
    runZoteroCitingCommand("removeCodes", documentId, async () => null),
    { code: "UNKNOWN_ZOTERO_COMMAND" },
  );
  await assert.rejects(
    runZoteroCitingCommand("refresh", documentId, async () => null, {
      fetch: async () => response({ command: "Shell.execute", arguments: [] }),
    }),
    { code: "UNSUPPORTED_ZOTERO_COMMAND" },
  );
});

test("cancels a streamed citing response as soon as it exceeds the byte limit", async () => {
  const chunk = new Uint8Array(128 * 1024).fill(0x20);
  let produced = 0;
  let cancelled = false;
  const body = new ReadableStream({
    pull(controller) {
      produced += 1;
      controller.enqueue(chunk);
    },
    cancel() {
      cancelled = true;
      return Promise.reject(new Error("test cancellation failure"));
    },
  }, { highWaterMark: 0 });

  await assert.rejects(
    runZoteroCitingCommand("refresh", documentId, async () => null, {
      fetch: async () => new Response(body, {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    }),
    { code: "INVALID_ZOTERO_PROTOCOL" },
  );
  assert.equal(cancelled, true);
  assert.ok(produced <= 17, `stream produced ${produced} chunks before cancellation`);
});

test("a 100-citation refresh completes its read/text/code round trip", async () => {
  const commands = [{ command: "Document.getFields", arguments: ["Http"] }];
  for (let index = 0; index < 100; index++) {
    const id = String(index).padStart(6, "0");
    commands.push({ command: "Field.getText", arguments: [id] },
      { command: "Field.setText", arguments: [id, "<i>Fixture</i> plain"] },
      { command: "Field.setCode", arguments: [id, "ITEM CSL_CITATION {}"] });
  }
  commands.push({ command: "Document.complete", arguments: [] });
  const visited = [];
  const result = await runZoteroCitingCommand("refresh", documentId,
    async (command, args) => { visited.push([command, args]); return null; },
    { fetch: async () => response(commands.shift()) });
  assert.equal(result.steps, 302);
  assert.equal(visited.filter(([command]) => command === "Field.setText").length, 100);
});

test("large command budgets still stop infinite protocols and cancellation", async () => {
  await assert.rejects(runZoteroCitingCommand("refresh", documentId, async () => null,
    { fetch: async () => response({ command: "Document.getFields", arguments: [] }) }), { code: "ZOTERO_PROTOCOL_LIMIT" });
  const controller = new AbortController();
  await assert.rejects(runZoteroCitingCommand("refresh", documentId, async () => { controller.abort(); return null; },
    { signal: controller.signal, fetch: async () => response({ command: "Document.getFields", arguments: [] }) }), { code: "ZOTERO_TIMEOUT" });
});
