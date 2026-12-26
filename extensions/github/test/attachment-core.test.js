const { runSource } = require("../../../packages/shared/vm-source.cjs");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function loadApi() {
  const source = fs.readFileSync(path.resolve(__dirname, "../src/attachment-core.js"), "utf8");
  const context = { URL };
  vm.createContext(context);
  runSource("src/attachment-core.js", context);
  return context.KosajiGithubAttachments;
}

function link(textContent, href) {
  return { href, textContent };
}

test("GitHub user-attachment file URLs are narrowly recognized", () => {
  const api = loadApi();

  assert.ok(api.parseAttachmentUrl("https://github.com/user-attachments/files/31362785/report.txt"));
  assert.ok(api.parseAttachmentUrl("/user-attachments/files/31362785/report.txt"));
  assert.equal(api.isGithubPageUrl(null), false);
  assert.equal(api.isGithubPageUrl(""), false);
  assert.equal(api.isGithubPageUrl("https://github.com/owner/repo"), true);
  assert.equal(api.isGithubPageUrl("/owner/repo"), false);
  assert.equal(api.isGithubPageUrl("blob:https://github.com/id"), false);
  assert.equal(api.parseAttachmentUrl("http://github.com/user-attachments/files/31362785/report.txt"), null);
  assert.equal(api.parseAttachmentUrl("https://github.com.evil.example/user-attachments/files/1/report.txt"), null);
  assert.equal(api.parseAttachmentUrl("https://github.com/user-attachments/assets/uuid"), null);
  assert.equal(api.parseAttachmentUrl("https://github.com/owner/repo/files/1/report.txt"), null);
});

test("both attachment actions use the rendered filename and ignore hidden links", () => {
  const api = loadApi();
  const anchor = link("非表示報告書.pdf", "https://github.com/user-attachments/files/1/_.pdf");
  for (const request of [api.downloadRequestForLink, api.filenameSuggestionForLink]) {
    const visible = { ...anchor, innerText: "報告書.pdf" };
    assert.equal(request(visible).filename, "報告書.pdf");
    assert.equal(request({ ...visible, innerText: "" }), null);
    assert.equal(request({ ...visible, checkVisibility: () => false }), null);
  }
});

test("attachment requests preserve Unicode names from GitHub link labels", () => {
  const api = loadApi();
  const cases = [
    ["2026_福島.txt", "2026_.txt"],
    ["分析_中文_한국어.txt", "___.txt"],
    ["данные_العربية.txt", "_.txt"],
    ["नमूना_😀.txt", "_.txt"],
    ["2026日本シダ学会_要旨_Iwamoto.docx", "2026._._Iwamoto.docx"]
  ];

  for (const [filename, urlFilename] of cases) {
    const request = api.downloadRequestForLink(link(
      filename,
      `https://github.com/user-attachments/files/31362785/${urlFilename}`
    ));

    assert.ok(request, filename);
    assert.equal(request.filename, filename);
    assert.equal(request.type, api.ATTACHMENT_MESSAGE_TYPE);
  }
});

test("the reported Japanese attachment with decomposed dakuten is preserved exactly", () => {
  const api = loadApi();
  const filename = "2026日本シダ学会_要旨_Iwamoto.docx";
  const request = api.downloadRequestForLink({
    href: "https://github.com/user-attachments/files/31362785/2026._._Iwamoto.docx",
    textContent: filename
  });

  assert.equal(request.filename, filename);
  assert.equal(
    request.url,
    "https://github.com/user-attachments/files/31362785/2026._._Iwamoto.docx"
  );
});

test("the attachment path must decode to one filename and messages use absolute GitHub URLs", () => {
  const api = loadApi();
  const prefix = "/user-attachments/files/1/";
  for (const tail of ["a%2Fb.pdf", "a%5Cb.pdf", "a%00b.pdf", "a%0Ab.pdf", "a%FEb.pdf", "a%b.pdf"]) {
    const href = "https://github.com" + prefix + tail;
    assert.equal(api.parseAttachmentUrl(href), null, tail);
    assert.equal(api.downloadRequestForLink(link("日本語ab.pdf", href)), null);
  }
  for (const [create, normalize] of [
    [api.downloadRequestForLink, api.normalizeDownloadMessage],
    [api.filenameSuggestionForLink, api.normalizeSuggestionMessage]
  ]) {
    const relative = prefix + "100%25_.pdf";
    const request = create(link("100%資料.pdf", relative));
    assert.equal(request.url, "https://github.com" + relative);
    assert.equal(normalize(request).filename, "100%資料.pdf");
    assert.equal(normalize({ ...request, url: relative }), null);
    assert.equal(create(link("100%資料\ud800.pdf", relative)), null);
    assert.equal(normalize({ ...request, filename: "100%\udfff.pdf", originalFilename: undefined }), null);
  }
});

test("Unicode extension case folding never shortens the original attachment stem", () => {
  const api = loadApi();
  assert.equal(api.asciiAlphanumericStem("資料report.İ"), "report");
  assert.equal(api.filenamesPlausiblyMatch("資料report.İ", "reporx.İ"), false);
  assert.equal(api.filenamesPlausiblyMatch("資料report.İ", "report.i\u0307"), true);
});

test("a long filename cannot lose its extension when truncated", () => {
  const api = loadApi();
  const extension = "." + "a".repeat(92);
  const name = "会".repeat(85) + extension;
  const url = "https://github.com/user-attachments/files/1/_" + extension;
  assert.equal(api.downloadRequestForLink(link(name, url)), null);
  assert.equal(api.filenameSuggestionForLink(link(name, url)), null);
  assert.equal(api.normalizeDownloadMessage({ filename: name, type: api.ATTACHMENT_MESSAGE_TYPE, url }), null);
  assert.equal(api.sanitizeFilename("会" + extension), "会" + extension);
});

test("filenames with no surviving ASCII basename are preserved", () => {
  const api = loadApi();
  const cases = [
    ["福島.txt", ".txt"],
    ["报告.pdf", ".pdf"],
    ["보고서.docx", ".docx"],
    ["отчёт.txt", ".txt"],
    ["تقرير.txt", ".txt"],
    ["README日本語", "README"]
  ];

  for (const [filename, urlFilename] of cases) {
    const request = api.downloadRequestForLink(link(
      filename,
      `https://github.com/user-attachments/files/31362785/${urlFilename}`
    ));
    assert.ok(request, filename);
    assert.equal(request.filename, filename);
  }
});

test("unsafe path and control characters are replaced without removing Unicode", () => {
  const api = loadApi();

  assert.equal(api.sanitizeFilename("  2026/福島\u0000.txt.  "), "2026_福島_.txt");
  assert.equal(api.sanitizeFilename("report\u202E.txt"), "report_.txt");
  assert.equal(api.sanitizeFilename("report\u200B.txt"), "report_.txt");
  assert.equal(api.sanitizeFilename("report\uFEFF.txt"), "report_.txt");
  assert.equal(api.sanitizeFilename("report\u206A.txt"), "report_.txt");
  assert.equal(api.sanitizeFilename("report\u2028.txt"), "report_.txt");
  assert.equal(api.sanitizeFilename("分析_العربية_😀.txt"), "分析_العربية_😀.txt");
  assert.equal(api.sanitizeFilename(".."), null);
});

test("invisible Unicode alone cannot activate filename replacement", () => {
  const api = loadApi();
  const url = "https://github.com/user-attachments/files/1/report_.txt";

  assert.equal(api.downloadRequestForLink(link("report\u200B.txt", url)), null);
  assert.equal(api.downloadRequestForLink(link("report\uFEFF.txt", url)), null);
  assert.equal(api.downloadRequestForLink(link("report\u206A.txt", url)), null);
});

test("non-filename labels and mismatched extensions keep GitHub's normal behavior", () => {
  const api = loadApi();
  const url = "https://github.com/user-attachments/files/31362785/report.txt";

  assert.equal(api.downloadRequestForLink(link("report.txt", url)), null);
  assert.equal(api.downloadRequestForLink(link("Download this attachment", url)), null);
  assert.equal(api.downloadRequestForLink(link("report.exe", url)), null);
  assert.equal(api.downloadRequestForLink(link("invoice.txt", url)), null);
  assert.equal(api.downloadRequestForLink(link("report.txt", "https://example.com/report.txt")), null);
});

test("context-menu suggestions use the same strict Unicode filename validation", () => {
  const api = loadApi();
  const request = api.filenameSuggestionForLink(link(
    "2026_福島.txt",
    "https://github.com/user-attachments/files/31362785/2026_.txt"
  ));

  assert.ok(request);
  assert.equal(request.type, api.ATTACHMENT_SUGGESTION_MESSAGE_TYPE);
  assert.equal(request.filename, "2026_福島.txt");
  assert.equal(api.normalizeSuggestionMessage(request).filename, "2026_福島.txt");
});

test("background messages are normalized to safe attachment downloads", () => {
  const api = loadApi();
  const request = api.normalizeDownloadMessage({
    filename: "2026/福島.txt",
    type: api.ATTACHMENT_MESSAGE_TYPE,
    url: "https://github.com/user-attachments/files/31362785/2026_.txt"
  });

  assert.ok(request);
  assert.equal(request.filename, "2026_福島.txt");
  assert.equal(api.normalizeDownloadMessage({
    filename: "report.txt",
    type: api.ATTACHMENT_MESSAGE_TYPE,
    url: "https://example.com/report.txt"
  }), null);
});

test("long Unicode filenames are byte-bounded while preserving useful ends and extensions", () => {
  const api = loadApi();
  const visibleName = `2026_${"福".repeat(300)}_Iwamoto.docx`;
  const request = api.downloadRequestForLink(link(
    visibleName,
    "https://github.com/user-attachments/files/31362785/2026__Iwamoto.docx"
  ));

  assert.ok(request);
  assert.ok(api.utf8ByteLength(request.filename) <= api.MAX_FILENAME_UTF8_BYTES);
  assert.match(request.filename, /^2026_/);
  assert.match(request.filename, /….*_Iwamoto\.docx$/);
  assert.equal(api.normalizeDownloadMessage(request).filename, request.filename);
});

test("truncating attachments preserves whole kana, emoji and flags on both sides of the ellipsis", () => {
  const api = loadApi();
  for (const cluster of ["タ\u3099", "👩‍💻", "🇯🇵", "👍🏽"]) {
    const filename = cluster.repeat(80) + "端.txt";
    const href = "https://github.com/user-attachments/files/1/.txt";
    for (const [create, normalize] of [
      [api.downloadRequestForLink, api.normalizeDownloadMessage],
      [api.filenameSuggestionForLink, api.normalizeSuggestionMessage]
    ]) {
      const request = create(link(filename, href));
      const [left, right] = request.filename.slice(0, -"端.txt".length).split("…");
      assert.ok(left.length && right.length);
      assert.equal(left.replaceAll(cluster, ""), "", cluster);
      assert.equal(right.replaceAll(cluster, ""), "", cluster);
      assert.ok(request.filename.endsWith("端.txt"));
      assert.ok(Buffer.byteLength(request.filename) <= api.MAX_FILENAME_UTF8_BYTES);
      assert.equal(normalize(request).filename, request.filename);
    }
  }
  assert.equal(api.truncateFilename("タ\u3099.txt", 4), "");
});

test("long ASCII portions are verified before Unicode filenames are shortened", () => {
  const api = loadApi();
  for (const unicode of ["資料", "😀", "シダ"]) {
    for (const count of [226, 233, 235, 260]) {
      const originalFilename = `${unicode}_${"a".repeat(count)}.txt`;
      const href = `https://github.com/user-attachments/files/1/_${"a".repeat(count)}.txt`;
      for (const create of [api.downloadRequestForLink, api.filenameSuggestionForLink]) {
        const request = create(link(originalFilename, href));
        assert.ok(request, `${unicode}: ${count}`);
        assert.equal(request.originalFilename, originalFilename);
        assert.ok(Buffer.byteLength(request.filename) <= 240);
        assert.ok(request.filename.endsWith(".txt"));
        const normalize = request.type === api.ATTACHMENT_MESSAGE_TYPE
          ? api.normalizeDownloadMessage : api.normalizeSuggestionMessage;
        assert.equal(normalize(request).filename, request.filename);
        assert.equal(normalize({ ...request, filename: "unrelated.exe" }), null);
        assert.equal(normalize({ ...request, originalFilename: "unrelated日本語.txt" }), null);
      }
    }
  }
});

test("long extensionless Unicode names retain verified download and suggestion evidence", () => {
  const api = loadApi();
  const originalFilename = `資料_${"A".repeat(260)}`;
  const href = `https://github.com/user-attachments/files/1/_${"A".repeat(260)}`;
  for (const [create, normalize] of [
    [api.downloadRequestForLink, api.normalizeDownloadMessage],
    [api.filenameSuggestionForLink, api.normalizeSuggestionMessage]
  ]) {
    const request = create(link(originalFilename, href));
    assert.ok(request);
    assert.equal(request.originalFilename, originalFilename);
    assert.ok(Buffer.byteLength(request.filename) <= api.MAX_FILENAME_UTF8_BYTES);
    assert.match(request.filename, /^資料_.*….*AAAA$/u);
    assert.equal(api.fileExtension(request.filename), "");
    assert.equal(normalize(request).filename, request.filename);
  }
});

test("original filename evidence is bounded and cannot override URL validation", () => {
  const api = loadApi();
  const href = "https://github.com/user-attachments/files/1/.txt";
  assert.equal(api.downloadRequestForLink(link(`${"日".repeat(1400)}.txt`, href)), null);
  assert.equal(api.normalizeSuggestionMessage({
    type: api.ATTACHMENT_SUGGESTION_MESSAGE_TYPE,
    url: href,
    filename: "日本語.txt",
    originalFilename: { toString: () => "日本語.txt" }
  }), null);
});
