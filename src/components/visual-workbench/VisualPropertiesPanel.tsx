import { useEffect, useRef, useState } from "react";
import { ChevronRight, ExternalLink, SlidersHorizontal, Trash2 } from "lucide-react";
import { Dialog, Select, StatusBadge } from "../ui";
import VisualTemplateOriginDetails from "./VisualTemplateOriginDetails";
import { TaskExecutionButton } from "../../workbench/creative/development/TaskExecutionButton";
import { ScreenshotTaskEvidenceButton } from "./ScreenshotTaskEvidence";
import ScreenshotEvidenceReceiptButton from "./ScreenshotEvidenceReceipt";
import { collabVisualLinkTargets, type VisualDocument, type VisualLink, type VisualLinkTarget } from "../../lib/collab";
import { errorMessage } from "../../lib/errors";
import {
  KIND_LABEL,
  LINK_KIND_LABEL,
  RELATION_LABEL,
  formatTime,
  linkStatusLabel,
} from "./visual-workbench-model";

const statusLabels: Record<string, string> = {
  draft: "草稿", published: "已发布", archived: "已归档",
};
const authorLabels: Record<string, string> = {
  manual: "人工创作", ai_generated: "AI 生成", ai_assisted: "AI 辅助",
  agent_authored: "Agent 创作", imported: "导入",
};

export interface VisualPropertiesPanelProps {
  selected: VisualDocument | null;
  workspaceProjectId: string;
  links: VisualLink[];
  archived: boolean;
  linksBusy: boolean;
  linkKind: VisualLink["targetKind"];
  linkTarget: string;
  linkRelation: VisualLink["relation"];
  onLinkKind: (value: VisualLink["targetKind"]) => void;
  onLinkTarget: (value: string) => void;
  onLinkRelation: (value: VisualLink["relation"]) => void;
  onAddLink: () => void;
  onRemoveLink: (id: string) => void;
  onCollapse: () => void;
  onCreateScreenshotIssue?: () => void;
  onOpenLinkTarget?: (target: VisualLinkTarget, signal: AbortSignal) => boolean | Promise<boolean>;
}

export default function VisualPropertiesPanel({
  selected,
  workspaceProjectId,
  links,
  archived,
  linksBusy,
  linkKind,
  linkTarget,
  linkRelation,
  onLinkKind,
  onLinkTarget,
  onLinkRelation,
  onAddLink,
  onRemoveLink,
  onCollapse,
  onCreateScreenshotIssue,
  onOpenLinkTarget,
}: VisualPropertiesPanelProps) {
  const [targetDetail, setTargetDetail] = useState<VisualLinkTarget | null>(null);
  const [openingTarget, setOpeningTarget] = useState(false);
  const [navigationError, setNavigationError] = useState("");
  const navigationAttempt = useRef(0);
  const navigationAbort = useRef<AbortController | null>(null);

  useEffect(() => () => {
    navigationAttempt.current += 1;
    navigationAbort.current?.abort();
  }, [selected?.id]);

  function closeTarget() {
    navigationAttempt.current += 1;
    navigationAbort.current?.abort();
    navigationAbort.current = null;
    setTargetDetail(null);
    setOpeningTarget(false);
    setNavigationError("");
  }

  async function navigateToTarget() {
    if (!targetDetail || !onOpenLinkTarget || openingTarget) return;
    const attempt = ++navigationAttempt.current;
    const controller = new AbortController();
    navigationAbort.current = controller;
    setOpeningTarget(true);
    setNavigationError("");
    try {
      if (await onOpenLinkTarget(targetDetail, controller.signal) && navigationAttempt.current === attempt) {
        closeTarget();
      }
    } catch (reason) {
      if (navigationAttempt.current === attempt) setNavigationError(errorMessage(reason));
    } finally {
      if (navigationAttempt.current === attempt) {
        navigationAbort.current = null;
        setOpeningTarget(false);
      }
    }
  }
  useEffect(() => {
    setTargetDetail((current) => current
      ? links.find((link) => link.targetId === current.id && link.targetKind === current.kind)?.target ?? null
      : null);
  }, [selected?.id, links]);

  return (
    <aside className="vwb-side vwb-right" aria-label="对象属性与关联">
      <div className="vwb-side-head">
        <strong><SlidersHorizontal size={14} aria-hidden="true" />对象与关联</strong>
        <button
          className="btn ghost small"
          onClick={onCollapse}
          aria-label="折叠属性栏"
        >
          <ChevronRight size={14} />
        </button>
      </div>
      {selected ? (
        <>
          <div className="vwb-inspector-heading">
            <span className="vwb-muted">当前画布</span>
            <strong>{selected.title}</strong>
          </div>
          <dl className="vwb-props">
            <dt>类型</dt>
            <dd>{KIND_LABEL[selected.kind] ?? selected.kind}</dd>
            <dt>状态</dt>
            <dd><StatusBadge tone={selected.status === "published" ? "success" : "neutral"} size="sm">
              {statusLabels[selected.status] ?? selected.status}
            </StatusBadge></dd>
            <dt>版本</dt>
            <dd>
              v{selected.version} · 修订 {selected.revision}
            </dd>
            <dt>来源</dt>
            <dd>{authorLabels[selected.authoringMode] ?? selected.authoringMode}</dd>

            <dt>更新</dt>
            <dd>{formatTime(selected.updatedAt)}</dd>
          </dl>
          {selected.templateOrigin && (
            <div className="vwb-origin-card">
              <strong>创建模板</strong>
              <VisualTemplateOriginDetails key={selected.id} origin={selected.templateOrigin} />
            </div>
          )}
          <div className="vwb-links-head">
            <strong>业务关联</strong>
            <span className="vwb-muted">{links.length}</span>
          </div>
          {selected.kind === "bug_annotation" && !archived && onCreateScreenshotIssue && (
            <div className="vwb-link-form">
              <button type="button" className="btn small" disabled={linksBusy}
                onClick={onCreateScreenshotIssue}>新建 Bug 并关联截图</button>
              <p className="vwb-muted">先完成标注保存，再查重创建 Bug；已有 Bug 或任务可在下方关联，选择「证据」。不会自动派发任务。</p>
            </div>
          )}
          {links.length ? (
            <ul className="vwb-link-list">
              {links.map((link) => {
                const scopedEvidence = selected.kind === "bug_annotation" && link.relation === "evidence_for"
                  && link.documentId === selected.id && link.workspaceProjectId === workspaceProjectId
                  && link.target?.kind === link.targetKind && link.target.id === link.targetId;
                const scopedTask = scopedEvidence && link.targetKind === "task";
                return <li key={link.id} className="vwb-link">
                  <div className="vwb-link-main">
                    <strong>{link.target?.name ?? "目标不可用"}</strong>
                    <span className="vwb-link-target">
                      {LINK_KIND_LABEL[link.targetKind]}{link.target?.status ? ` · ${linkStatusLabel(link.targetKind, link.target.status)}` : ""}
                    </span>
                    <span className="vwb-muted">
                      {RELATION_LABEL[link.relation] ?? link.relation}
                    </span>
                    {scopedTask && link.target && <TaskExecutionButton workspaceProjectId={workspaceProjectId} taskId={link.targetId}
                      title={link.target.name} readOnly={archived || selected.status === "archived"} disabled={linksBusy} />}
                  </div>
                  {link.target ? (
                    <button type="button" className="btn ghost small" onClick={() => {
                      closeTarget();
                      setTargetDetail(link.target ?? null);
                    }}
                      aria-label={`打开 ${link.target.name} 详情`}>
                      <ExternalLink size={13} />
                    </button>
                  ) : null}
                  {!archived ? (
                    <button
                      className="btn ghost small"
                      onClick={() => onRemoveLink(link.id)}
                      disabled={linksBusy}
                      aria-label={`移除关联 ${link.targetId}`}
                    >
                      <Trash2 size={13} />
                    </button>
                  ) : null}
                  {scopedEvidence && <div className="vwb-link-evidence">
                    <ScreenshotEvidenceReceiptButton workspaceProjectId={workspaceProjectId}
                      planningProjectId={selected.projectId} documentId={selected.id}
                      linkId={link.id} targetKind={link.targetKind} targetId={link.targetId} disabled={linksBusy}
                      readOnly={archived || selected.status === "archived"} />
                  </div>}
                  {scopedTask && <div className="vwb-link-evidence">
                    <ScreenshotTaskEvidenceButton key={JSON.stringify([selected.id, workspaceProjectId, link.targetId])}
                      workspaceProjectId={workspaceProjectId} taskId={link.targetId} disabled={linksBusy} />
                  </div>}
                </li>;
              })}
            </ul>
          ) : (
            <div className="vwb-muted">还没有业务关联。</div>
          )}
          {!archived ? (
            <div className="vwb-link-form">
              <Select
                size="sm"
                value={linkKind}
                onChange={(value) => onLinkKind(value as VisualLink["targetKind"])}
                options={(Object.keys(LINK_KIND_LABEL) as VisualLink["targetKind"][]).map(
                  (value) => ({ value, label: LINK_KIND_LABEL[value] }),
                )}
                ariaLabel="关联对象类型"
              />
              <LinkTargetPicker key={`${selected.id}:${linkKind}`}
                workspaceProjectId={workspaceProjectId} kind={linkKind} value={linkTarget} onChange={onLinkTarget} />
              <Select
                size="sm"
                value={linkRelation}
                onChange={(value) => onLinkRelation(value as VisualLink["relation"])}
                options={(Object.keys(RELATION_LABEL) as VisualLink["relation"][]).map(
                  (value) => ({ value, label: RELATION_LABEL[value] }),
                )}
                ariaLabel="关联关系"
              />
              <button className="btn small" onClick={onAddLink} disabled={linksBusy || !linkTarget.trim()}>
                添加关联
              </button>
            </div>
          ) : null}
        </>
      ) : (
        <div className="vwb-muted">选择画布后查看类型、版本与业务关联。</div>
      )}
      {targetDetail && <Dialog open onClose={closeTarget} title="关联对象详情" size="sm"
        footer={onOpenLinkTarget ? (
          <button type="button" className="btn" disabled={openingTarget} onClick={() => void navigateToTarget()}>
            {openingTarget ? "正在打开…" : "前往原始详情"}
          </button>
        ) : undefined}>
        <dl className="vwb-props">
          <dt>名称</dt><dd>{targetDetail.name}</dd>
          <dt>类型</dt><dd>{LINK_KIND_LABEL[targetDetail.kind]}</dd>
          <dt>状态</dt><dd>{linkStatusLabel(targetDetail.kind, targetDetail.status)}</dd>
          <dt>ID</dt><dd>{targetDetail.id}</dd>
          {targetDetail.description && <><dt>说明</dt><dd>{targetDetail.description}</dd></>}
        </dl>
        {navigationError && <p className="vwb-error" role="alert">{navigationError}</p>}
      </Dialog>}
    </aside>
  );
}

function LinkTargetPicker({ workspaceProjectId, kind, value, onChange }: {
  workspaceProjectId: string;
  kind: VisualLink["targetKind"];
  value: string;
  onChange: (value: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [reload, setReload] = useState(0);
  const [results, setResults] = useState<VisualLinkTarget[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(true);
  useEffect(() => {
    let active = true;
    setBusy(true);
    setResults([]);
    setError("");
    const timer = setTimeout(() => {
      void collabVisualLinkTargets(workspaceProjectId, kind, query.trim() || undefined).then(
        (data) => { if (active) { setResults(data); setBusy(false); } },
        (reason) => { if (active) { setError(errorMessage(reason)); setBusy(false); } },
      );
    }, query.trim() ? 180 : 0);
    return () => { active = false; clearTimeout(timer); };
  }, [workspaceProjectId, kind, query, reload]);

  return <>
    <input type="search" className="input small" value={query} onChange={(event) => {
      onChange("");
      setQuery(event.target.value);
    }} placeholder="搜索关联对象" aria-label="搜索关联对象" />
    {busy ? <p className="vwb-muted" role="status">正在查找对象…</p>
      : error ? <div role="alert">无法查找对象：{error}
        <button type="button" className="btn small" onClick={() => setReload((n) => n + 1)}>重试</button>
      </div>
      : results.length ? <Select size="sm" value={value} onChange={onChange} ariaLabel="选择目标对象"
        placeholder="选择目标对象" options={results.map((target) => ({
          value: target.id, label: target.status ? `${target.name} · ${linkStatusLabel(kind, target.status)}` : target.name,
        }))} />
      : <p className="vwb-muted" role="status">没有匹配的关联对象</p>}
  </>;
}
