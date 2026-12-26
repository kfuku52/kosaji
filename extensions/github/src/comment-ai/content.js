(function initCommentAiContent() {
  "use strict";

  const api = globalThis.KosajiGithubCommentAiProtocol;
  const { t, errorText, request, readSettings } = globalThis.KosajiGithubCommentAiClient;
  const composers = globalThis.KosajiGithubQuickRepliesCore;
  const markdown = '[data-testid="markdown-body"], .markdown-body';
  const issueForm = ':is([data-testid="issue-create-pane-container"], [class*="IssueCreatePageContainer__"], [class*="CreateIssueFormWrapper__"])';
  const reactIssueBody = `${issueForm} :is([class*="commentBox__"], [class*="formElementsContainer__"]) textarea`;
  const legacyIssueBody = 'textarea#issue_body, textarea[name="issue[body]"]';
  const titleSelector = 'input:is(#issue-title, #issue-title-input, #issue_title, [name="issue[title]"], [name="title"], ' +
    '[data-testid="issue-title-input"], [data-testid="issue-title"], [aria-label="Add a title"], [placeholder="Title"], [placeholder="タイトル"])';
  let mounted;
  let provider = "";
  let providerState = "loading";
  let localRevision = 0;

  function isDisplayed(node) {
    if (!node || node.closest('[hidden], [aria-hidden="true" i], [inert]')) return false;
    return node.checkVisibility
      ? node.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true })
      : node.getClientRects().length > 0 && getComputedStyle(node).visibility === "visible";
  }

  function readDisplayedText(node) {
    return isDisplayed(node) ? (node.innerText ?? node.textContent ?? "").trim() : "";
  }

  function displayedRoots(selector) {
    const roots = [];
    for (const node of document.querySelectorAll(selector)) {
      if (node.closest(markdown) || !isDisplayed(node) || roots[0]?.contains(node)) continue;
      roots.push(node);
      if (roots.length > 1) break;
    }
    return roots;
  }

  function issueContext() {
    // During navigation, two Issues can briefly be present on the same page.
    const [heading, otherHeading] = displayedRoots('[data-testid="issue-title"]');
    const [viewer, otherViewer] = displayedRoots('[data-testid="issue-body-viewer"]');
    const [list, otherList] = displayedRoots('[data-testid="issue-timeline-container"], #issue-timeline');
    if (!viewer || otherHeading || otherViewer || otherList) return { error: "history_unavailable" };
    const title = readDisplayedText(heading);
    if (!title) return { error: "history_unavailable" };
    const body = readDisplayedText(viewer.querySelector(markdown));
    if (body.length > api.MAX_TEXT) return { error: "too_large" };
    const comments = [];
    let units = title.length + body.length;
    for (const comment of list?.querySelectorAll('[data-testid^="comment-viewer-outer-box-"]') ?? []) {
      if (comment.closest(markdown)) continue;
      const text = readDisplayedText(comment.querySelector(markdown));
      if (!text) continue;
      if (comments.length === api.MAX_COMMENTS || text.length > api.MAX_TEXT) return { error: "too_large" };
      const author = readDisplayedText(comment.querySelector('[data-testid="comment-header-left-side-items"] a'));
      units += author.length + text.length;
      if (units > api.MAX_BYTES) return { error: "too_large" };
      comments.push({ author, body: text });
    }
    return { issue: { title, body, comments } };
  }

  async function copyProposal(proposal) {
    let timer;
    try {
      return await Promise.race([
        navigator.clipboard.writeText(proposal).then(() => "copied"),
        new Promise(resolve => { timer = setTimeout(() => resolve("copy_unconfirmed"), 10000); })
      ]);
    } catch {
      return "copy_failed";
    } finally {
      clearTimeout(timer);
    }
  }

  function selectProposal(text, proposal, focus) {
    // A clipboard permission prompt may outlast the user's next interaction.
    if (document.activeElement !== focus || document.hasFocus?.() === false) return false;
    try {
      const selection = document.getSelection();
      if (!selection?.isCollapsed) return false;
      selection.selectAllChildren(text);
      return selection.toString() === proposal;
    } catch {
      return false;
    }
  }

  function node(tag, label) {
    const element = document.createElement(tag);
    if (label) element.textContent = t(label);
    return element;
  }

  function button(label, action) {
    const element = node("button", label);
    element.type = "button";
    element.className = "kosaji-quick-replies__button";
    element.addEventListener("click", event => {
      if (event.isTrusted) action();
    });
    return element;
  }

  function issueFormSelector(watchTitle = false) {
    const path = api.issueCreationPath(location.pathname);
    if (!path) return "";
    const body = path.endsWith("/new") ? `${reactIssueBody}, ${legacyIssueBody}` : reactIssueBody;
    return watchTitle ? `${body}, ${titleSelector}` : body;
  }

  function findIssueTitle(composer) {
    const form = composer.closest("form") || composer.closest(issueForm);
    let title = null;
    for (const field of form?.querySelectorAll?.(titleSelector) ?? []) {
      // A create pane can contain unrelated forms alongside a form-free body.
      if (field.form !== composer.form || !composers.isEditableTitle(field)) continue;
      if (title) return null;
      title = field;
    }
    return title;
  }

  function findIssueBody(selector) {
    if (!selector) return null;
    let preferred = null;
    for (const editor of document.querySelectorAll(selector)) {
      if (!composers.isEditableTextarea(editor)) continue;
      if (editor === document.activeElement) return editor;
      if (!preferred || editor === mounted?.composer) preferred = editor;
    }
    return preferred;
  }

  function pageKey(isIssueForm) {
    return isIssueForm ? location.href.split("#")[0] : api.issuePath(location.pathname);
  }

  function create(composer, page, isIssueForm, title, saved) {
    const anchor = composers.findToolbarAnchor(composer);
    const root = node("section");
    root.id = "kosaji-comment-ai";
    root.setAttribute("aria-label", t("title"));
    const controls = node("div");
    controls.className = "kosaji-comment-ai__actions";
    const guide = node("input");
    guide.type = "text";
    guide.addEventListener("keydown", event => {
      if (event.key === "Enter" && !event.isComposing) event.preventDefault();
      event.stopPropagation();
    });
    guide.maxLength = api.MAX_INSTRUCTIONS;
    guide.value = saved.guidance ?? "";
    let beforeComposition = null;
    guide.addEventListener("compositionstart", () => {
      beforeComposition = guide.value;
      updateActions();
    });
    guide.addEventListener("compositionend", () => {
      beforeComposition = null;
      updateActions();
    });
    guide.id = "kosaji-comment-ai-guidance";
    const label = node("label", "guidance");
    label.htmlFor = guide.id;
    label.append(guide);
    const status = node("p");
    status.className = "kosaji-comment-ai__status";
    status.tabIndex = -1;
    status.setAttribute("role", "status");
    const draft = isIssueForm ? null : button("draft", () => start("draft"));
    const polish = button(isIssueForm ? "polish_issue" : "polish", () => start("polish"));
    function titleAction() {
      const action = button("suggest_title", () => {
        if (action === suggest) start("title");
      });
      return action;
    }
    let suggest = title && titleAction();
    const cancel = button("cancel", () => {
      if (!running || !current()) return;
      const previous = running.previous;
      stop();
      restorePreview(previous, t("cancelled"));
    });
    const settingsStatus = node("p");
    settingsStatus.setAttribute("role", "status");
    const retry = button("retry_settings", () => {
      if (current() && providerState === "failed") loadProvider();
    });
    const settings = button("settings", () => settingsAction.open());
    const settingsAction = composers.createSettingsAction(
      "kosaji-open-comment-ai-settings", settings, settingsStatus, current
    );
    if (draft) controls.append(draft);
    controls.append(polish);
    if (suggest) controls.append(suggest);
    controls.append(cancel, retry, settings);
    root.append(controls, label, status, settingsStatus);
    let buttons = Array.from(controls.children);
    let revision = 0;
    let composing = saved.composing ?? false;
    let titleRevision = 0;
    let titleComposing = saved.titleComposing ?? false;
    let running;
    let preview;

    function intact() {
      return root.isConnected && composer.isConnected && anchor.parentElement === root.parentElement &&
        anchor.contains(composer) && controls.parentElement === root && label.parentElement === root &&
        guide.parentElement === label && status.parentElement === root && settingsStatus.parentElement === root &&
        buttons.every(button => button.parentElement === controls);
    }

    function current() {
      return mounted?.root === root && intact() && pageKey(isIssueForm) === page && composer === (isIssueForm
        ? findIssueBody(issueFormSelector()) : composers.findCommentComposer(document));
    }

    function unchanged(snapshot) {
      return !composing && snapshot.revision === revision && snapshot.body === composer.value && current() &&
        (!snapshot.isTitle || (!titleComposing && snapshot.titleRevision === titleRevision &&
          title.value === snapshot.original && title === findIssueTitle(composer)));
    }

    function sameIssue(snapshot) {
      // Only Draft reply depends on the visible timeline. Expanding it or
      // receiving a new comment can change the context without a URL change.
      return !snapshot.issue || JSON.stringify(issueContext().issue) === JSON.stringify(snapshot.issue);
    }

    function replace(snapshot, proposal, valid) {
      const guard = () => valid() && unchanged(snapshot) && sameIssue(snapshot);
      if (!guard()) return false;
      return snapshot.isTitle ? composers.replaceIssueTitle(title, proposal, guard)
        : composers.replaceCommentDraft(composer, proposal, guard);
    }

    function render() {
      const connected = Boolean(provider);
      const waiting = providerState === "retrying";
      const followRetry = waiting && document.activeElement === retry;
      const finishedRetry = retry.disabled && !waiting;
      const resume = finishedRetry && document.activeElement === status;
      polish.hidden = label.hidden = !connected;
      if (suggest) suggest.hidden = !connected;
      if (draft) draft.hidden = !connected;
      cancel.hidden = !running;
      retry.hidden = providerState !== "failed" && !waiting;
      retry.disabled = waiting;
      if (waiting) status.textContent = t("loading_settings");
      if (providerState === "failed") status.textContent = t("provider_load_failed");
      if (finishedRetry && providerState === "ready" && !connected) status.textContent = t("disconnected");
      guide.disabled = Boolean(running);
      updateActions();
      if ((followRetry || resume) && document.hasFocus?.() !== false && current()) {
        // Follow the keyboard only while focus remains on the pending retry.
        const next = [retry, draft, polish, settings].find(button => button && !button.hidden && !button.disabled);
        (waiting || !next ? status : next).focus?.({ preventScroll: true });
      }
    }

    function updateActions() {
      const busy = Boolean(running) || composing || beforeComposition !== null;
      const hasText = /\S/.test(composer.value);
      if (draft) draft.disabled = busy || hasText;
      polish.disabled = busy || !hasText;
      if (suggest) suggest.disabled = busy || !hasText || titleComposing;
      if (preview) preview.apply.disabled = !unchanged(preview.snapshot);
    }

    function stop() {
      running?.cancel();
      running = null;
    }

    function dismiss() {
      preview?.remove();
      preview = null;
    }

    function repairPreview() {
      if (!preview) return;
      if (preview.intact()) return preview.checkLimit();
      const { snapshot, proposal, retryMessage } = preview;
      dismiss();
      showPreview(snapshot, proposal, retryMessage);
    }

    function restorePreview(previous, message) {
      if (previous) return showPreview(previous.snapshot, previous.proposal, message);
      status.textContent = message;
      render();
    }

    function showPreview(snapshot, proposal, retryMessage = "") {
      const panel = node("div");
      panel.className = "kosaji-comment-ai__preview";
      let original;
      if (snapshot.original) {
        panel.append(node("h4", "original"));
        original = node("pre");
        original.textContent = snapshot.original;
        panel.append(original);
      }
      const text = node("pre");
      text.textContent = proposal;
      const heading = snapshot.isTitle ? "proposed_title" : "proposal";
      panel.append(node("h4", retryMessage ? "previous_" + heading : heading), text);
      const actions = node("div");
      actions.className = "kosaji-comment-ai__actions";
      function active() {
        return preview?.root === panel && preview.intact();
      }
      function displayed() {
        return active() && text.textContent === proposal && (!original || original.textContent === snapshot.original);
      }
      const field = snapshot.isTitle ? title : composer;
      let reviewedLimit;
      function review() {
        reviewedLimit = field.maxLength;
        const tooLong = composers.exceedsFieldLimit(field, proposal);
        const changed = !unchanged(snapshot);
        apply.hidden = tooLong || changed || !sameIssue(snapshot);
        status.textContent = tooLong ? t(snapshot.isTitle ? "title_too_long" : "body_too_long")
          : changed ? errorText("editor_changed") : apply.hidden ? t("history_changed") : t("preview_ready");
        if (retryMessage) status.textContent = retryMessage + " " + status.textContent;
        render();
      }
      const apply = button("apply", () => {
        if (!displayed() || apply.hidden || !current()) return;
        const applied = replace(snapshot, proposal, displayed);
        if (!displayed()) return;
        if (applied) {
          dismiss();
          status.textContent = t("applied");
          render();
        } else review();
      });
      const copy = button("copy", async () => {
        if (copy.disabled || !displayed() || !current()) return;
        copy.disabled = true;
        const previousStatus = status.textContent;
        const focus = document.activeElement;
        const result = await copyProposal(proposal);
        copy.disabled = false;
        if (displayed() && current() && status.textContent === previousStatus) {
          status.textContent = t(result === "copy_failed" && selectProposal(text, proposal, focus) ? "copy_selected" : result);
        }
      });
      function closePreview() {
        if (!active() || !current()) return;
        dismiss();
        status.textContent = "";
        render();
        const source = snapshot.isTitle ? suggest : snapshot.issue ? draft : polish;
        (source.disabled ? guide : source).focus?.();
      }
      const close = button("close", closePreview);
      panel.addEventListener("keydown", event => {
        if (!event.isTrusted || event.key !== "Escape" || event.isComposing || !active()) return;
        event.preventDefault();
        event.stopPropagation();
        closePreview();
      });
      actions.append(apply, copy, close);
      panel.append(actions);
      root.append(panel);
      const parts = Array.from(panel.children);
      const buttons = [apply, copy, close];
      preview = {
        root: panel, apply, snapshot, proposal, retryMessage,
        checkLimit() { if (field.maxLength !== reviewedLimit) review(); },
        intact() {
          return panel.parentElement === root && parts.every(part => part.parentElement === panel) &&
            buttons.every(button => button.parentElement === actions);
        },
        remove() {
          for (const child of [...parts, ...buttons]) {
            if (!panel.contains(child)) child.remove();
          }
          panel.remove();
        }
      };
      review();
    }

    function canAutoFill(field) {
      // Disabling the clicked action normally leaves focus on the page body.
      // An explicit move to another control or tab takes priority over a reply.
      const active = document.activeElement;
      return document.hasFocus?.() !== false && (!active || active === document.body || active === field);
    }

    async function start(type) {
      if (!current() || running || !provider || composing || beforeComposition !== null) return;
      const isTitle = type === "title";
      if (isTitle && (!title || titleComposing || title !== findIssueTitle(composer))) return;
      const bodyText = composer.value;
      const snapshot = { body: bodyText, revision, isTitle, titleRevision, original: isTitle ? title.value : bodyText };
      const hasText = /\S/.test(bodyText);
      if (type === "draft" ? hasText : !hasText) return;
      const context = { type, provider };
      const content = type === "draft" ? issueContext() : { body: snapshot.body };
      if (content.error) { status.textContent = errorText(content.error, context); return; }
      const value = { ...context, instructions: guide.value.trim(), ...content };
      const error = api.validate({ version: 1, ...value });
      if (error) { status.textContent = errorText(error, context); return; }
      snapshot.issue = content.issue;

      // Keep only the text and editor snapshot. Recreate the controls after
      // a failed retry so old clicks and clipboard callbacks stay inactive.
      const previous = preview && { snapshot: preview.snapshot, proposal: preview.proposal };
      dismiss();
      const job = { ...request(value), previous, isTitle };
      running = job;
      status.textContent = t("generating");
      render();
      const response = await job.result;
      if (running !== job) return;
      const field = isTitle ? title : composer;
      const inserted = response.ok && type !== "polish" && !snapshot.original.trim() &&
        canAutoFill(field) && !composers.exceedsFieldLimit(field, response.body) &&
        replace(snapshot, response.body, () => running === job);
      if (running !== job) return;
      running = null;
      if (!current()) { status.textContent = t("cancelled"); render(); return; }
      if (!response.ok) { restorePreview(job.previous, errorText(response.error, context)); return; }
      if (inserted) {
        status.textContent = t(isTitle ? "title_ready" : "draft_ready");
        render();
      } else showPreview(snapshot, response.body);
    }

    function edited(event) {
      if (event.currentTarget === title) {
        if (event.type !== "input") titleComposing = event.type === "compositionstart";
        titleRevision++;
        if (!preview?.snapshot.isTitle) { updateActions(); return; }
      } else {
        if (event.type !== "input") composing = event.type === "compositionstart";
        revision++;
      }
      if (preview) status.textContent = errorText("editor_changed");
      updateActions();
    }

    function followTitle(next, composingFields) {
      if (title === next) return;
      // A title redraw does not invalidate the body, its preview or guidance.
      if (running?.previous?.snapshot.isTitle) running.previous = null;
      const interrupted = running?.isTitle;
      const previous = running?.previous;
      if (interrupted) stop();
      if (preview?.snapshot.isTitle) { dismiss(); status.textContent = ""; }
      for (const event of events) {
        title?.removeEventListener(event, edited);
        next?.addEventListener(event, edited);
      }
      title = next;
      titleRevision++;
      titleComposing = Boolean(composingFields?.has(next));
      suggest?.remove();
      suggest = title && titleAction();
      if (suggest) cancel.before(suggest);
      buttons = Array.from(controls.children);
      if (interrupted) restorePreview(previous, t("cancelled"));
      else render();
    }

    const events = ["input", "compositionstart", "compositionend"];
    for (const event of events) {
      composer.addEventListener(event, edited);
      title?.addEventListener(event, edited);
    }
    anchor.before(root);
    render();

    return {
      root, composer, page, isIssueForm, followTitle, intact, repairPreview,
      needsRepair() { return !intact() || (preview && !preview.intact()); },
      editorState(nextTitle) {
        return { guidance: beforeComposition ?? guide.value, composing, titleComposing: title === nextTitle && titleComposing };
      },
      refresh() { stop(); dismiss(); status.textContent = ""; render(); },
      dispose() {
        stop();
        dismiss();
        for (const event of events) {
          composer.removeEventListener(event, edited);
          title?.removeEventListener(event, edited);
        }
        for (const child of [controls, label, guide, status, settingsStatus, ...buttons]) {
          if (!root.contains(child)) child.remove();
        }
        root.remove();
      }
    };
  }

  function mount(composer, isIssueForm = false, composingFields) {
    const page = pageKey(isIssueForm);
    const title = isIssueForm ? findIssueTitle(composer) : null;
    const sameEditor = mounted && mounted.composer === composer && mounted.page === page && mounted.isIssueForm === isIssueForm;
    if (sameEditor && mounted.intact()) {
      mounted.followTitle(title, composingFields);
      return mounted.repairPreview();
    }
    const saved = sameEditor ? mounted.editorState(title) : {};
    // Focus can move to another template field and start IME composition
    // before the scheduled scan attaches that field's own listeners.
    if (composingFields?.has(composer)) saved.composing = true;
    if (composingFields?.has(title)) saved.titleComposing = true;
    mounted?.dispose();
    mounted = composer && page ? create(composer, page, isIssueForm, title, saved) : null;
  }

  function scan(composer, composingFields) {
    const body = findIssueBody(issueFormSelector());
    mount(body || composer, Boolean(body), composingFields);
  }

  function setProvider(value, state = "ready") {
    const next = api.PROVIDERS.includes(value) ? value : "";
    if (value !== undefined && value !== "" && !next) state = "failed";
    if (next === provider && state === providerState) return;
    providerState = state;
    provider = next;
    mounted?.refresh();
  }

  async function loadProvider() {
    const revision = localRevision;
    if (providerState === "failed") setProvider(undefined, "retrying");
    try {
      const values = await readSettings(api.KEY);
      if (revision === localRevision) setProvider(values[api.KEY]);
    } catch {
      if (revision === localRevision) setProvider(undefined, "failed");
    }
  }

  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === "local" && changes[api.KEY]) {
        localRevision++;
        setProvider(changes[api.KEY].newValue);
      }
    });
    loadProvider();
  } catch { /* A reloaded extension requires a page reload. */ }

  globalThis.KosajiGithubCommentAi = { mount, scan, issueFormSelector, needsRepair: () => mounted?.needsRepair() };
})();
