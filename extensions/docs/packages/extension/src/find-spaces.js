// Docs' small Find bar only supports literal text. Keep Docs responsible for
// searching, counting, scrolling and highlighting, including off-screen pages.
(() => {
  const quickSelector = "#docs-slidingdialog-content.appsDocsUiWizFindbarFindBarContainer";
  const prefix = ".appsDocsUiWizFindandreplacedialog";
  let opening;
  let active;
  let scheduled;

  function escapeLiteral(text) {
    return text.replace(/[.*+?^$()|[\]{}\\]/g, "\\$&");
  }

  function pattern(text) {
    return escapeLiteral(text).replace(/[ \u00a0]/g, "[ \\xA0]");
  }

  function setQuery(input, value) {
    // Composition end and the following input can commit the same text.
    // Re-running Find also loses the current result on an equivalent query.
    if (input.value === value) return;
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }

  function visible(element) {
    return element.isConnected && element.checkVisibility({ checkVisibilityCSS: true });
  }

  function open(input, quick) {
    if (opening || active || document.activeElement !== input ||
        !/[ \u00a0]/.test(input.value) || !visible(input)) return;
    const more = quick.querySelector(".docs-icon-more-vert-20x20")?.closest("button");
    const controls = Array.from(quick.querySelectorAll("button"));
    const labels = controls.map(b => b.getAttribute("aria-label"));
    if (!more || more.disabled || controls[2] !== more || labels.length !== 4 ||
        !labels.every(Boolean) || new Set(labels).size !== 4) return;

    // The dialog may be created asynchronously or reused after Escape.
    const timer = setTimeout(() => { opening = null; }, 1000);
    opening = {
      value: input.value, selection: [input.selectionStart, input.selectionEnd, input.selectionDirection],
      labels, top: quick.getBoundingClientRect().top, timer,
    };
    more.click();
  }

  function connect(find, dialog, request) {
    const { value, selection, labels, top } = request;
    const surface = dialog.closest(".docsCowWizPositionedSurfaceSurface");
    const counter = dialog.querySelector(prefix + "FindInputCounter");
    const regex = dialog.querySelector(prefix + 'CheckboxAndLabel:has(a[href$="#regular_expressions"]) input[type=checkbox]');
    const close = dialog.querySelector(prefix + "CloseButtonContainer button");
    const buttons = dialog.querySelector(prefix + "ButtonsContainer");

    // Only the Find input shares a field with the match counter. Never select
    // an action by button order in a dialog that also contains Replace all.
    const field = find.parentElement?.parentElement;
    if (!surface || !counter || !regex || regex.disabled || !close || !buttons ||
        !field?.contains(counter) || field.querySelectorAll("input").length !== 1 ||
        document.activeElement !== find || !visible(find) || find.value !== value) return;

    function navigation() {
      const actions = buttons.querySelectorAll("button");
      const first = actions.length - 2;
      if (first < 0 || actions[first].textContent.trim() !== labels[0] ||
          actions[first + 1].textContent.trim() !== labels[1]) return null;
      for (let i = 0; i < first; i++) {
        const label = actions[i].textContent.trim();
        if (label === labels[0] || label === labels[1]) return null;
      }
      return [actions[first], actions[first + 1]];
    }
    let targets = navigation();
    if (!targets) return;

    const wasRegex = regex.checked;
    const bar = document.createElement("div");
    bar.className = "kosaji-find";
    const query = document.createElement("input");
    query.type = "text";
    query.autocomplete = "off";
    query.spellcheck = false;
    query.title = chrome.i18n.getMessage("find_spaces");
    query.setAttribute("aria-label", query.title);
    query.value = value;
    const count = document.createElement("span");
    count.setAttribute("role", "status");
    bar.append(query, count);

    function button(icon, label, action) {
      const control = document.createElement("button");
      control.type = "button";
      control.textContent = icon;
      control.title = label;
      control.setAttribute("aria-label", label);
      control.addEventListener("click", action);
      bar.append(control);
      return control;
    }

    function release() {
      observer.disconnect();
      active = null;
      bar.remove();
      surface.classList.remove("kosaji-find-surface");
      surface.style.removeProperty("--kosaji-find-top");
      if (regex.isConnected && regex.checked !== wasRegex) regex.click();
    }

    function details() {
      // Hand back a literal search. If the user already had regex enabled,
      // escape the text before exposing any replacement controls.
      const literal = query.value;
      release();
      setQuery(find, wasRegex ? escapeLiteral(literal) : literal);
      find.focus();
      find.select();
    }

    function search() {
      if (!regex.checked) return details();
      setQuery(find, pattern(query.value));
    }

    function move(index) {
      // Revalidate at click time even if a redraw hasn't notified us yet.
      const target = navigation()?.[index];
      if (!target || !dialog.contains(target)) return details();
      if (!target.disabled) target.click();
      if (document.activeElement !== query) query.focus();
    }

    const previous = button("↑", labels[0], () => move(0));
    const next = button("↓", labels[1], () => move(1));
    button("⋮", labels[2], details);
    button("×", labels[3], () => close.click());
    query.addEventListener("input", event => {
      if (!event.isComposing) search();
    });
    query.addEventListener("compositionend", search);
    bar.addEventListener("keydown", event => {
      if (event.isComposing) {
        event.stopPropagation();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key === "f") {
        event.preventDefault();
        event.stopPropagation();
        query.select();
      } else if (event.key === "Escape" || (event.key === "Enter" && event.target === query)) {
        event.preventDefault();
        event.stopPropagation();
        if (event.key === "Escape") close.click();
        else move(event.shiftKey ? 0 : 1);
      }
    });

    function sync(records) {
      if (!surface.isConnected || !dialog.contains(bar)) return release();
      // Counting and moving between results should not force layout or
      // rescan the dialog. Only the surface and button structure need that.
      if (records?.some(record => record.target === surface) && !visible(surface)) return release();
      if (records?.some(record => record.type !== "attributes" && buttons.contains(record.target))) {
        targets = navigation();
      }
      const text = counter.textContent;
      if (count.textContent !== text) count.textContent = text;
      const disablePrevious = targets?.[0].disabled ?? true;
      const disableNext = targets?.[1].disabled ?? true;
      if (previous.disabled !== disablePrevious) previous.disabled = disablePrevious;
      if (next.disabled !== disableNext) next.disabled = disableNext;
    }
    const observer = new MutationObserver(sync);
    observer.observe(surface, { attributes: true, attributeFilter: ["style", "class", "hidden"] });
    observer.observe(dialog, { childList: true });
    observer.observe(counter, { childList: true, characterData: true, subtree: true });
    observer.observe(buttons, { attributeFilter: ["disabled"], childList: true, characterData: true, subtree: true });

    active = { surface, query, release };
    setQuery(find, pattern(query.value));
    if (!wasRegex) regex.click();
    if (!regex.checked) return details();
    dialog.append(bar);
    surface.style.setProperty("--kosaji-find-top", top + "px");
    surface.classList.add("kosaji-find-surface");
    query.focus({ preventScroll: true });
    query.setSelectionRange(...selection);
    sync();
  }

  function handle(event) {
    const input = event.target;
    if (!event.isTrusted || input === active?.query || !input.matches?.('input[type="text"]')) return;
    const quick = input.closest(quickSelector);
    if (quick) {
      if (active && !visible(active.surface)) active.release();
      // Allow Docs to finish updating the quick bar before clicking More.
      clearTimeout(scheduled);
      if (!event.isComposing && event.type !== "compositionstart" &&
          (event.type === "focusin" || /[ \u00a0]/.test(input.value))) {
        scheduled = setTimeout(() => open(input, quick), 0);
      }
    } else if (opening && event.type === "focusin") {
      const dialog = input.closest(prefix + "Container");
      if (!dialog) return;
      const request = opening;
      clearTimeout(opening.timer);
      opening = null;
      queueMicrotask(() => connect(input, dialog, request));
    }
  }

  document.addEventListener("focusin", handle, true);
  document.addEventListener("input", handle, true);
  document.addEventListener("compositionstart", handle, true);
  document.addEventListener("compositionend", handle, true);
})();
