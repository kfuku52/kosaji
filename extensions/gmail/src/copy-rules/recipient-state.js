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

    /** @param {Element} node @param {Element} scope */
    function isPending(node, scope) {
      /** @type {Element | null} */
      let current = node;
      for (let depth = 0; current && depth < 16; current = current.parentElement, depth += 1) {
        if (/^(?:input|textarea)$/i.test(current.tagName)
          || attribute(current, "contenteditable") === "true"
          || attribute(current, "role") === "combobox"
          || (attribute(current, "role") === "listbox" && !isSelectedRecipientList(current))) return true;
        if (current === scope) return false;
      }
      return true;
    }

    /** @param {Element} scope @param {string} email */
    function hasCommittedRecipient(scope, email) {
      const target = emailApi.emailComparisonKey(email);
      if (!target || !emailApi.uniqueEmailCandidates(email).length) return false;
      let nodes;
      try { nodes = [scope, ...Array.from(scope.querySelectorAll(CANDIDATES))]; } catch { return false; }
      if (nodes.length > MAX_NODES) return false;
      // Nested labels share chip ancestors. Reuse their parsing only within this
      // read so Gmail edits are observed on the next recipient check.
      /** @type {WeakMap<Element, {explicit: boolean, invalid: boolean, addresses: string[]}>} */
      const addressStates = new WeakMap();
      return nodes.some((node) => {
        if (isPending(node, scope)) return false;
        // A nested label belongs to its enclosing chip. It cannot establish a
        // second recipient, even when its text looks like an email address.
        const addresses = [];
        let explicit = false;
        let invalid = false;
        /** @type {Element | null} */
        let owner = node;
        while (owner) {
          let state = addressStates.get(owner);
          if (!state) {
            state = { explicit: false, invalid: false, addresses: [] };
            for (const name of ADDRESS_ATTRIBUTES) {
              const value = attribute(owner, name);
              if (!value) continue;
              state.explicit = true;
              const candidates = emailApi.uniqueEmailCandidates(value);
              if (candidates.length !== 1) state.invalid = true;
              state.addresses.push(...candidates);
            }
            addressStates.set(owner, state);
          }
          explicit ||= state.explicit;
          invalid ||= state.invalid;
          addresses.push(...state.addresses);
          if (owner === scope) break;
          owner = owner.parentElement;
        }
        if (explicit) {
          if (invalid) return false;
          const identities = new Set(addresses.map(emailApi.emailComparisonKey));
          return identities.size === 1 && identities.has(target);
        }
        // A row's aggregated text can contain a pending input or suggestions.
        // Only a non-editable leaf label is usable as address evidence.
        if (node.children?.length) return false;
        const identities = new Set([...LABEL_ATTRIBUTES.map((name) => attribute(node, name)), text(node)]
          .flatMap(emailApi.uniqueEmailCandidates)
          .map(emailApi.emailComparisonKey));
        return identities.size === 1 && identities.has(target);
      });
    }

    return Object.freeze({ hasCommittedRecipient });
  }

  globalThis.KosajiRecipientState = Object.freeze({ createRecipientReader });
})();
