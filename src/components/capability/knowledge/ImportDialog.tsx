//! 导入对话框：文件 / 文件夹 / 笔记 / 收集箱 / 纯文本。
//!
//! 导入结果按 `KnowledgeImportReport` 如实展示 imported / skipped / duplicates / failed
//! 与每条 item 的 reason；失败项可重试，不只给一个 toast。

import { useEffect, useState } from "react";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import { Dialog, Select, Combobox, StatusBadge } from "../../ui";
import {
  capabilityDocumentCreateText,
  capabilityDocumentImportCapture,
  capabilityDocumentImportFile,
  capabilityDocumentImportFolder,
  capabilityDocumentImportNote,
  notesList,
  quickCaptureList,
  type KnowledgeImportItem,
  type KnowledgeImportReport,
  type KnowledgeSourceMode,
} from "../../../lib/bridge";
import { errorMessage } from "../../../lib/errors";
import { pickFolder } from "../../../lib/filesWorkspace/folderPicker";
import type { ImportKind, Translator } from "./shared";

interface ImportDialogProps {
  t: Translator;
  open: boolean;
  kind: ImportKind;
  kbId: string | null;
  onClose: () => void;
  onSubmitted: (report: KnowledgeImportReport) => void;
  onOpenDocument: (docId: string) => void;
  canOpenDocument: () => boolean;
}

const ITEM_STATUS_TONE: Record<KnowledgeImportItem["status"], "success" | "warning" | "neutral" | "danger"> = {
  imported: "success",
  skipped: "warning",
  duplicate: "neutral",
  failed: "danger",
};

const MAX_RESULT_DOCUMENTS = 20;

const ITEM_STATUS_KEY: Record<KnowledgeImportItem["status"],
  | "cap.kb.import.item.imported"
  | "cap.kb.import.item.skipped"
  | "cap.kb.import.item.duplicate"
  | "cap.kb.import.item.failed"> = {
  imported: "cap.kb.import.item.imported",
  skipped: "cap.kb.import.item.skipped",
  duplicate: "cap.kb.import.item.duplicate",
  failed: "cap.kb.import.item.failed",
};

export default function ImportDialog({
  t,
  open,
  kind,
  kbId,
  onClose,
  onSubmitted,
  onOpenDocument,
  canOpenDocument,
}: ImportDialogProps) {
  const [mode, setMode] = useState<KnowledgeSourceMode>("reference");
  const [path, setPath] = useState("");
  const [title, setTitle] = useState("");
  const [noteId, setNoteId] = useState("");
  const [captureId, setCaptureId] = useState("");
  const [text, setText] = useState("");
  const [noteOptions, setNoteOptions] = useState<Array<{ value: string; label: string; hint?: string }>>([]);
  const [captureOptions, setCaptureOptions] = useState<Array<{ value: string; label: string; hint?: string }>>([]);
  const [report, setReport] = useState<KnowledgeImportReport | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);

  // 打开笔记/收集箱入口时拉取可选条目；不要求手输 ID。
  useEffect(() => {
    if (!open) return;
    setReport(null);
    setImportError(null);
    if (kind === "note") {
      void notesList({ limit: 50 })
        .then((notes) =>
          setNoteOptions(notes.map((note) => ({ value: note.id, label: note.title, hint: note.excerpt }))),
        )
        .catch(() => setNoteOptions([]));
    }
    if (kind === "capture") {
      void quickCaptureList(null, null, null, 50, 0)
        .then((items) =>
          setCaptureOptions(
            items.map((item) => ({
              value: item.id,
              label: item.content.slice(0, 40),
              hint: item.note ?? item.url ?? undefined,
            })),
          ),
        )
        .catch(() => setCaptureOptions([]));
    }
  }, [open, kind]);

  async function runImport(source: {
    kind: ImportKind;
    path: string;
    mode: KnowledgeSourceMode;
    title: string;
    noteId: string;
    captureId: string;
    text: string;
  }): Promise<KnowledgeImportReport> {
    if (!kbId) throw new Error("missing knowledge base");
    switch (source.kind) {
      case "file":
        return capabilityDocumentImportFile(kbId, source.path, source.mode, source.title || undefined);
      case "folder":
        return capabilityDocumentImportFolder(kbId, source.path, source.mode);
      case "note":
        return capabilityDocumentImportNote(kbId, source.noteId);
      case "capture":
        return capabilityDocumentImportCapture(kbId, source.captureId);
      case "text":
        return capabilityDocumentCreateText(kbId, source.title, source.text);
    }
  }

  /** 提交前按来源类型做最小必填校验，避免把空参数送给后端。 */
  function validate(): string | null {
    if (kind === "file" || kind === "folder") {
      return path.trim() ? null : t("cap.kb.import.needPath");
    }
    if (kind === "note") return noteId ? null : t("cap.kb.import.needNote");
    if (kind === "capture") return captureId ? null : t("cap.kb.import.needCapture");
    if (kind === "text") {
      return title.trim() && text.trim() ? null : t("cap.kb.import.needText");
    }
    return null;
  }

  async function submit() {
    const validation = validate();
    if (validation) {
      setImportError(validation);
      return;
    }
    setRunning(true);
    setImportError(null);
    try {
      const result = await runImport({ kind, path, mode, title, noteId, captureId, text });
      setReport(result);
      onSubmitted(result);
    } catch (e) {
      setImportError(errorMessage(e));
    } finally {
      setRunning(false);
    }
  }

  async function retryItem(item: KnowledgeImportItem) {
    setRunning(true);
    setImportError(null);
    try {
      const result = await runImport({
        kind,
        path: item.path,
        mode,
        title,
        noteId: item.path,
        captureId: item.path,
        text,
      });
      setReport(result);
      onSubmitted(result);
    } catch (e) {
      setImportError(errorMessage(e));
    } finally {
      setRunning(false);
    }
  }

  async function choosePath(target: "file" | "folder") {
    if (target === "file") {
      try {
        const selected = await openFileDialog({ multiple: false, directory: false, title: t("cap.kb.pickFile") });
        if (typeof selected === "string") setPath(selected);
      } catch (e) {
        setImportError(errorMessage(e));
      }
      return;
    }
    const result = await pickFolder({ title: t("cap.kb.pickFolder") });
    if (result.status === "ok") setPath(result.path);
    else if (result.status === "invalid") {
      setImportError(t("cap.kb.pickFailed", { error: result.message ?? result.reason }));
    }
  }

  const titleKey =
    kind === "folder"
      ? "cap.kb.importFolder"
      : kind === "note"
        ? "cap.kb.importNote"
        : kind === "capture"
          ? "cap.kb.importCapture"
          : kind === "text"
            ? "cap.kb.addText"
            : "cap.kb.importFile";

  const busyNow = running;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t(titleKey)}
      size="md"
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {report ? t("common.close") : t("common.cancel")}
          </button>
          <button type="button" className="btn primary" disabled={busyNow} onClick={() => void submit()}>
            {t("cap.import")}
          </button>
        </>
      }
    >
      <div className="cap-form">
        {(kind === "file" || kind === "folder") && (
          <>
            <label>
              {t("cap.kb.importPath")}
              <div className="cap-inline">
                <input
                  className="ws-input"
                  value={path}
                  onChange={(event) => setPath(event.target.value)}
                  placeholder={t("cap.kb.importPathHint")}
                />
                <button type="button" className="btn sm" onClick={() => void choosePath(kind)}>
                  {t("cap.browse")}
                </button>
              </div>
            </label>
            <label>
              {t("cap.kb.importMode")}
              <Select
                value={mode}
                options={[
                  { value: "reference", label: t("cap.doc.mode.reference") },
                  { value: "imported", label: t("cap.doc.mode.imported") },
                ]}
                onChange={(value) => setMode(value as KnowledgeSourceMode)}
                ariaLabel={t("cap.kb.importMode")}
                block
              />
            </label>
            <p className="cap-muted">{t("cap.kb.importModeHint")}</p>
            {kind === "file" && (
              <label>
                {t("cap.kb.importTitleOptional")}
                <input
                  className="ws-input"
                  value={title}
                  maxLength={200}
                  onChange={(event) => setTitle(event.target.value)}
                />
              </label>
            )}
          </>
        )}

        {kind === "note" && (
          <label>
            {t("cap.kb.importNote")}
            <Combobox
              value={noteId}
              options={noteOptions}
              onChange={setNoteId}
              placeholder={t("cap.kb.import.notePlaceholder")}
              searchPlaceholder={t("cap.kb.import.notePlaceholder")}
              ariaLabel={t("cap.kb.import.notePlaceholder")}
            />
          </label>
        )}

        {kind === "capture" && (
          <label>
            {t("cap.kb.importCapture")}
            <Combobox
              value={captureId}
              options={captureOptions}
              onChange={setCaptureId}
              placeholder={t("cap.kb.import.capturePlaceholder")}
              searchPlaceholder={t("cap.kb.import.capturePlaceholder")}
              ariaLabel={t("cap.kb.import.capturePlaceholder")}
            />
          </label>
        )}

        {kind === "text" && (
          <>
            <label>
              {t("cap.name")}
              <input
                className="ws-input"
                value={title}
                maxLength={200}
                onChange={(event) => setTitle(event.target.value)}
              />
            </label>
            <label>
              {t("cap.kb.textContent")}
              <textarea
                className="ws-input"
                rows={8}
                value={text}
                onChange={(event) => setText(event.target.value)}
              />
            </label>
          </>
        )}

        <p className="cap-muted">{t("cap.kb.noDeleteOriginal")}</p>

        {importError ? (
          <p className="cap-danger" role="alert">
            {importError}
          </p>
        ) : null}

        {report ? (
          <div className="kb-import-report">
            <div className="cap-card-title">{t("cap.kb.import.reportTitle")}</div>
            <div className="kb-import-summary" role="status">
              <span>{t("cap.kb.import.item.imported")}: {report.imported}</span>
              <span>{t("cap.kb.import.item.skipped")}: {report.skipped}</span>
              <span>{t("cap.kb.import.item.duplicate")}: {report.duplicates}</span>
              <span>{t("cap.kb.import.item.failed")}: {report.failed}</span>
            </div>
            {report.documents.length > 0 ? (
              <div className="kb-import-documents">
                <div className="cap-card-title">{t("cap.kb.import.documents")}</div>
                {report.documents.slice(0, MAX_RESULT_DOCUMENTS).map((doc) => (
                  <div key={doc.id} className="kb-import-document">
                    <span className="cap-ellipsis" data-tip={doc.title}>{doc.title}</span>
                    <button
                      type="button"
                      className="btn xs"
                      disabled={busyNow}
                      aria-label={t("cap.kb.import.openDocument", { title: doc.title })}
                      onClick={() => {
                        if (!canOpenDocument()) return;
                        onClose();
                        onOpenDocument(doc.id);
                      }}
                    >
                      {t("cap.kb.import.viewDocument")}
                    </button>
                  </div>
                ))}
                {report.documents.length > MAX_RESULT_DOCUMENTS ? (
                  <p className="cap-muted">
                    {t("cap.kb.import.documentsTruncated", {
                      shown: MAX_RESULT_DOCUMENTS,
                      total: report.documents.length,
                    })}
                  </p>
                ) : null}
              </div>
            ) : null}
            {report.imported + report.skipped + report.duplicates + report.failed >
            report.items.length ? (
              <p className="cap-muted">
                {t("cap.kb.import.itemsTruncated", {
                  shown: report.items.length,
                  total: report.imported + report.skipped + report.duplicates + report.failed,
                })}
              </p>
            ) : null}
            {report.items.length > 0 ? (
              <ul className="kb-import-items">
                {report.items.map((item, index) => (
                  <li key={`${item.path}-${index}`} className="kb-import-item">
                    <span className="cap-list-title">
                      <StatusBadge tone={ITEM_STATUS_TONE[item.status]} size="sm">
                        {t(ITEM_STATUS_KEY[item.status])}
                      </StatusBadge>
                      <span className="cap-ellipsis">{item.path}</span>
                    </span>
                    {item.reason ? (
                      <span className="cap-muted cap-danger">
                        {t("cap.kb.import.failedReason", { path: item.path, reason: item.reason })}
                      </span>
                    ) : null}
                    {item.status === "failed" ? (
                      <button
                        type="button"
                        className="btn xs"
                        disabled={busyNow}
                        onClick={() => void retryItem(item)}
                      >
                        {t("cap.kb.import.retry")}
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}
