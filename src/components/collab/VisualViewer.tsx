//! 协作中心 · 统一可视化工作台。
//!
//! 预览：GraphPreview / PrototypeInteractionSimulator / ImageRenderer（只读）；
//! 编辑：GraphEditor / PrototypeEditor / ImageAnnotator；
//! 版本：列表、对比、恢复（恢复生成新版本，不删历史）。
//!
//! 所有内容来自结构化 `sourceContent`，不执行 HTML/JS；高亮/编辑均走 IPC。

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeftRight,
  ChevronLeft,
  Download,
  History,
  Loader2,
  Pencil,
  Eye,
} from "lucide-react";
import { EmptyState, StatusBadge } from "../ui";
import {
  collabVisualCompare,
  collabVisualExport,
  collabVisualRestore,
  collabVisualVersions,
  type VisualDiff,
  type VisualDocument,
  type VisualVersion,
} from "../../lib/collab";
import { errorMessage } from "../../lib/errors";
import GraphPreview from "./editors/GraphPreview";
import GraphEditor from "./editors/GraphEditor";
import PrototypeEditor from "./editors/PrototypeEditor";
import PrototypeInteractionSimulator from "./editors/PrototypeInteractionSimulator";
import ImageAnnotator from "./editors/ImageAnnotator";
import ImageRenderer from "./editors/ImageRenderer";
import { isGraphKind } from "./editors/graph-types";
import { parsePrototype } from "./editors/prototype-types";
import { useVisualDraftGuard } from "./useVisualDraftGuard";
import type { ReadVisualEditSession, VisualDraftSnapshot, VisualEditGuard } from "./editors/visual-edit-session";

const KIND_LABEL: Record<string, string> = {
  flowchart: "流程图",
  architecture: "架构图",
  dataflow: "数据流图",
  prototype: "交互式原型",
  bug_annotation: "Bug 标注",
  static_image: "静态图片",
  diff: "版本对比",
};

const AUTHORING_LABEL: Record<string, string> = {
  manual: "人工创作",
  ai_generated: "AI 生成",
  ai_assisted: "AI 辅助",
  agent_authored: "Agent 创作",
  imported: "导入",
};

function toneForStatus(status: string) {
  if (["published", "approved", "verified", "completed"].includes(status)) return "success" as const;
  if (["archived", "closed"].includes(status)) return "neutral" as const;
  if (["draft", "open"].includes(status)) return "info" as const;
  return "warning" as const;
}

export default function VisualViewer({
  doc,
  onUpdate,
  readOnly = false,
  fitGraphPreview = false,
  registerEditGuard,
}: {
  doc: VisualDocument;
  onUpdate?: (doc: VisualDocument) => void;
  /** 归档项目只读：隐藏编辑/恢复，仅保留预览、版本查看与导出。 */
  readOnly?: boolean;
  fitGraphPreview?: boolean;
  registerEditGuard?: (guard: VisualEditGuard | null) => void;
}) {
  const [tab, setTab] = useState<"preview" | "edit" | "versions">("preview");
  const [editorOpened, setEditorOpened] = useState(false);
  const [draftPreview, setDraftPreview] = useState<VisualDraftSnapshot | null>(null);
  const [historyCache, setHistoryCache] = useState<{ key: string; items: VisualVersion[] } | null>(null);
  const [versionsLoading, setVersionsLoading] = useState(false);
  const historyKey = `${doc.id}:${doc.version}`;
  const versions = historyCache?.key === historyKey ? historyCache.items : [];
  const historyCacheRef = useRef(historyCache);
  historyCacheRef.current = historyCache;
  const sessionReader = useRef<ReadVisualEditSession | null>(null);
  const registerEditSession = useCallback((read: ReadVisualEditSession | null) => { sessionReader.current = read; }, []);
  const readSession = useCallback(() => sessionReader.current, []);
  const { ask, dialog } = useVisualDraftGuard(readSession);
  const actionBusy = useRef(false);
  const protect: VisualEditGuard = useCallback(async (action) => {
    if (actionBusy.current) return { proceed: false };
    const decision = await ask(action);
    if (decision.proceed && decision.document) setDraftPreview(null);
    return decision;
  }, [ask]);
  useLayoutEffect(() => {
    registerEditGuard?.(protect);
    return () => registerEditGuard?.(null);
  }, [registerEditGuard, protect]);
  const [diff, setDiff] = useState<VisualDiff | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [fromV, setFromV] = useState(1);
  const [toV, setToV] = useState(1);

  const isGraph = isGraphKind(doc.kind);
  const isPrototype = doc.kind === "prototype";
  const isImage = doc.kind === "bug_annotation" || doc.kind === "static_image";
  const canEdit = !readOnly && (isGraph || isPrototype || doc.kind === "bug_annotation");
  const previewSource = draftPreview?.sourceContent ?? doc.sourceContent;
  const prototypePreview = useMemo(() => isPrototype ? parsePrototype(previewSource) : null, [isPrototype, previewSource]);

  useEffect(() => {
    setTab("preview");
    setEditorOpened(false);
    setDraftPreview(null);
    setHistoryCache(null);
    setDiff(null);
    setError("");
  }, [doc.id, readOnly]);

  useEffect(() => {
    if (!canEdit && tab === "edit") setTab("preview");
  }, [canEdit, tab]);

  useEffect(() => {
    if (tab !== "versions" || historyCacheRef.current?.key === historyKey) return;
    let active = true;
    setVersionsLoading(true);
    setDiff(null);
    setError("");
    void collabVisualVersions(doc.id).then(
      (page) => {
        if (!active) return;
        setHistoryCache({ key: historyKey, items: page.items });
        setFromV(Math.max(1, doc.version - 1));
        setToV(doc.version);
        setVersionsLoading(false);
      },
      (error) => { if (active) { setError(errorMessage(error)); setVersionsLoading(false); } },
    );
    return () => { active = false; };
  }, [tab, historyKey, doc.id, doc.version]);

  const openPreview = () => {
    const session = sessionReader.current?.();
    setDraftPreview(session?.dirty ? session.readDraft() : null);
    setTab("preview");
  };

  const compare = async () => {
    setBusy(true);
    setError("");
    try {
      setDiff(await collabVisualCompare(doc.id, fromV, toV));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const restore = async (version: number) => {
    if (readOnly) return;
    const result = await protect("恢复历史版本");
    if (!result.proceed || actionBusy.current) return;
    actionBusy.current = true;
    setBusy(true);
    setError("");
    try {
      const next = await collabVisualRestore(doc.id, version, result.document?.revision ?? doc.revision);
      setDraftPreview(null);
      onUpdate?.(next);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      actionBusy.current = false;
      setBusy(false);
    }
  };

  const exportFile = async (format: "svg" | "json" = isGraph ? "svg" : "json") => {
    if (actionBusy.current || !(await ask("导出画布", "export")).proceed || actionBusy.current) return;
    actionBusy.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await collabVisualExport(doc.id, format);
      const blob = new Blob([result.content], {
        type: format === "svg" ? "image/svg+xml" : "application/json",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = result.filename;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      actionBusy.current = false;
      setBusy(false);
    }
  };

  const saved = (next: VisualDocument) => {
    setDraftPreview(null);
    onUpdate?.(next);
  };

  return (
    <div className="collab-visual-viewer">
      <div className="collab-visual-head">
        <div className="collab-visual-title">
          <strong>{doc.title}</strong>
          <StatusBadge tone={toneForStatus(doc.status)} size="sm">
            {KIND_LABEL[doc.kind] ?? doc.kind}
          </StatusBadge>
          <StatusBadge tone={doc.authoringMode === "manual" ? "neutral" : "info"} size="sm">
            {AUTHORING_LABEL[doc.authoringMode] ?? doc.authoringMode}
          </StatusBadge>
          <span className="collab-muted">v{doc.version}</span>
        </div>
        <div className="collab-viewer-actions" role="group" aria-label="可视化编辑模式">
          <button type="button" className="btn ghost small" aria-pressed={tab === "preview"} onClick={openPreview}>
            <Eye size={14} /> 预览
          </button>
          {canEdit && (
            <button type="button" className="btn ghost small" aria-pressed={tab === "edit"} onClick={() => { setEditorOpened(true); setTab("edit"); }} disabled={busy}>
              <Pencil size={14} /> 编辑
            </button>
          )}
          <button type="button" className="btn ghost small" aria-pressed={tab === "versions"} onClick={() => setTab("versions")}>
            <History size={14} /> 版本
          </button>
          <button className="btn ghost small" onClick={() => void exportFile()} disabled={busy}>
            <Download size={14} /> 导出
          </button>
        </div>
      </div>
      {error ? <div className="collab-inline-error" role="alert">{error}</div> : null}
      {dialog}

      {editorOpened && canEdit ? (
        <div className="collab-visual-body" hidden={tab !== "edit"} inert={busy} style={tab !== "edit" ? { display: "none" } : undefined}>
          {isGraph ? <GraphEditor doc={doc} onSaved={saved} onError={setError}
            registerEditSession={registerEditSession} requestExport={exportFile} />
            : isPrototype ? <PrototypeEditor doc={doc} onSaved={saved} onError={setError}
              registerEditSession={registerEditSession} requestExport={exportFile} />
              : <ImageAnnotator doc={doc} onSaved={saved} onError={setError} registerEditSession={registerEditSession} />}
        </div>
      ) : null}

      {tab === "preview" ? (
        <div className="collab-visual-body">
          {draftPreview && <p className="collab-muted" role="status">正在预览未保存草稿</p>}
          {isGraph ? (
            <GraphPreview key={doc.id} sourceContent={previewSource} fitContent={fitGraphPreview} />
          ) : prototypePreview ? (
            <PrototypeInteractionSimulator
              docId={doc.id}
              content={prototypePreview}
              serverBacked={!draftPreview}
            />
          ) : isImage ? (
            <ImageRenderer doc={draftPreview ? { ...doc, sourceContent: previewSource } : doc}
              previewImage={draftPreview?.previewImage} />
          ) : doc.kind === "diff" ? (
            <pre className="collab-source-json">{doc.sourceContent}</pre>
          ) : (
            <EmptyState title="不支持的可视化类型" hint="该文档没有可用的渲染器。" />
          )}
        </div>
      ) : tab === "versions" ? (
        <div className="collab-versions">
          <div className="collab-version-compare">
            <label>
              从
              <input
                type="number"
                min={1}
                max={doc.version}
                value={fromV}
                onChange={(e) => setFromV(Number(e.target.value))}
                className="input small"
              />
            </label>
            <ArrowLeftRight size={14} />
            <label>
              到
              <input
                type="number"
                min={1}
                max={doc.version}
                value={toV}
                onChange={(e) => setToV(Number(e.target.value))}
                className="input small"
              />
            </label>
            <button className="btn small" onClick={() => void compare()} disabled={busy || versionsLoading}>
              对比
            </button>
          </div>
          {diff ? (
            <div className="collab-diff">
              <div className="collab-muted">{diff.summary}</div>
              {diff.items.map((item, i) => (
                <div key={`${item.path}-${i}`} className="collab-diff-row">
                  <StatusBadge
                    tone={item.change === "added" ? "success" : item.change === "removed" ? "danger" : "warning"}
                    size="sm"
                  >
                    {item.change}
                  </StatusBadge>
                  <span className="collab-diff-path">{item.path}</span>
                  <span className="collab-diff-value">
                    {item.before ?? "—"} → {item.after ?? "—"}
                  </span>
                </div>
              ))}
            </div>
          ) : null}
          <div className="collab-version-list">
            {versionsLoading && !versions.length ? <Loader2 size={16} className="spin" /> : null}
            {versions.map((v) => (
              <div key={v.id} className="collab-version-row">
                <span className="collab-version-tag">v{v.version}</span>
                <span className="collab-version-summary">{v.changeSummary || "无说明"}</span>
                <span className="collab-muted">{AUTHORING_LABEL[v.authoringMode] ?? v.authoringMode}</span>
                <span className="collab-muted">{v.createdAt.slice(0, 19).replace("T", " ")}</span>
                <button className="btn ghost small" onClick={() => void restore(v.version)} disabled={busy || readOnly || v.version === doc.version}>
                  恢复
                </button>
              </div>
            ))}
            {!versions.length && !versionsLoading ? <EmptyState title="暂无版本记录" hint="第一次修改后会生成版本快照。" /> : null}
          </div>
          <button className="btn ghost small collab-back" onClick={openPreview}>
            <ChevronLeft size={14} /> 返回预览
          </button>
        </div>
      ) : null}
    </div>
  );
}
