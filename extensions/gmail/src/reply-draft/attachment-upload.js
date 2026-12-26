(function (root, factory) {
  "use strict";
  const api = factory(typeof module === "object" && module.exports ? require("../gmail-compose-body.js") : root.KosajiGmailComposeBodySelector);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.KosajiReplyAttachmentUpload = api;
})(globalThis, function (editorSelector) {
  "use strict";
  const COMPOSE = 'form, [role="dialog"], .M9, .AD, .h7';
  function compose(editor) {
    const root = editor.closest(COMPOSE) || editor.parentElement;
    if (!root?.isConnected) throw new Error("attachment_editor_changed");
    const editors = [...root.querySelectorAll(editorSelector)].filter(candidate => !candidate.closest(".a3s"));
    if (editors.length !== 1 || editors[0] !== editor) throw new Error("attachment_editor_changed");
    return root;
  }
  function inCompose(root, element) {
    const owner = element.closest(COMPOSE);
    return root.contains(element) && (!owner || owner === root);
  }
  function rows(root, editor) {
    return [...root.querySelectorAll('a[download_url], .dL, .a1V, [data-attachment-id]')]
      .filter(row => inCompose(root, row) && !editor.contains(row) && !row.closest(".a3s"));
  }
  function matches(row, filename) {
    if (row.getAttribute("data-filename") === filename || row.getAttribute("title") === filename || row.textContent.trim() === filename) return true;
    const download = row.getAttribute("download_url");
    if (download && download.slice(download.indexOf(":") + 1).startsWith(`${filename}:`)) return true;
    // Gmail's compose link includes the size; its .vI child holds only the name.
    return [...row.querySelectorAll("a, .vI, [data-filename], [title]")].some(child => child.textContent.trim() === filename || child.getAttribute("data-filename") === filename || child.getAttribute("title") === filename);
  }
  function ready(row) {
    if (row.getAttribute("role") === "progressbar" || row.querySelector('[role="progressbar"], progress, [aria-busy="true"]') || row.getAttribute("aria-busy") === "true") return false;
    return Boolean(identity(row).trim());
  }
  function identity(row) {
    return row.getAttribute("download_url") || row.getAttribute("data-attachment-id") || row.querySelector('a[download_url]')?.getAttribute("download_url") || row.querySelector('input[name="attach"]')?.value || "";
  }
  function matchingRow(root, editor, filename) {
    let match;
    for (const row of rows(root, editor)) {
      // A nested download link can appear before its row stops uploading.
      if (match?.contains(row) || !matches(row, filename)) continue;
      if (match) throw new Error("attachment_already_present");
      match = row;
    }
    return match;
  }
  function confirmed(row, known) {
    return row && known?.row === row && ready(row) && identity(row) === known.identity;
  }
  function verify(editor, files, uploaded) {
    const root = compose(editor);
    for (const item of files) {
      const row = matchingRow(root, editor, item.filename);
      if (!confirmed(row, uploaded.get(item.sha256 + ":" + item.filename))) throw new Error("attachment_upload_failed");
    }
  }
  async function decode(file, environment = globalThis) {
    const data = environment.atob(file.data), bytes = new Uint8Array(data.length);
    if (data.length !== file.size) throw new Error("attachment_changed");
    for (let i = 0; i < data.length; i++) bytes[i] = data.charCodeAt(i);
    const digest = await environment.crypto.subtle.digest("SHA-256", bytes);
    if ([...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("") !== file.sha256) throw new Error("attachment_changed");
    return new environment.File([bytes], file.filename, { type: file.mimeType });
  }
  async function attach(editor, files, context, environment = globalThis) {
    const root = compose(editor), completed = [];
    function checkEditor() {
      if (!context.current() || compose(editor) !== root) throw new Error("cancelled");
    }
    // Check the full selection before Gmail receives the first file. A later
    // failure cannot safely undo a file already added to the user's draft.
    const names = new Set(), pending = new Map();
    checkEditor();
    for (const item of files) {
      if (names.has(item.filename)) throw new Error("attachment_already_present");
      names.add(item.filename);
      const previous = matchingRow(root, editor, item.filename);
      if (previous) {
        const known = context.uploaded.get(item.sha256 + ":" + item.filename);
        if (confirmed(previous, known)) { completed.push(item); continue; }
        throw new Error("attachment_already_present");
      }
      pending.set(item, null);
    }
    for (const item of pending.keys()) {
      checkEditor();
      pending.set(item, await decode(item, environment));
    }
    // Digest verification and Gmail's drag handlers can both change the draft.
    function checkTarget() {
      checkEditor();
      if (completed.length) verify(editor, completed, context.uploaded);
      for (const item of pending.keys()) {
        if (matchingRow(root, editor, item.filename)) throw new Error("attachment_already_present");
      }
    }
    for (const [item, file] of pending) {
      checkTarget();
      const transfer = new environment.DataTransfer(); transfer.items.add(file);
      transfer.effectAllowed = "copy"; transfer.dropEffect = "copy";
      // Never follow controls inside an email body. Prefer an existing native
      // file input; otherwise use Gmail's normal file-drop event in this compose.
      const inputs = [...root.querySelectorAll('input[type="file"]')].filter(input => !input.closest(".a3s") && !editor.contains(input));
      if (inputs.length > 1) throw new Error("attachment_editor_changed");
      context.dispatch(() => {
        if (inputs.length === 1) {
          const input = inputs[0];
          if (!inCompose(root, input) || input.disabled || (input.form && !input.form.contains(editor))) {
            throw new Error("attachment_editor_changed");
          }
          input.files = transfer.files;
          input.dispatchEvent(new environment.Event("change", { bubbles: true }));
        } else {
          const target = root;
          const bounds = target.getBoundingClientRect();
          for (const type of ["dragenter", "dragover", "drop"]) {
            checkTarget();
            target.dispatchEvent(new environment.DragEvent(type, {
              dataTransfer: transfer, bubbles: true, cancelable: true,
              clientX: bounds.left + bounds.width / 2, clientY: bounds.top + bounds.height / 2
            }));
          }
        }
      });
      const deadline = (context.now || Date.now)() + (context.timeoutMs || 45000);
      let uploaded;
      while ((context.now || Date.now)() < deadline) {
        checkEditor();
        const row = matchingRow(root, editor, item.filename);
        if (row && ready(row)) { uploaded = row; break; }
        await (context.delay || (ms => new Promise(resolve => setTimeout(resolve, ms))))(100);
      }
      if (!uploaded) throw new Error("attachment_upload_failed");
      context.uploaded.set(item.sha256 + ":" + item.filename, { row: uploaded, identity: identity(uploaded) });
      pending.delete(item);
      completed.push(item);
    }
    verify(editor, completed, context.uploaded);
    return files.map(item => item.filename);
  }
  return Object.freeze({ compose, matches, ready, decode, attach, verify });
});
