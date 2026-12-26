(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.KosajiReplyAttachments = api;
})(globalThis, function () {
  "use strict";
  const MAX_FILES = 5, MAX_BYTES = 20 * 1024 * 1024, CHUNK_BYTES = 48 * 1024, MAX_CANDIDATES = 40;
  const keyPattern = /^[a-zA-Z0-9_-]{1,100}:[0-9]+(?:\.[0-9]+)*$/;
  function text(value, limit, empty = true) {
    if (typeof value !== "string" || value.length > limit || /[\x00-\x1f\x7f]/.test(value) || !empty && !value.trim()) throw new Error("invalid_output");
    return value;
  }
  function metadata(value, file = false) {
    if (!value || typeof value.key !== "string" || !keyPattern.test(value.key) || !Number.isSafeInteger(value.size) || value.size < 0 || value.size > 512 * 1024 * 1024) throw new Error("invalid_output");
    const filename = text(value.filename, 260, false), mimeType = text(value.mimeType, 120, false);
    if (/[\\/]/.test(filename) || !/^[a-zA-Z0-9!#$&^_.+-]+\/[a-zA-Z0-9!#$&^_.+-]+$/.test(mimeType)) throw new Error("invalid_output");
    const result = { key: value.key, filename, mimeType, size: value.size };
    if (file) {
      if (typeof value.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(value.sha256) || value.size > MAX_BYTES) throw new Error("invalid_output");
      result.sha256 = value.sha256;
    } else for (const [field, limit] of [["subject", 1000], ["sender", 500], ["date", 100]]) result[field] = text(value[field] || "", limit);
    return result;
  }
  function catalog(value) {
    if (!Array.isArray(value) || !value.length || value.length > MAX_CANDIDATES) throw new Error("invalid_output");
    const result = value.map(item => metadata(item)), keys = new Set(result.map(item => item.key));
    if (keys.size !== result.length) throw new Error("invalid_output");
    return result;
  }
  function selection(value) {
    if (!Array.isArray(value) || !value.length || value.length > MAX_FILES || value.some(key => typeof key !== "string" || !keyPattern.test(key)) || new Set(value).size !== value.length) throw new Error("invalid_request");
    return [...value];
  }
  function receiver(selectedKeys) {
    const selected = selectedKeys && new Set(selection(selectedKeys));
    const files = []; let total = 0;
    return {
      accept(frame) {
        if (!frame || frame.part !== "attachment" || !Number.isInteger(frame.index)) throw new Error("invalid_output");
        if (frame.kind === "start") {
          if (frame.index !== files.length || files.length >= MAX_FILES || files.at(-1)?.done === false) throw new Error("invalid_output");
          const meta = metadata(frame.file, true);
          if ((selected && !selected.has(meta.key)) || files.some(item => item.key === meta.key)) throw new Error("invalid_output");
          total += meta.size;
          if (total > MAX_BYTES) throw new Error("attachment_too_large");
          files.push({ ...meta, chunks: [], sequence: 0, encoded: 0, done: false }); return;
        }
        const file = files[frame.index];
        if (!file || file.done || frame.index !== files.length - 1) throw new Error("invalid_output");
        if (frame.kind === "chunk") {
          if (frame.sequence !== file.sequence || typeof frame.data !== "string" || frame.data.length > CHUNK_BYTES / 3 * 4 || frame.data.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(frame.data)) throw new Error("invalid_output");
          const encoded = file.encoded + frame.data.length;
          const totalLength = Math.ceil(file.size / 3) * 4;
          const padding = frame.data.endsWith("==") ? 2 : frame.data.endsWith("=") ? 1 : 0;
          if (encoded > totalLength || padding !== (encoded === totalLength ? totalLength / 4 * 3 - file.size : 0)) throw new Error("invalid_output");
          file.encoded = encoded;
          file.sequence++;
          file.chunks.push(frame.data);
        } else if (frame.kind === "end" && file.encoded === Math.ceil(file.size / 3) * 4) file.done = true;
        else throw new Error("invalid_output");
      },
      finish(summaries) {
        if (!Array.isArray(summaries) || summaries.length !== files.length || (selected && !files.length) || files.some(file => !file.done)) throw new Error("invalid_output");
        return files.map((file, index) => {
          const meta = metadata(summaries[index], true);
          if (["key", "filename", "mimeType", "size", "sha256"].some(key => file[key] !== meta[key])) throw new Error("invalid_output");
          return { ...meta, data: file.chunks.join("") };
        });
      }
    };
  }
  return Object.freeze({ MAX_FILES, MAX_BYTES, CHUNK_BYTES, MAX_CANDIDATES, metadata, catalog, selection, receiver });
});
