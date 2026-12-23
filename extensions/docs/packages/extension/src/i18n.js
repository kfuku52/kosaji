export function localize(root = document) {
  for (const element of root.querySelectorAll("[data-i18n]")) {
    const value = chrome.i18n.getMessage(element.dataset.i18n);
    if (value) element.textContent = value;
  }
  for (const element of root.querySelectorAll("[data-i18n-title]")) {
    const value = chrome.i18n.getMessage(element.dataset.i18nTitle);
    if (value) element.title = value;
  }
  root.documentElement.lang = chrome.i18n.getUILanguage().split("-")[0] || "en";
}
