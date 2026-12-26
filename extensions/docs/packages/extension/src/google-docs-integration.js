import {
  anchorText,
  bibliographyParagraphStyleRequests,
  buildActiveFieldBatch,
  buildConvertPlaceholdersRequests,
  buildDeleteFieldRequests,
  buildEmptyField,
  buildInsertRichTextRequests,
  buildPreserveDocumentDataRequests,
  buildRemoveFieldCodeRequests,
  buildReplaceFieldTextRequests,
  buildRetargetDocumentDataRequests,
  buildSetDocumentDataRequests,
  buildSetFieldCodeRequests,
  documentDataRecord,
  fieldText,
  listCitationPlaceholders,
  listActiveFields,
  locateUniqueText,
  parseSafeHtml,
  rangesOverlap,
  requireDocsRevisionId,
  requireIsolatedFieldRange,
  sameRangeContainer,
  textStyleAt,
  validateDocumentDataString,
  verifiedDocumentTabs,
  withinDeadline,
} from "./lib/core.js";
import { DocumentSession } from "./document-session.js";
import { captureCursorAnchor, commitAnchor, editorConfirmed, markAnchorWriteStarted, readCursorAnchorSnapshot, rollbackAnchor } from "./anchor-transaction.js";

const FIELD_ID = /^[A-Za-z0-9]{6}$/;
const MAX_ARGUMENTS = 64;
const MAX_FIELDS = 1000;

export class GoogleDocsIntegration {
  constructor({ chromeApi, getContext, getToken, getDocument, request }) {
    this.chrome = chromeApi;
    this.session = new DocumentSession(getContext);
    this.getContext = () => this.session.context();
    this.getToken = (interactive) => withinDeadline(() => getToken(interactive), this.session.requestOptions());
    this.getDocument = getDocument;
    this.request = request;
    this.targetFieldId = undefined;
    this.pendingDocumentData = new Map();
    this.documentSnapshots = new Map();
    this.bibliographyStyle = undefined;
    this.bibliographyAnchorText = undefined;
    this.bibliographyAnchorConsumed = false;
  }

  begin(context, deadlineAt, targetFieldId) {
    if (targetFieldId !== undefined && (typeof targetFieldId !== "string" || !FIELD_ID.test(targetFieldId))) {
      throw codedError("INVALID_FIELD_ID", "The target field ID is invalid.");
    }
    this.session.begin(context, deadlineAt);
    this.targetFieldId = targetFieldId;
    this.pendingDocumentData.clear();
    this.documentSnapshots.clear();
    this.bibliographyStyle = undefined;
    this.bibliographyAnchorText = undefined;
    this.bibliographyAnchorConsumed = false;
  }

  end() {
    const context = this.session.current?.context;
    this.session.end();
    if (context) {
      try {
        Promise.resolve(this.chrome.tabs.sendMessage(context.chromeTabId, {
          type: "kosaji.cancelAlert", documentId: context.documentId,
        })).catch(() => {});
      } catch { /* The tab may already be closed. */ }
    }
    this.targetFieldId = undefined;
    this.pendingDocumentData.clear();
    this.documentSnapshots.clear();
    this.bibliographyStyle = undefined;
    this.bibliographyAnchorText = undefined;
    this.bibliographyAnchorConsumed = false;
  }

  async prepareTextBibliography(text) {
    const validated = anchorText(text);
    if (this.targetFieldId !== undefined) {
      throw codedError("INVALID_REQUEST", "Bibliography anchorText cannot be combined with fieldId.");
    }
    const context = await this.getContext();
    const token = await this.getToken(false);
    const document = await this.getDocument(context.documentId, token, this.session.requestOptions());
    bibliographyTextTarget(document, validated);
    requireDocsRevisionId(document.revisionId);
    await this.getContext();
    this.bibliographyAnchorText = validated;
  }

  async execute(command, rawArgs) {
    if (!Array.isArray(rawArgs) || rawArgs.length > MAX_ARGUMENTS) {
      throw codedError("INVALID_ZOTERO_COMMAND", "Zotero command arguments are invalid.");
    }
    const context = await this.getContext();
    if (command === "Application.getActiveDocument") return this.activeDocument();
    // Zotero Desktop prefixes every Document.* and Field.* command with the
    // documentID returned by Application.getActiveDocument; the published
    // parameter tables omit it (docs/PROVENANCE.md, live observation).
    const args = documentCommandArguments(rawArgs, context.documentId);
    if ((command === "Document.activate" || command === "Document.complete") && args.length !== 0) {
      throw codedError("INVALID_ZOTERO_COMMAND", "Unexpected Zotero document control arguments.");
    }
    if (command === "Document.activate") return this.activate();
    if (command === "Document.displayAlert") return this.displayAlert(args);
    if (command === "Document.canInsertField") return this.canInsertField();
    if (command === "Document.getDocumentData") return this.getDocumentData();
    if (command === "Document.setDocumentData") return this.setDocumentData(args);
    if (command === "Document.cursorInField") return this.cursorInField();
    if (command === "Document.insertField") return this.insertField(args);
    if (command === "Document.insertText") return this.insertText(args);
    if (command === "Document.getFields") return this.getFields();
    if (command === "Document.convert") return this.convert(args);
    if (command === "Document.convertPlaceholdersToFields") return this.convertPlaceholdersToFields(args);
    if (command === "Document.setBibliographyStyle") return this.setBibliographyStyle(args);
    if (command === "Document.complete") {
      this.end();
      return null;
    }
    if (command === "Field.delete") return this.deleteField(args);
    if (command === "Field.select") return this.selectField(args);
    if (command === "Field.removeCode") return this.removeFieldCode(args);
    if (command === "Field.setText") return this.setFieldText(args);
    if (command === "Field.getText") return this.getFieldText(args);
    if (command === "Field.setCode") return this.setFieldCode(args);
    throw codedError("UNSUPPORTED_ZOTERO_COMMAND", `Unsupported Zotero document command ${command}.`);
  }

  async activeDocument() {
    const context = await this.getContext();
    return {
      documentID: context.documentId,
      outputFormat: "html",
      supportedNotes: [],
    };
  }

  async activate() {
    await this.getContext();
    // Zotero's activate command confirms the pinned document; selecting its
    // Chrome tab would defeat background-cursor operations.
    return null;
  }

  async displayAlert(args) {
    if (args.length !== 3) {
      throw codedError("INVALID_ZOTERO_COMMAND", "Zotero alert arguments are invalid.");
    }
    const dialogText = exactString(args[0], "alert text", 64 * 1024);
    const icon = exactInteger(args[1], "alert icon", 0, 2);
    const buttons = exactInteger(args[2], "alert buttons", 0, 3);
    const context = await this.getContext();
    // Only a confirmation requires the user's attention. Keep ordinary Zotero
    // commands on the pinned background tab without stealing focus.
    let tab;
    try {
      tab = await withinDeadline(() => this.chrome.tabs.update(context.chromeTabId, { active: true }), this.session.requestOptions());
      if (tab?.id !== context.chromeTabId || tab.active !== true || !Number.isInteger(tab.windowId) || tab.windowId < 0) {
        throw new Error("The document window is unavailable.");
      }
    } catch (error) {
      if (error?.code === "CANCELLED" || error?.code === "REQUEST_EXPIRED") throw error;
      throw codedError("ALERT_UNAVAILABLE", "Could not bring the selected Google Docs tab forward for Zotero confirmation.");
    }
    // Focusing another application's window can be denied while Zotero owns a
    // native dialog. The target tab is already active; a focus/attention failure
    // must not discard the confirmation that can be shown there.
    try {
      const window = await withinDeadline(() => this.chrome.windows.update(tab.windowId, { focused: true }), this.session.requestOptions());
      if (window?.focused !== true) {
        await withinDeadline(() => this.chrome.windows.update(tab.windowId, { drawAttention: true }), this.session.requestOptions());
      }
    } catch (error) {
      if (error?.code === "CANCELLED" || error?.code === "REQUEST_EXPIRED") throw error;
      console.warn("Kosaji could not focus the document window; the Zotero alert remains available in its selected Chrome tab.");
    }
    await this.getContext();
    const response = await this.sendToDocument(context, {
      type: "kosaji.displayAlert", documentId: context.documentId,
      dialogText,
      icon,
      buttons,
    });
    const allowed = buttonValues(buttons);
    if (!editorConfirmed(response) || !allowed.includes(response.choice)) {
      throw editorFailure(response, "ALERT_UNAVAILABLE", "The Zotero alert could not be displayed.");
    }
    await this.getContext();
    return response.choice;
  }

  async canInsertField() {
    if (this.bibliographyAnchorText !== undefined) return !this.bibliographyAnchorConsumed;
    const context = await this.getContext();
    try {
      const response = await this.sendToDocument(
        context,
        { type: "kosaji.canInsertField" },
      );
      if (!editorConfirmed(response) || response.canInsert !== true) return false;
    } catch {
      return false;
    }
    await this.getContext();
    return true;
  }

  async getDocumentData() {
    const { documentId } = await this.getContext();
    const token = await this.getToken(false);
    const { document } = await this.readDocumentSnapshot(documentId, token);
    return documentDataRecord(document)?.value ?? this.pendingDocumentData.get(documentId) ?? "";
  }

  async setDocumentData(args) {
    const data = exactString(args[0], "document data", 1024 * 1024);
    validateDocumentDataString(data);
    const { documentId } = await this.getContext();
    if (this.bibliographyAnchorText !== undefined && !this.bibliographyAnchorConsumed) {
      this.pendingDocumentData.set(documentId, data);
      return null;
    }
    const token = await this.getToken(false);
    const { document, fields } = await this.readDocumentSnapshot(documentId, token);
    if (fields.length === 0 && !documentDataRecord(document)) {
      this.pendingDocumentData.set(documentId, data);
      return null;
    }
    await this.batchUpdate(
      documentId,
      token,
      buildSetDocumentDataRequests(document, data, fields[0]?.range),
      document.revisionId,
    );
    this.pendingDocumentData.delete(documentId);
    return null;
  }

  async cursorInField() {
    if (!this.targetFieldId) return null;
    const { documentId } = await this.getContext();
    const token = await this.getToken(false);
    const snapshot = await this.readDocumentSnapshot(documentId, token);
    const { document } = snapshot;
    const field = snapshot.requireField(this.targetFieldId);
    return processorField(field.fieldId, field.code, fieldText(document, field));
  }

  async insertField(args) {
    exactString(args[0], "field type", 64);
    const noteType = exactInteger(args[1], "note type", 0, 2);
    if (noteType !== 0) throw codedError("UNSUPPORTED_NOTE_STYLE", "Kosaji Cite supports in-text fields only.");
    if (this.bibliographyAnchorText !== undefined) return this.insertFieldAtText();
    const context = await this.getContext();
    const token = await this.getToken(false);
    const ownedAnchor = await captureCursorAnchor(this.chrome, context, this.session.requestOptions());
    const pending = this.pendingDocumentData.get(context.documentId);
    const field = buildEmptyField(undefined, pending);
    let remoteWriteAttempted = false;
    try {
      const { document, anchor } = await this.readCursorAnchor(context, token, ownedAnchor);
      const currentData = documentDataRecord(document);
      const batch = buildActiveFieldBatch(anchor, field, {
        requiredRevisionId: requireDocsRevisionId(document.revisionId),
        superscript: false,
        textStyle: textStyleAt(document, anchor),
        includeDocumentData: !currentData,
      });
      const preferences = insertionDocumentDataRequests(document, anchor, field, pending, currentData);
      batch.requests = [...preferences.beforeRequests, ...batch.requests, ...preferences.afterRequests];
      await markAnchorWriteStarted(this.chrome, context, ownedAnchor, this.session.requestOptions());
      remoteWriteAttempted = true;
      await this.batchUpdate(context.documentId, token, batch.requests, document.revisionId);
      await this.commitAnchor(context, ownedAnchor);
      this.targetFieldId = field.fieldId;
      this.pendingDocumentData.delete(context.documentId);
      return processorField(field.fieldId, "", field.renderedText);
    } catch (error) {
      const rolledBack = await this.rollbackAnchor(context, token, ownedAnchor, remoteWriteAttempted);
      if (!rolledBack) throw rollbackIncompleteError("Field insertion");
      throw error;
    }
  }

  async insertFieldAtText() {
    if (this.bibliographyAnchorConsumed) {
      throw codedError("ANCHOR_TEXT_MISMATCH", "The bibliography marker has already been consumed.");
    }
    const context = await this.getContext();
    const token = await this.getToken(false);
    const pending = this.pendingDocumentData.get(context.documentId);
    const field = buildEmptyField(undefined, pending);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      this.documentSnapshots.delete(context.documentId);
      const document = await this.getDocument(context.documentId, token, this.session.requestOptions());
      const target = bibliographyTextTarget(document, this.bibliographyAnchorText);
      const revisionId = requireDocsRevisionId(document.revisionId);
      const currentData = documentDataRecord(document);
      const batch = buildActiveFieldBatch(target, field, {
        requiredRevisionId: revisionId, superscript: false,
        textStyle: textStyleAt(document, target),
        includeDocumentData: !currentData,
      });
      const preferences = insertionDocumentDataRequests(document, target, field, pending, currentData);
      batch.requests = [...preferences.beforeRequests, ...batch.requests, ...preferences.afterRequests];
      try { await this.batchUpdate(context.documentId, token, batch.requests, revisionId); }
      catch (error) {
        if (error?.code === "DOCS_REVISION_MISMATCH" && attempt === 0) continue;
        // Caller-owned text is never removed or locally undone during cleanup.
        throw error;
      }
      this.bibliographyAnchorConsumed = true;
      this.targetFieldId = field.fieldId;
      this.pendingDocumentData.delete(context.documentId);
      return processorField(field.fieldId, "", field.renderedText);
    }
  }

  async insertText(args) {
    const html = exactString(args[0], "inserted text", 1024 * 1024);
    const richText = parseSafeHtml(html);
    if (!richText.text) return null;
    if (this.bibliographyAnchorText !== undefined) {
      throw codedError("UNSUPPORTED_ZOTERO_COMMAND", "Exact-text bibliography insertion permits one active field, not cursor text insertion.");
    }
    const context = await this.getContext();
    const token = await this.getToken(false);
    const ownedAnchor = await captureCursorAnchor(this.chrome, context, this.session.requestOptions());
    let remoteWriteAttempted = false;
    try {
      const { document, anchor } = await this.readCursorAnchor(context, token, ownedAnchor);
      const insertion = buildInsertRichTextRequests(anchor, html, { textStyle: textStyleAt(document, anchor) });
      const preferences = buildPreserveDocumentDataRequests(document, anchor, insertion.range);
      const revisionId = requireDocsRevisionId(document.revisionId);
      await markAnchorWriteStarted(this.chrome, context, ownedAnchor, this.session.requestOptions());
      remoteWriteAttempted = true;
      await this.batchUpdate(
        context.documentId,
        token,
        [...preferences.beforeRequests, ...insertion.requests, ...preferences.afterRequests],
        revisionId,
      );
      await this.commitAnchor(context, ownedAnchor);
      return null;
    } catch (error) {
      const rolledBack = await this.rollbackAnchor(context, token, ownedAnchor, remoteWriteAttempted);
      if (!rolledBack) throw rollbackIncompleteError("Rich-text insertion");
      throw error;
    }
  }

  async getFields() {
    const { documentId } = await this.getContext();
    const token = await this.getToken(false);
    const { document, fields } = await this.readDocumentSnapshot(documentId, token);
    // Current Zotero consumes per-field objects, including the existing text
    // when checking for manual edits (black-box evidence: PROVENANCE.md).
    return fields.map((field) => (
      processorField(field.fieldId, field.code, fieldText(document, field))
    ));
  }

  convert(args) {
    const fields = args[0];
    const fieldTypes = args[1];
    const noteTypes = args[2];
    const count = args[3];
    if (
      !Array.isArray(fields)
      || !Array.isArray(fieldTypes)
      || !Array.isArray(noteTypes)
      || !Number.isInteger(count)
      || count < 0
      || count > MAX_FIELDS
      || fields.length !== count
      || fieldTypes.length !== count
      || noteTypes.length !== count
      || fields.some((value) => typeof value !== "string" || !FIELD_ID.test(value))
      || fieldTypes.some((value) => typeof value !== "string" || value.length === 0 || value.length > 64)
      || noteTypes.some((value) => !Number.isInteger(value) || value < 0 || value > 2)
    ) {
      throw codedError("INVALID_ZOTERO_COMMAND", "Zotero field conversion arguments are invalid.");
    }
    if (noteTypes.some((value) => value !== 0)) {
      throw codedError("UNSUPPORTED_NOTE_STYLE", "Kosaji Cite supports in-text fields only.");
    }
    return null;
  }

  async convertPlaceholdersToFields(args) {
    const placeholderIds = args[0];
    const noteType = exactInteger(args[1], "placeholder note type", 0, 2);
    if (noteType !== 0) {
      throw codedError("UNSUPPORTED_NOTE_STYLE", "Kosaji Cite supports in-text fields only.");
    }
    if (!Array.isArray(placeholderIds)) {
      throw codedError("INVALID_ZOTERO_COMMAND", "Citation placeholder identities are invalid.");
    }
    const { documentId } = await this.getContext();
    const token = await this.getToken(false);
    const snapshot = await this.readDocumentSnapshot(documentId, token);
    const { document } = snapshot;
    const placeholders = listCitationPlaceholders(document, placeholderIds);
    for (const placeholder of placeholders) requireIsolatedFieldRange(snapshot.fields, placeholder);
    const pending = this.pendingDocumentData.get(documentId);
    const currentData = documentDataRecord(document);
    const fields = placeholders.map((_, index) => buildEmptyField(
      undefined,
      index === 0 && !currentData ? pending : undefined,
    ));
    if (fields.length > 0) {
      const preferences = pending !== undefined && currentData && currentData.value !== pending
        ? buildRetargetDocumentDataRequests(document, placeholders[0].range, { documentData: pending })
        : { beforeRequests: [], afterRequests: [] };
      await this.batchUpdate(
        documentId,
        token,
        [...preferences.beforeRequests, ...buildConvertPlaceholdersRequests(placeholders, fields), ...preferences.afterRequests],
        document.revisionId,
      );
      this.pendingDocumentData.delete(documentId);
    }
    return fields.map((field, index) => processorField(field.fieldId, "", fieldText(document, { range: placeholders[index].range })));
  }

  async setBibliographyStyle(args) {
    if (args.length < 6 || !Array.isArray(args[4])) {
      throw codedError("INVALID_BIBLIOGRAPHY_STYLE", "Zotero bibliography style is invalid.");
    }
    const values = args.slice(0, 4);
    const tabStops = args[4];
    const tabStopCount = args[5];
    if (
      values.some((value) => typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > 100_000)
      || tabStops.some((value) => typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100_000)
      || !Number.isInteger(tabStopCount)
      || tabStopCount !== tabStops.length
      || tabStops.length > 64
      || tabStops.some((value, index) => index > 0 && value <= tabStops[index - 1])
    ) {
      throw codedError("INVALID_BIBLIOGRAPHY_STYLE", "Zotero bibliography style is invalid.");
    }
    if (tabStops.length > 0) {
      throw codedError("UNSUPPORTED_BIBLIOGRAPHY_STYLE", "Google Docs API cannot set custom bibliography tab stops.");
    }
    const session = this.session.current;
    const style = {
      firstLineIndent: values[0],
      indent: values[1],
      lineSpacing: values[2],
      entrySpacing: values[3],
      tabStops: [...tabStops],
    };
    // A style command is an operation in its own right, not just a hint for a
    // future setText. Apply it even when Zotero sends it after the field text.
    const { documentId } = await this.getContext();
    const token = await this.getToken(false);
    const { document, fields } = await this.readDocumentSnapshot(documentId, token);
    const requests = fields
      .filter(field => field.kind === "bibliography")
      .flatMap(field => bibliographyParagraphStyleRequests(field.range, style));
    if (requests.length > 0) await this.batchUpdate(documentId, token, requests, document.revisionId);
    // A later setText may reuse only a style accepted in this operation.
    if (this.session.current === session) this.bibliographyStyle = style;
    return null;
  }

  async deleteField(args) {
    const fieldId = fieldIdArgument(args[0]);
    const { documentId } = await this.getContext();
    const token = await this.getToken(false);
    const snapshot = await this.readDocumentSnapshot(documentId, token);
    const { document } = snapshot;
    const field = snapshot.requireField(fieldId);
    requireIsolatedFieldRange(snapshot.fields, field);
    const currentData = documentDataRecord(document);
    const carrierWillChange = currentData?.entries.some(entry => entry.ranges.some(range => rangesOverlap(range, field.range)));
    let preferences = { beforeRequests: [], afterRequests: [] };
    if (carrierWillChange) {
      const nextRange = survivingDocumentDataRange(snapshot, field);
      if (!nextRange) {
        throw codedError("DOCUMENT_DATA_PRESERVATION_UNAVAILABLE", "Deleting this field would leave no safe range for document preferences.");
      }
      preferences = buildPreserveDocumentDataRequests(document, field.range, nextRange);
    }
    await this.batchUpdate(documentId, token, [
      ...preferences.beforeRequests,
      ...buildDeleteFieldRequests(field),
      ...preferences.afterRequests,
    ], document.revisionId);
    if (this.targetFieldId === fieldId) this.targetFieldId = undefined;
    return null;
  }

  async selectField(args) {
    const fieldId = fieldIdArgument(args[0]);
    const context = await this.getContext();
    const token = await this.getToken(false);
    const snapshot = await this.readDocumentSnapshot(context.documentId, token);
    const field = snapshot.requireField(fieldId);
    const response = await this.sendToDocument(context, {
      type: "kosaji.selectField", documentId: context.documentId,
      fieldId,
      linkUrl: field.linkUrl,
    });
    if (!editorConfirmed(response) || response.selected !== true) {
      throw editorFailure(response, "FIELD_SELECTION_UNAVAILABLE", "The active field could not be selected in Google Docs.");
    }
    await this.getContext();
    this.targetFieldId = fieldId;
    return null;
  }

  async removeFieldCode(args) {
    const fieldId = fieldIdArgument(args[0]);
    const { documentId } = await this.getContext();
    const token = await this.getToken(false);
    const snapshot = await this.readDocumentSnapshot(documentId, token);
    const { document } = snapshot;
    const field = snapshot.requireField(fieldId);
    await this.batchUpdate(documentId, token, buildRemoveFieldCodeRequests(field, document), document.revisionId);
    if (this.targetFieldId === fieldId) this.targetFieldId = undefined;
    return null;
  }

  async setFieldText(args) {
    const fieldId = fieldIdArgument(args[0]);
    const html = exactString(args[1], "field text", 1024 * 1024);
    const { documentId } = await this.getContext();
    const token = await this.getToken(false);
    const snapshot = await this.readDocumentSnapshot(documentId, token);
    const { document } = snapshot;
    const field = snapshot.requireField(fieldId);
    requireIsolatedFieldRange(snapshot.fields, field);
    const update = buildReplaceFieldTextRequests(field, html, { textStyle: textStyleAt(document, field.range) });
    const preferences = buildPreserveDocumentDataRequests(document, field.range, update.range);
    const requests = [
      ...preferences.beforeRequests,
      ...update.requests,
      ...preferences.afterRequests,
      ...(field.kind === "bibliography"
        ? bibliographyParagraphStyleRequests(update.range, this.bibliographyStyle)
        : []),
    ];
    await this.batchUpdate(documentId, token, requests, document.revisionId);
    return null;
  }

  async getFieldText(args) {
    const fieldId = fieldIdArgument(args[0]);
    const { documentId } = await this.getContext();
    const token = await this.getToken(false);
    const snapshot = await this.readDocumentSnapshot(documentId, token);
    const { document } = snapshot;
    const field = snapshot.requireField(fieldId);
    return fieldText(document, field);
  }

  async setFieldCode(args) {
    const fieldId = fieldIdArgument(args[0]);
    const code = exactString(args[1], "field code", 1024 * 1024, true);
    const { documentId } = await this.getContext();
    const token = await this.getToken(false);
    const snapshot = await this.readDocumentSnapshot(documentId, token);
    const { document } = snapshot;
    const field = snapshot.requireField(fieldId);
    // Identical metadata is already persisted. Keep the snapshot available for
    // the next field instead of deleting/recreating the same named ranges.
    if (field.code === code) return null;
    await this.batchUpdate(documentId, token, buildSetFieldCodeRequests(field, code), document.revisionId);
    return null;
  }

  readCursorAnchor(context, token, ownedAnchor) {
    this.documentSnapshots.delete(context.documentId);
    const options = this.session.requestOptions();
    return readCursorAnchorSnapshot({
      ownedAnchor, options,
      checkContext: this.getContext,
      readDocument: () => this.getDocument(context.documentId, token, options),
    });
  }

  async readDocumentSnapshot(documentId, token) {
    if (!this.documentSnapshots.has(documentId)) {
      const options = this.session.requestOptions();
      const read = withinDeadline(() => this.getDocument(documentId, token, options), options);
      this.documentSnapshots.set(documentId, read.then(async document => {
        // Navigation while the API was reading must invalidate the snapshot
        // before returning field contents or sending a selection to the editor.
        if (options.signal.aborted) throw codedError("CANCELLED", "The document operation ended.");
        await this.getContext();
        return new DocumentSnapshot(document);
      }));
    }
    const pending = this.documentSnapshots.get(documentId);
    try {
      return await pending;
    } catch (error) {
      if (this.documentSnapshots.get(documentId) === pending) this.documentSnapshots.delete(documentId);
      throw error;
    }
  }

  async batchUpdate(documentId, token, requests, revisionId) {
    const context = await this.getContext();
    if (context.documentId !== documentId) throw codedError("DOCUMENT_MISMATCH", "The document operation changed.");
    if (this.bibliographyAnchorText !== undefined && !this.bibliographyAnchorConsumed) {
      // Zotero can update existing fields before requesting the new field.
      // Recheck first-bibliography intent before every such write as well.
      const document = await this.getDocument(documentId, token, this.session.requestOptions());
      bibliographyTextTarget(document, this.bibliographyAnchorText);
      await this.getContext();
    }
    const requiredRevisionId = requireDocsRevisionId(revisionId);
    this.documentSnapshots.delete(documentId);
    return this.request(
      `https://docs.googleapis.com/v1/documents/${encodeURIComponent(documentId)}:batchUpdate`,
      token,
      {
        method: "POST",
        ...this.session.requestOptions(),
        body: JSON.stringify({
          requests,
          writeControl: { requiredRevisionId },
        }),
      },
    );
  }

  commitAnchor(context, anchor) {
    return commitAnchor(this.chrome, context, anchor);
  }

  sendToDocument(context, message) {
    const options = this.session.requestOptions();
    return withinDeadline(() => this.chrome.tabs.sendMessage(context.chromeTabId, {
      ...message, documentId: context.documentId, deadlineAt: options.deadlineAt,
    }), options);
  }

  rollbackAnchor(context, token, anchor, remoteWriteAttempted) {
    this.documentSnapshots.delete(context.documentId);
    return rollbackAnchor({
      chromeApi: this.chrome, context, token, anchor, remoteWriteAttempted,
      getDocument: this.getDocument,
      batchUpdate: (documentId, accessToken, requests, revisionId, options) => this.request(
        `https://docs.googleapis.com/v1/documents/${encodeURIComponent(documentId)}:batchUpdate`,
        accessToken,
        { ...options, method: "POST", body: JSON.stringify({ requests, writeControl: { requiredRevisionId: revisionId } }) },
      ),
    });
  }

}

function insertionDocumentDataRequests(document, target, field, pending, currentData) {
  if (!currentData) return { beforeRequests: [], afterRequests: [] };
  const newRange = { ...target, endIndex: target.startIndex + field.renderedText.length };
  if (pending !== undefined && pending !== currentData.value) {
    return buildRetargetDocumentDataRequests(document, newRange, { documentData: pending });
  }
  return buildPreserveDocumentDataRequests(document, target, newRange);
}

function rangeAfterDeletion(candidate, deleted) {
  if (rangesOverlap(candidate, deleted)) return undefined;
  if (!sameRangeContainer(candidate, deleted) || candidate.endIndex <= deleted.startIndex) return { ...candidate };
  const removedLength = deleted.endIndex - deleted.startIndex;
  return { ...candidate, startIndex: candidate.startIndex - removedLength, endIndex: candidate.endIndex - removedLength };
}

function survivingDocumentDataRange({ document, fields }, removedField) {
  for (const field of fields) {
    if (field.fieldId === removedField.fieldId) continue;
    const range = rangeAfterDeletion(field.range, removedField.range);
    if (range) return range;
  }
  // The last field can leave ordinary text, including a paragraph's newline.
  // Select only text explicitly present in the API snapshot; never insert a
  // hidden character or keep the preferences solely in transaction memory.
  const bodies = [];
  const visitTabs = tabs => {
    for (const tab of tabs) {
      if (typeof tab.tabProperties?.tabId === "string") {
        bodies.push({ body: tab.documentTab?.body, tabId: tab.tabProperties.tabId });
      }
      visitTabs(tab.childTabs ?? []);
    }
  };
  if (Array.isArray(document.tabs)) visitTabs(document.tabs);
  else bodies.push({ body: document.body });
  for (const { body, tabId } of bodies) {
    for (const element of body?.content ?? []) {
      for (const run of element.paragraph?.elements ?? []) {
        const content = run.textRun?.content;
        if (typeof content !== "string" || !Number.isSafeInteger(run.startIndex)
          || run.startIndex < 1 || !Number.isSafeInteger(run.endIndex)
          || run.endIndex !== run.startIndex + content.length) continue;
        let offset = 0;
        for (const character of content) {
          // A text run ending in half a surrogate pair is not a safe carrier.
          const code = character.charCodeAt(0);
          if (character.length === 1 && code >= 0xd800 && code <= 0xdfff) { offset += 1; continue; }
          const candidate = {
            ...(tabId ? { tabId } : {}),
            startIndex: run.startIndex + offset,
            endIndex: run.startIndex + offset + character.length,
          };
          const range = rangeAfterDeletion(candidate, removedField.range);
          if (range) return range;
          offset += character.length;
        }
      }
    }
  }
  return undefined;
}

function processorField(id, code, text) {
  return { id, code, noteIndex: 0, text };
}

function documentCommandArguments(args, documentId) {
  if (args[0] !== documentId) {
    throw codedError("DOCUMENT_MISMATCH", `Zotero addressed a different document (received ${argumentShape(args[0])}).`);
  }
  return args.slice(1);
}

// Describes a rejected argument by type and size only, never by content.
function argumentShape(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return `array of length ${value.length}`;
  if (typeof value === "string") return `string of length ${value.length}`;
  return typeof value;
}

// Keep decoded fields on the same snapshot as the document. Writes and
// session boundaries discard both together, even if the next revision reuses IDs.
class DocumentSnapshot {
  #fields;
  #byId;

  constructor(document) {
    verifiedDocumentTabs(document);
    this.document = document;
  }

  get fields() {
    return this.#fields ??= listActiveFields(this.document);
  }

  requireField(fieldId) {
    this.#byId ??= new Map(this.fields.map(field => [field.fieldId, field]));
    const field = this.#byId.get(fieldId);
    if (!field) throw codedError("FIELD_NOT_FOUND", "The requested active field was not found.");
    return field;
  }
}

function fieldIdArgument(value) {
  if (typeof value !== "string" || !FIELD_ID.test(value)) {
    throw codedError("INVALID_FIELD_ID", `The active field ID is invalid (received ${argumentShape(value)}).`);
  }
  return value;
}

function exactString(value, label, maximum, allowEmpty = false) {
  if (
    typeof value !== "string"
    || value.length > maximum
    || (!allowEmpty && value.length === 0)
  ) {
    throw codedError("INVALID_ZOTERO_COMMAND", `${label} is invalid (received ${argumentShape(value)}).`);
  }
  return value;
}

function exactInteger(value, label, minimum, maximum) {
  if (
    typeof value !== "number"
    || !Number.isInteger(value)
    || value < minimum
    || value > maximum
  ) {
    throw codedError("INVALID_ZOTERO_COMMAND", `${label} is invalid (received ${argumentShape(value)}).`);
  }
  return value;
}

function bibliographyTextTarget(document, text) {
  const fields = listActiveFields(document);
  if (fields.some((field) => field.kind === "bibliography")) {
    throw codedError("BIBLIOGRAPHY_EXISTS", "Exact-text insertion is only available for the first bibliography.");
  }
  let target;
  try { target = locateUniqueText(document, text); }
  catch (error) {
    if (error?.code === "ANCHOR_EXPIRED") {
      throw codedError("ANCHOR_TEXT_MISMATCH", "The bibliography marker must occur exactly once in the selected document.");
    }
    throw error;
  }
  if (fields.some(field => rangesOverlap(field.range, target))) {
    throw codedError("ANCHOR_TEXT_OVERLAPS_FIELD", "The bibliography marker overlaps an existing Zotero field.");
  }
  return target;
}

function editorFailure(response, code, message) {
  if (response?.ok !== false) return codedError(code, message);
  return codedError(response.code ?? code, response.message ?? message);
}

function buttonValues(buttons) {
  if (buttons === 0) return [1];
  if (buttons === 1 || buttons === 2) return [0, 1];
  return [0, 1, 2];
}

function rollbackIncompleteError(operation) {
  return codedError(
    "ROLLBACK_INCOMPLETE",
    `${operation} failed and the temporary cursor anchor could not be removed. Remove the visible Kosaji anchor before retrying.`,
  );
}

function codedError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}
