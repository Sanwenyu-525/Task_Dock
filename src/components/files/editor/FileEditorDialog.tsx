//! 文件编辑会话：有序导航、完整读写、保存冲突与统一未保存保护。预览不持有编辑状态。

import { useEffect, useId, useRef, useState } from "react";
import { AlertTriangle, FilePenLine, Save } from "lucide-react";
import Spinner from "../../ui/Spinner";
import { Dialog } from "../../ui/Dialog";
import { errorMessage } from "../../../lib/errors";
import { syncTruncatedTip } from "../../../lib/nameTip";
import { useLocale } from "../../../hooks/useLocale";
import { readEditorFile, saveEditorFile, type EditorFileRead } from "../../../lib/bridge";
import { basename, samePath } from "../../../lib/filesWorkspace/pathUtils";
import { FileBrowsePosition, FileBrowseStage } from "../FileBrowseControls";
import { fileBrowseOwnsOverlay, fileBrowseStepForKey, type FileBrowseStep } from "../fileBrowseKeyboard";
import TextFileEditor from "./TextFileEditor";
import DocxFileEditor from "./DocxFileEditor";
import { bytesFromBase64, bytesToBase64 } from "./textEncoding";
import "./editor.css";

export interface FileEditorTarget { path: string; kind: "text" | "docx" }
export interface FileEditorRequest extends FileEditorTarget { requestId: string; files?: FileEditorTarget[]; fromPreview?: boolean }
export interface EditorHandle { getBytes: () => Promise<Uint8Array> }
interface Props {
  request: FileEditorRequest | null;
  onClose: () => void;
  onSaved?: (path: string) => void;
}
interface Loaded { file: EditorFileRead; bytes: Uint8Array }
type EditorAction = { kind: "close" } | { kind: "reload" } | { kind: "switch"; index: number };
interface SessionProps extends Props {
  request: FileEditorRequest;
  files: FileEditorTarget[];
  index: number;
  autoFocus: boolean;
  onNavigate: (index: number) => void;
}

export default function FileEditorDialog(props: Props) {
  return props.request ? <EditorBrowser key={props.request.requestId} {...props} request={props.request} /> : null;
}

function EditorBrowser(props: Props & { request: FileEditorRequest }) {
  // 与快速预览一样按本次请求固定队列；目标缺失时只打开指定文件，不落到无关条目。
  const [files] = useState(() => props.request.files?.some((file) => samePath(file.path, props.request.path))
    ? props.request.files.map((file) => ({ ...file }))
    : [{ path: props.request.path, kind: props.request.kind }]);
  const [{ index, autoFocus }, setLocation] = useState(() => ({
    index: Math.max(0, files.findIndex((file) => samePath(file.path, props.request.path))), autoFocus: true,
  }));
  // 每次换文件都卸载旧会话，旧读取、序列化和保存回包不能写入目标文件的状态。
  return <EditorSession key={index} {...props} request={{ ...props.request, ...files[index] }}
    files={files} index={index} autoFocus={autoFocus} onNavigate={(index) => setLocation({ index, autoFocus: false })} />;
}

function EditorSession({ request, files, index, autoFocus, onNavigate, onClose, onSaved }: SessionProps) {
  const { t } = useLocale();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loadKey, setLoadKey] = useState(0);
  const [loading, setLoading] = useState(true);
  const [ready, setReady] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [guard, setGuard] = useState<EditorAction | null>(null);
  const [saved, setSaved] = useState(false);
  const [needsReload, setNeedsReload] = useState(false);
  const [backupPath, setBackupPath] = useState<string | undefined>();
  const handle = useRef<EditorHandle | null>(null);
  const generation = useRef(0);
  const busy = useRef(false);
  const alive = useRef(true);
  const dirtyRef = useRef(false);
  const guardRef = useRef<EditorAction | null>(null);
  const leaving = useRef(false);
  const contentEpoch = useRef(0);
  const navigationRoot = useRef<HTMLSpanElement>(null);
  const guardHintId = useId();
  const name = basename(request.path);

  function updateDirty(value: boolean) { dirtyRef.current = value; setDirty(value); }
  function updateGuard(action: EditorAction | null) { guardRef.current = action; setGuard(action); }

  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    let active = true;
    setLoading(true); setReady(false); setError(""); setConflict(false); setSaved(false); setNeedsReload(false); setBackupPath(undefined);
    handle.current = null;
    void readEditorFile(request.path).then((file) => {
      if (!active || leaving.current || contentEpoch.current !== loadKey) return;
      setLoaded({ file, bytes: bytesFromBase64(file.base64) });
      updateDirty(false);
    }).catch((failure: unknown) => {
      if (active && !leaving.current && contentEpoch.current === loadKey) setError(errorMessage(failure));
    }).finally(() => { if (active && !leaving.current && contentEpoch.current === loadKey) setLoading(false); });
    return () => { active = false; };
  }, [request.path, loadKey]);

  useEffect(() => {
    if (!dirty) return;
    const protect = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", protect);
    return () => window.removeEventListener("beforeunload", protect);
  }, [dirty]);

  function completeAction(action: EditorAction) {
    if (!alive.current || leaving.current) return;
    updateGuard(null);
    if (action.kind === "reload") {
      contentEpoch.current++;
      handle.current = null;
      setLoaded(null); updateDirty(false); setLoadKey(contentEpoch.current);
    } else {
      leaving.current = true;
      if (action.kind === "close") onClose(); else onNavigate(action.index);
    }
  }

  function requestAction(action: EditorAction) {
    if (busy.current || leaving.current || guardRef.current) return false;
    if (dirtyRef.current) updateGuard(action); else completeAction(action);
    return true;
  }

  function requestClose() { requestAction({ kind: "close" }); }
  function reload() { requestAction({ kind: "reload" }); }
  function requestStep(delta: FileBrowseStep) {
    const target = index + delta;
    if (target < 0 || target >= files.length) return false;
    return requestAction({ kind: "switch", index: target });
  }

  async function save(afterSave: EditorAction | null = null) {
    if (busy.current || leaving.current || !loaded || !ready || !handle.current || loaded.file.readonly || conflict || needsReload) return;
    if (!dirtyRef.current) { if (afterSave) completeAction(afterSave); return; }
    busy.current = true; setSaving(true); setError(""); setSaved(false);
    const savingGeneration = generation.current;
    try {
      const base64 = bytesToBase64(await handle.current.getBytes());
      if (!alive.current) return;
      const result = await saveEditorFile({ path: request.path, base64, expectedRevision: loaded.file.revision });
      if (!alive.current) return;
      setLoaded((current) => current ? { ...current, file: { ...current.file, base64, revision: result.revision ?? current.file.revision, size: result.size } } : current);
      const changedDuringSave = generation.current !== savingGeneration;
      updateDirty(changedDuringSave); setConflict(false); setSaved(true); updateGuard(null);
      setNeedsReload(result.revision === null); setBackupPath(result.backupPath);
      onSaved?.(request.path);
      if (afterSave && !changedDuringSave) completeAction(afterSave);
    } catch (failure: unknown) {
      if (!alive.current) return;
      const code = (failure as { code?: string; category?: string } | null)?.code;
      const category = (failure as { category?: string } | null)?.category;
      const externalChange = code === "CONFLICT" || category === "conflict";
      setConflict(externalChange);
      setError(externalChange ? t("fw.editor.conflict") : t("fw.editor.saveFailure", { reason: errorMessage(failure) }));
      updateGuard(null);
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
      if (event.defaultPrevented || guardRef.current || !fileBrowseOwnsOverlay(navigationRoot.current)) return;
      event.preventDefault(); event.stopPropagation();
      if (event.isComposing || event.keyCode === 229) return;
      void saveRef.current();
    };
    window.addEventListener("keydown", saveKey, true);
    return () => window.removeEventListener("keydown", saveKey, true);
  }, []);

  const stepRef = useRef(requestStep);
  stepRef.current = requestStep;
  useEffect(() => {
    const navigate = (event: KeyboardEvent) => {
      const delta = fileBrowseStepForKey(event, navigationRoot.current);
      if (delta && stepRef.current(delta)) event.preventDefault();
    };
    window.addEventListener("keydown", navigate);
    return () => window.removeEventListener("keydown", navigate);
  }, []);

  const editorProps = loaded ? {
    bytes: loaded.bytes, path: request.path, readOnly: loaded.file.readonly,
    onReady: (editor: EditorHandle) => {
      if (alive.current && !leaving.current && contentEpoch.current === loadKey) { handle.current = editor; setReady(true); }
    },
    onChange: () => {
      if (!alive.current || leaving.current || contentEpoch.current !== loadKey) return;
      generation.current++; updateDirty(true); setSaved(false);
    },
    onError: (failure: unknown) => {
      if (alive.current && !leaving.current && contentEpoch.current === loadKey) setError(errorMessage(failure));
    },
  } : null;
  const neighbourLabel = (delta: FileBrowseStep) => {
    const label = t(delta === -1 ? "fw.preview.previous" : "fw.preview.next");
    const target = files[index + delta];
    return target ? `${label}：${basename(target.path)}` : label;
  };
  const guardKind = guard?.kind;
  const guardTitle = guardKind === "reload" ? "fw.editor.reloadTitle" : guardKind === "switch" ? "fw.editor.switchTitle" : "fw.editor.closeTitle";
  const guardAria = guardKind === "reload" ? "fw.editor.reloadAria" : guardKind === "switch" ? "fw.editor.switchAria" : "fw.editor.closeAria";
  const guardHint = guard?.kind === "switch"
    ? t("fw.editor.switchHint", { name, target: basename(files[guard.index].path) })
    : t(guardKind === "reload" ? "fw.editor.discardReloadHint" : "fw.editor.closeHint", { name });
  const shortcutHint = [files.length > 1 ? t("fw.editor.browseShortcut") : null,
    t(loaded && !loaded.file.readonly ? "fw.editor.shortcut" : "fw.editor.closeShortcut")].filter(Boolean).join(" · ");

  return (
    <>
      <Dialog open onClose={requestClose} ariaLabel={t("fw.editor.aria", { name })}
        className={request.fromPreview && autoFocus ? "fw-editor-mask fw-editor-mask--preview-handoff" : "fw-editor-mask"}
        panelClassName="fw-editor-dialog" dismissOnScrim={false}
        title={<span ref={navigationRoot} className="fw-editor-heading"><FilePenLine size={18} aria-hidden="true" />
          <span className="fw-editor-identity" tabIndex={0} data-tip-full="" data-tip-placement="bottom"
            onFocus={(e) => syncTruncatedTip(e.currentTarget, ".fw-editor-path", request.path)}
            onMouseEnter={(e) => syncTruncatedTip(e.currentTarget, ".fw-editor-path", request.path)}>
            <strong>{name}</strong><span className="fw-editor-path">{request.path}</span>
          </span>
          <span className={`fw-editor-status${dirty ? " is-dirty" : ""}`} role="status">
          {t(saving ? "fw.editor.saving" : dirty ? "fw.editor.dirty" : needsReload ? "fw.editor.savedNeedsReload" : saved ? "fw.editor.saved" : loaded?.file.readonly ? "fw.editor.readOnly" : "fw.editor.editing")}
          </span>
          <FileBrowsePosition label={t("fw.editor.fileIndex", { index: index + 1, total: files.length })} />
        </span>}
        footer={<>
          <span className="fw-editor-shortcut">{shortcutHint}</span>
          <button type="button" className="btn primary" onClick={() => void save()}
            disabled={!ready || !dirty || saving || loaded?.file.readonly || conflict || needsReload}>
            {saving ? <Spinner size={14} aria-hidden="true" /> : <Save size={14} aria-hidden="true" />}
            {t("fw.editor.save")}
          </button>
          <button type="button" className="btn" onClick={requestClose} disabled={saving}>{t("dialog.close")}</button>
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
        <FileBrowseStage className="fw-editor-stage-shell" navigable={files.length > 1}
          previousLabel={neighbourLabel(-1)} nextLabel={neighbourLabel(1)}
          previousDisabled={index === 0 || guard !== null} nextDisabled={index === files.length - 1 || guard !== null}
          busy={saving} onStep={requestStep}>
          <div className="fw-editor-document" data-file-browse-keys="content">
            {loading ? <div className="fw-editor-loading" role="status">{t("fw.editor.loadingFile")}</div> : editorProps ? (
              loaded?.file.kind === "docx"
                ? <DocxFileEditor key={loadKey} {...editorProps} onSave={() => void save()} />
                : <TextFileEditor key={loadKey} {...editorProps} autoFocus={autoFocus} />
            ) : null}
          </div>
        </FileBrowseStage>
      </Dialog>
      <Dialog open={guard !== null} onClose={() => { if (!busy.current) updateGuard(null); }} title={t(guardTitle)}
        ariaLabel={t(guardAria)} size="sm" dismissOnScrim={false}
        footer={<>
          {guard && guardKind !== "reload" && !conflict && !needsReload ? <button type="button" className="btn primary" onClick={() => void save(guard)}
            disabled={saving || !ready || loaded?.file.readonly}>{t(guardKind === "switch" ? "fw.editor.saveSwitch" : "fw.editor.saveClose")}</button> : null}
          <button type="button" className="btn danger" disabled={saving} onClick={() => {
            if (guard && !busy.current) completeAction(guard);
          }}>{t(guardKind === "reload" ? "fw.editor.discardReload" : guardKind === "switch" ? "fw.editor.discardSwitch" : "fw.editor.discardClose")}</button>
          {guardKind !== "close" && (
            <button type="button" className="btn" data-autofocus aria-describedby={guardHintId}
              onClick={() => updateGuard(null)} disabled={saving}>{t("fw.editor.keepEditing")}</button>
          )}
        </>}
      >
        <p id={guardHintId} className="fw-editor-guard-message">{guardHint}</p>
      </Dialog>
    </>
  );
}
