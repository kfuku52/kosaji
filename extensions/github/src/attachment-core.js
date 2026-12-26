(function initKosajiGithubAttachments() {
  "use strict";

  if (readGlobalProperty("KosajiGithubAttachments")) {
    return;
  }

  const ATTACHMENT_MESSAGE_TYPE = "kosaji-download-github-attachment";
  const ATTACHMENT_SUGGESTION_MESSAGE_TYPE = "kosaji-remember-github-attachment-filename";
  const ATTACHMENT_CLEAR_MESSAGE_TYPE = "kosaji-clear-github-attachment-filename";
  const GITHUB_ORIGIN = "https://github.com";
  const USER_ATTACHMENT_PATH_RE = /^\/user-attachments\/files\/\d+\/[^/]+$/;
  const MAX_FILENAME_UTF8_BYTES = 240;
  const MAX_ORIGINAL_FILENAME_UTF8_BYTES = 4096;
  const TRUNCATION_MARKER = "…";
  const INVALID_FILENAME_CHARACTER_RE = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\ufeff<>:"/\\|?*]/g;
  const TRAILING_DOT_OR_SPACE_RE = /[. ]+$/;

  function readGlobalProperty(propertyName) {
    try {
      return globalThis[propertyName];
    } catch (_error) {
      return undefined;
    }
  }

  function parseGithubUrl(value, base) {
    if (typeof value !== "string" || !value.trim()) {
      return null;
    }
    try {
      const url = new URL(value, base);
      if (url.protocol !== "https:" || url.origin !== GITHUB_ORIGIN || url.username || url.password) {
        return null;
      }
      return url;
    } catch (_error) {
      return null;
    }
  }

  function isGithubPageUrl(value) {
    // Chrome supplies an absolute page URL. Only links can be relative.
    return parseGithubUrl(value) !== null;
  }

  function readAttachment(value, base) {
    const url = parseGithubUrl(value, base);
    if (!url || !USER_ATTACHMENT_PATH_RE.test(url.pathname)) {
      return null;
    }
    try {
      const filename = decodeURIComponent(url.pathname.slice(url.pathname.lastIndexOf("/") + 1));
      if (/[/\\\u0000-\u001f\u007f-\u009f]/.test(filename)) return null;
      return { url, filename };
    } catch (_error) {
      return null;
    }
  }

  function parseAttachmentUrl(value) {
    return readAttachment(value, GITHUB_ORIGIN)?.url ?? null;
  }

  function utf8ByteLength(value) {
    let bytes = 0;
    for (const character of String(value || "")) {
      const codePoint = character.codePointAt(0);
      if (codePoint <= 0x7f) bytes += 1;
      else if (codePoint <= 0x7ff) bytes += 2;
      else if (codePoint <= 0xffff) bytes += 3;
      else bytes += 4;
    }
    return bytes;
  }

  function takeUtf8End(graphemes, maximumBytes, fromEnd = false) {
    let result = "";
    let usedBytes = 0;
    for (let index = 0; index < graphemes.length; index += 1) {
      const character = graphemes[fromEnd ? graphemes.length - 1 - index : index];
      const characterBytes = utf8ByteLength(character);
      if (usedBytes + characterBytes > maximumBytes) break;
      result = fromEnd ? character + result : result + character;
      usedBytes += characterBytes;
    }
    return result;
  }

  function filenameParts(value) {
    const filename = String(value || "");
    const dotIndex = filename.lastIndexOf(".");
    if (dotIndex <= 0 || dotIndex === filename.length - 1) {
      return { extension: "", stem: filename };
    }
    const extension = filename.slice(dotIndex);
    return utf8ByteLength(extension) <= 32
      ? { extension, stem: filename.slice(0, dotIndex) }
      : { extension: "", stem: filename };
  }

  function truncateFilename(value, maximumBytes = MAX_FILENAME_UTF8_BYTES) {
    const filename = String(value || "");
    if (utf8ByteLength(filename) <= maximumBytes) return filename;

    const { extension, stem } = filenameParts(filename);
    const markerBytes = utf8ByteLength(TRUNCATION_MARKER);
    const stemBudget = maximumBytes - utf8ByteLength(extension) - markerBytes;
    // Keep combining marks and emoji sequences with their base characters.
    // Segment only names that exceed the byte budget, without normalizing them.
    const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    const graphemes = Array.from(segmenter.segment(stemBudget <= 0 ? filename : stem), part => part.segment);
    if (stemBudget <= 0) return takeUtf8End(graphemes, maximumBytes);

    const suffixBudget = Math.min(72, Math.floor(stemBudget / 3));
    const prefixBudget = stemBudget - suffixBudget;
    const prefix = takeUtf8End(graphemes, prefixBudget);
    const suffix = takeUtf8End(graphemes, suffixBudget, true);
    return `${prefix}${TRUNCATION_MARKER}${suffix}${extension}`;
  }

  function originalFilename(value) {
    if (typeof value !== "string" || /[\ud800-\udfff]/u.test(value) ||
        utf8ByteLength(value) > MAX_ORIGINAL_FILENAME_UTF8_BYTES) {
      return null;
    }
    const filename = String(value || "")
      .trim()
      .replace(INVALID_FILENAME_CHARACTER_RE, "_")
      .replace(TRAILING_DOT_OR_SPACE_RE, "");

    if (!filename || filename === "." || filename === "..") {
      return null;
    }
    return filename;
  }

  function sanitizeFilename(value) {
    const filename = originalFilename(value);
    if (!filename) return null;
    const truncated = truncateFilename(filename).replace(TRAILING_DOT_OR_SPACE_RE, "");
    if (truncated !== filename && fileExtension(truncated) !== fileExtension(filename)) return null;
    return truncated && truncated !== "." && truncated !== ".." ? truncated : null;
  }

  function fileExtension(value) {
    const filename = String(value || "");
    const dotIndex = filename.lastIndexOf(".");
    if (dotIndex < 0 || dotIndex === filename.length - 1) {
      return "";
    }
    return filename.slice(dotIndex).toLowerCase();
  }

  function fileStem(value) {
    const filename = String(value || "");
    // Lowercasing an extension can change its length, for example with İ.
    const dot = filename.lastIndexOf(".");
    return dot < 0 || dot === filename.length - 1 ? filename : filename.slice(0, dot);
  }

  function asciiAlphanumericStem(value) {
    return fileStem(value).replace(/[^a-z0-9]/gi, "").toLowerCase();
  }

  function filenamesPlausiblyMatch(filename, urlFilename) {
    if (!Array.from(filename).some((character) => (
      /[^\x00-\x7f]/.test(character) &&
      !/\p{Default_Ignorable_Code_Point}/u.test(character) &&
      !/\p{Separator}/u.test(character)
    ))) {
      return false;
    }
    const filenameExtension = fileExtension(filename);
    const expectedExtension = fileExtension(urlFilename);
    if (filenameExtension !== expectedExtension) {
      return false;
    }
    return asciiAlphanumericStem(filename) === asciiAlphanumericStem(urlFilename);
  }

  function readLinkHref(link) {
    try {
      return link && (link.href || link.getAttribute("href"));
    } catch (_error) {
      return null;
    }
  }

  function readLinkText(link) {
    try {
      // On non-rendered elements innerText falls back to all descendant text.
      if (link.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) === false) return null;
      return link.innerText ?? link.textContent;
    } catch (_error) {
      return null;
    }
  }

  function filenameRequestForLink(link, messageType, attachment = readAttachment(readLinkHref(link), GITHUB_ORIGIN)) {
    if (!attachment) {
      return null;
    }

    const original = originalFilename(readLinkText(link));
    if (!original || !filenamesPlausiblyMatch(original, attachment.filename)) {
      return null;
    }
    const filename = sanitizeFilename(original);
    if (!filename) return null;

    return Object.freeze({
      filename,
      originalFilename: original,
      type: messageType,
      url: attachment.url.href
    });
  }

  function downloadRequestForLink(link) {
    return filenameRequestForLink(link, ATTACHMENT_MESSAGE_TYPE);
  }

  function filenameSuggestionForLink(link) {
    return filenameRequestForLink(link, ATTACHMENT_SUGGESTION_MESSAGE_TYPE);
  }

  function contextMenuRequestForLink(link) {
    const attachment = readAttachment(readLinkHref(link), GITHUB_ORIGIN);
    if (!attachment) return null;
    // Another copy of this URL can have a plain or unrelated label. Cancel
    // the previous hint without forwarding that label to the worker.
    return filenameRequestForLink(link, ATTACHMENT_SUGGESTION_MESSAGE_TYPE, attachment)
      ?? Object.freeze({ type: ATTACHMENT_CLEAR_MESSAGE_TYPE, url: attachment.url.href });
  }

  function normalizeFilenameMessage(message, expectedType) {
    if (!message || message.type !== expectedType) {
      return null;
    }

    const attachment = readAttachment(message.url);
    const original = originalFilename(message.originalFilename ?? message.filename);
    const filename = sanitizeFilename(original);
    if (!attachment || !original || !filename) {
      return null;
    }
    // The original name proves correspondence with the URL. The bounded save
    // name is derived from it, never accepted as a second, unrelated filename.
    if (message.originalFilename !== undefined && message.filename !== filename) return null;

    if (!filenamesPlausiblyMatch(original, attachment.filename)) {
      return null;
    }

    return Object.freeze({ filename, originalFilename: original, url: attachment.url.href });
  }

  function normalizeDownloadMessage(message) {
    return normalizeFilenameMessage(message, ATTACHMENT_MESSAGE_TYPE);
  }

  function normalizeSuggestionMessage(message) {
    return normalizeFilenameMessage(message, ATTACHMENT_SUGGESTION_MESSAGE_TYPE);
  }

  const api = Object.freeze({
    ATTACHMENT_MESSAGE_TYPE,
    ATTACHMENT_SUGGESTION_MESSAGE_TYPE,
    ATTACHMENT_CLEAR_MESSAGE_TYPE,
    GITHUB_ORIGIN,
    MAX_FILENAME_UTF8_BYTES,
    MAX_ORIGINAL_FILENAME_UTF8_BYTES,
    USER_ATTACHMENT_PATH_RE,
    asciiAlphanumericStem,
    contextMenuRequestForLink,
    downloadRequestForLink,
    fileExtension,
    filenameSuggestionForLink,
    filenamesPlausiblyMatch,
    isGithubPageUrl,
    normalizeDownloadMessage,
    normalizeSuggestionMessage,
    parseAttachmentUrl,
    sanitizeFilename,
    truncateFilename,
    utf8ByteLength
  });

  try {
    globalThis.KosajiGithubAttachments = api;
  } catch (_error) {
    return;
  }
})();
