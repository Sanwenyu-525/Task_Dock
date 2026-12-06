//! 文件编辑会话：完整读写、保存冲突、草稿与统一关闭保护。预览不持有编辑状态。

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, FilePenLine, Loader2, Save } from "lucide-react";
import { Dialog } from "../../ui/Dialog";
import { errorMessage } from "../../../lib/errors";
import { useLocale } from "../../../hooks/useLocale";
import { readEditorFile, saveEditorFile, type EditorFileRead } from "../../../lib/bridge";
import TextFileEditor from "./TextFileEditor";
import DocxFileEditor from "./DocxFileEditor";
import { bytesFromBase64, bytesToBase64 } from "./textEncoding";
import "./editor.css";

export interface FileEditorRequest { requestId: string; path: string; kind: "text" | "docx" }
export interface EditorHandle { getBytes: () => Promise<Uint8Array> }
interface Props {
  request: FileEditorRequest | null;
  onClose: () => void;
  onSaved?: (path: string) => void;
}
interface Loaded { file: EditorFileRead; bytes: Uint8Array }
type Guard = "close" | "reload" | null;

export default function FileEditorDialog(props: Props) {
  return props.request ? <EditorSession key={props.request.requestId} {...props} request={props.request} /> : null;
}

function EditorSession({ request, onClose, onSaved }: Props & { request: FileEditorRequest }) {
  const { t } = useLocale();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loadKey, setLoadKey] = useState(0);
  const [loading, setLoading] = useState(true);
  const [ready, setReady] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [guard, setGuard] = useState<Guard>(null);
  const [saved, setSaved] = useState(false);
  const [needsReload, setNeedsReload] = useState(false);
  const [backupPath, setBackupPath] = useState<string | undefined>();
  const handle = useRef<EditorHandle | null>(null);
  const generation = useRef(0);
  const busy = useRef(false);
  const alive = useRef(true);
  const name = request.path.split(/[\\/]/).pop() ?? request.path;

  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    let active = true;
    setLoading(true); setReady(false); setError(""); setConflict(false); setSaved(false); setNeedsReload(false); setBackupPath(undefined);
    handle.current = null;
    void readEditorFile(request.path).then((file) => {
      if (!active) return;
      setLoaded({ file, bytes: bytesFromBase64(file.base64) });
      setDirty(false);
    }).catch((failure: unknown) => {
      if (active) setError(errorMessage(failure));
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [request.path, loadKey]);

  useEffect(() => {
    if (!dirty) return;
    const protect = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", protect);
    return () => window.removeEventListener("beforeunload", protect);
  }, [dirty]);

  function requestClose() {
    if (busy.current) return;
    if (dirty) setGuard("close"); else onClose();
  }

  function reload() {
    if (busy.current) return;
    if (dirty) { setGuard("reload"); return; }
    discardAndReload();
  }

  function discardAndReload() {
    setGuard(null); setLoaded(null); setDirty(false); setLoadKey((key) => key + 1);
  }

  async function save(closeAfter = false) {
    if (busy.current || !loaded || !ready || !handle.current || loaded.file.readonly || conflict || needsReload) return;
    if (!dirty) { if (closeAfter) onClose(); return; }
    busy.current = true; setSaving(true); setError(""); setSaved(false);
    const savingGeneration = generation.current;
    try {
      const base64 = bytesToBase64(await handle.current.getBytes());
      if (!alive.current) return;
      const result = await saveEditorFile({ path: request.path, base64, expectedRevision: loaded.file.revision });
      if (!alive.current) return;
      setLoaded((current) => current ? { ...current, file: { ...current.file, base64, revision: result.revision ?? current.file.revision, size: result.size } } : current);
      const changedDuringSave = generation.current !== savingGeneration;
      setDirty(changedDuringSave); setConflict(false); setSaved(true); setGuard(null);
      setNeedsReload(result.revision === null); setBackupPath(result.backupPath);
      onSaved?.(request.path);
      if (closeAfter && !changedDuringSave) onClose();
    } catch (failure: unknown) {
      if (!alive.current) return;
      const code = (failure as { code?: string; category?: string } | null)?.code;
      const category = (failure as { category?: string } | null)?.category;
      const externalChange = code === "CONFLICT" || category === "conflict";
      setConflict(externalChange);
      setError(externalChange ? t("fw.editor.conflict") : t("fw.editor.saveFailure", { reason: errorMessage(failure) }));
      setGuard(null);
    } finally {
      busy.current = false;
      if (alive.current) setSaving(false);
    }
  }

  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => {
    const saveKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "s") return;
      event.preventDefault(); event.stopPropagation();
      if (event.isComposing || event.keyCode === 229) return;
      if (!guard) void saveRef.current();
    };
    window.addEventListener("keydown", saveKey, true);
    return () => window.removeEventListener("keydown", saveKey, true);
  }, [guard]);

  const editorProps = loaded ? {
    bytes: loaded.bytes, path: request.path, readOnly: loaded.file.readonly,
    onReady: (editor: EditorHandle) => { handle.current = editor; setReady(true); },
    onChange: () => { generation.current++; setDirty(true); setSaved(false); },
    onError: (failure: unknown) => { setError(errorMessage(failure)); },
  } : null;

  return (
    <>
      <Dialog open onClose={requestClose} ariaLabel={t("fw.editor.aria", { name })}
        className="fw-editor-mask" panelClassName="fw-editor-dialog" dismissOnScrim={false}
        title={<span className="fw-editor-heading"><FilePenLine size={18} aria-hidden="true" />
          <span className="fw-editor-identity"><strong>{name}</strong><span className="fw-editor-path">{request.path}</span></span>
          <span className={`fw-editor-status${dirty ? " is-dirty" : ""}`} role="status">
          {t(saving ? "fw.editor.saving" : dirty ? "fw.editor.dirty" : needsReload ? "fw.editor.savedNeedsReload" : saved ? "fw.editor.saved" : loaded?.file.readonly ? "fw.editor.readOnly" : "fw.editor.editing")}
          </span>
        </span>}
        footer={<>
          <span className="fw-editor-shortcut">{t("fw.editor.shortcut")}</span>
          <button type="button" className="btn" onClick={requestClose} disabled={saving}>{t("dialog.close")}</button>
          <button type="button" className="btn primary" onClick={() => void save()}
            disabled={!ready || !dirty || saving || loaded?.file.readonly || conflict || needsReload}>
            {saving ? <Loader2 size={14} className="spin" aria-hidden="true" /> : <Save size={14} aria-hidden="true" />}
            {t("fw.editor.save")}
          </button>
        </>}
      >
        {error ? <div className="fw-editor-error" role="alert"><AlertTriangle size={16} aria-hidden="true" />
          <span>{error}</span><button type="button" className="btn" onClick={reload} disabled={saving}>
            {t(loaded ? "fw.editor.reload" : "fw.editor.retry")}
          </button></div> : null}
        {loaded?.file.readonly ? <div className="fw-editor-readonly">{t("fw.editor.readOnlyHint")}</div> : null}
        {needsReload ? <div className="fw-editor-readonly" role="status">{t("fw.editor.reloadHint")}
          <button type="button" className="btn" onClick={reload}>{t("fw.editor.reload")}</button></div> : null}
        {backupPath ? <div className="fw-editor-readonly">{t("fw.editor.backupHint", { path: backupPath })}</div> : null}
        {loading ? <div className="fw-editor-loading" role="status">{t("fw.editor.loadingFile")}</div> : editorProps ? (
          loaded?.file.kind === "docx"
            ? <DocxFileEditor key={loadKey} {...editorProps} onSave={() => void save()} />
            : <TextFileEditor key={loadKey} {...editorProps} />
        ) : null}
      </Dialog>
      <Dialog open={guard !== null} onClose={() => setGuard(null)} title={t(guard === "reload" ? "fw.editor.reloadTitle" : "fw.editor.closeTitle")}
        ariaLabel={t(guard === "reload" ? "fw.editor.reloadAria" : "fw.editor.closeAria")} size="sm" dismissOnScrim={false}
        footer={<>
          <button type="button" className="btn danger" disabled={saving} onClick={() => {
            if (guard === "reload") discardAndReload(); else { setGuard(null); onClose(); }
          }}>{t(guard === "reload" ? "fw.editor.discardReload" : "fw.editor.discardClose")}</button>
          <button type="button" className="btn" data-autofocus onClick={() => setGuard(null)} disabled={saving}>{t("fw.editor.keepEditing")}</button>
          {guard === "close" && !conflict && !needsReload ? <button type="button" className="btn primary" onClick={() => void save(true)}
            disabled={saving || !ready || loaded?.file.readonly}>{t("fw.editor.saveClose")}</button> : null}
        </>}
      >
        <p>{t(guard === "reload" ? "fw.editor.discardReloadHint" : "fw.editor.closeHint", { name })}</p>
      </Dialog>
    </>
  );
}
