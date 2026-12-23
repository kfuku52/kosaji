(function initRecipientState() {
  "use strict";

  const ADDRESS_ATTRIBUTES = ["email", "data-email", "data-hovercard-id", "data-recipient-email", "data-address"];
  const LABEL_ATTRIBUTES = ["aria-label", "data-tooltip", "title", "data-name"];
  const CANDIDATES = [...ADDRESS_ATTRIBUTES, ...LABEL_ATTRIBUTES]
    .map((name) => `[${name}]`).concat("span", '[role="option"]').join(",");
  const MAX_NODES = 250;

  /**
   * @param {{emailComparisonKey: (value: string) => string, uniqueEmailCandidates: (value: string) => string[]}} emailApi
   */
  function createRecipientReader(emailApi) {
    /** @param {Element} node @param {string} name */
    function attribute(node, name) {
      try { return node.getAttribute(name) || ""; } catch { return ""; }
    }

    /** @param {Element} node */
    function text(node) {
      try { return node.textContent || ""; } catch { return ""; }
    }

    /** @param {Element} node */
    function isSelectedRecipientList(node) {
      // PeopleKit uses a listbox for committed chips as well as suggestions.
      // Only the horizontal multi-select list with its own input holds chips.
      if (attribute(node, "aria-multiselectable") !== "true"
        || attribute(node, "aria-orientation") !== "horizontal") return false;
      try { return Boolean(node.querySelector('input[role="combobox"]')); } catch { return false; }
    }

    /** @param {Element} node */
    function isPending(node) {
      const role = attribute(node, "role");
      return /^(?:input|textarea)$/i.test(node.tagName)
        || attribute(node, "contenteditable") === "true"
        || role === "combobox"
        || (role === "listbox" && !isSelectedRecipientList(node));
    }

    /** @param {Element} scope @param {string} email */
    function hasCommittedRecipient(scope, email) {
      const target = emailApi.emailComparisonKey(email);
      if (!target || !emailApi.uniqueEmailCandidates(email).length) return false;
      let nodes;
      try { nodes = scope.querySelectorAll(CANDIDATES); } catch { return false; }
      if (nodes.length + 1 > MAX_NODES) return false;

      // A pending, ambiguous or different chip rules out all its nested labels.
      // Cache only for this read and count the entire path, including the scope.
      /** @typedef {{depth: number, explicit: boolean}} State */
      /** @type {WeakMap<Element, State | null>} */
      const states = new WeakMap();
      /** @param {Element | null} node @param {number} budget @returns {State | null} */
      function recipientState(node, budget) {
        if (!node || !budget) return null;
        const cached = states.get(node);
        if (cached !== undefined) return cached && cached.depth <= budget ? cached : null;
        const parent = node === scope ? { depth: 0, explicit: false }
          : recipientState(node.parentElement, budget - 1);
        if (!parent) return null;
        if (isPending(node)) {
          states.set(node, null);
          return null;
        }
        let explicit = parent.explicit;
        for (const name of ADDRESS_ATTRIBUTES) {
          const value = attribute(node, name);
          if (!value) continue;
          const candidates = emailApi.uniqueEmailCandidates(value);
          if (candidates.length !== 1 || emailApi.emailComparisonKey(candidates[0]) !== target) {
            states.set(node, null);
            return null;
          }
          explicit = true;
        }
        const state = { depth: parent.depth + 1, explicit };
        states.set(node, state);
        return state;
      }

      for (let index = 0; index <= nodes.length; index += 1) {
        const node = index === 0 ? scope : nodes[index - 1];
        const state = recipientState(node, 16);
        if (!state) continue;
        if (state.explicit) return true;
        // A row's aggregated text can contain a pending input or suggestions.
        // Only a non-editable leaf label is usable as address evidence.
        if (node.children?.length) continue;
        const identities = new Set([...LABEL_ATTRIBUTES.map((name) => attribute(node, name)), text(node)]
          .flatMap(emailApi.uniqueEmailCandidates)
          .map(emailApi.emailComparisonKey));
        if (identities.size === 1 && identities.has(target)) return true;
      }
      return false;
    }

    return Object.freeze({ hasCommittedRecipient });
  }

  globalThis.KosajiRecipientState = Object.freeze({ createRecipientReader });
})();
