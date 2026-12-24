import { useEffect, useMemo, useRef } from "react";
import { Plus, Route, Trash2 } from "lucide-react";
import { ConfirmDialog, EmptyState, Select, type SelectOption } from "../../../components/ui";
import type { CreativeModuleProps } from "../types";
import { PLOTLINE_KINDS, PLOTLINE_KIND_LABELS, PLOTLINE_STATUSES, PLOTLINE_STATUS_LABELS, type PlotlineKind, type PlotlineStatus, type NovelStoryPlanningSnapshot } from "./storyPlanning";
import { Field } from "./shared";
import { usePlotlineEditor } from "./usePlotlineEditor";
import { planningReferencesRemoved } from "./planningReferenceImpact";
import { collectPlotlineNodes, PlotlineLinkedNodes } from "./PlotlineLinkedNodes";
import { usePlanningLinkGuard } from "./usePlanningLinkGuard";
import { plotlineChoiceLabels } from "./plotlineLabels";

const PLOTLINE_KIND_OPTIONS: SelectOption<PlotlineKind>[] = PLOTLINE_KINDS.map((value) => ({
  value,
  label: PLOTLINE_KIND_LABELS[value],
}));
const PLOTLINE_STATUS_OPTIONS: SelectOption<PlotlineStatus>[] = PLOTLINE_STATUSES.map((value) => ({
  value,
  label: PLOTLINE_STATUS_LABELS[value],
}));
export function PlotlineBoard({
  projectId,
  snapshot,
  archived,
  refresh,
  onNotice,
  onDirtyChange,
  initialPlotlineId, onPlotlineOpened, onOpenOutlineNode,
}: {
  projectId: string;
  snapshot: NovelStoryPlanningSnapshot;
  archived: boolean;
  refresh: () => Promise<void>;
  onNotice: CreativeModuleProps["onNotice"];
  onDirtyChange?: (dirty: boolean) => void;
  initialPlotlineId?: string | null; onPlotlineOpened?: () => void;
  onOpenOutlineNode?: (nodeId: string, plotlineId: string, isCurrent: () => boolean) => void;
}) {
  const projectPlotlines = useMemo(() => snapshot.plotlines.filter(row => row.projectId === projectId), [projectId, snapshot.plotlines]);
  const lineLabels = useMemo(() => plotlineChoiceLabels(projectPlotlines), [projectPlotlines]);
  const {
    plotlines, selected, selectedId, creating, draft, setDraft, errors, saving, saveError,
    deleteTarget, cancelDelete, select, startNew, save, confirmDelete, movePlotline,
    askDelete, discardPlotlineEdits, dirty, conflict, missingVersion,
  } = usePlotlineEditor({ projectId, snapshot: { ...snapshot, plotlines: projectPlotlines }, archived, refresh, onNotice, onDirtyChange });
  const linkedNodes = useMemo(() => collectPlotlineNodes(projectId, snapshot.nodes, snapshot.nodePlotlines),
    [projectId, snapshot.nodes, snapshot.nodePlotlines]);
  const blocked = archived || saving || missingVersion;
  const navigationBlocked = dirty || creating || saving || Boolean(deleteTarget) || conflict;
  const guard = usePlanningLinkGuard(selectedId, navigationBlocked);
  const heading = useRef<HTMLHeadingElement>(null);
  function openLinkedNode(nodeId: string) {
    if (!selected || navigationBlocked || !onOpenOutlineNode) return;
    onOpenOutlineNode(nodeId, selected.id, guard());
  }
  useEffect(() => {
    if (!initialPlotlineId || dirty || saving || conflict) return;
    const row = plotlines.find(item => item.id === initialPlotlineId && item.projectId === projectId);
    if (row) {
      if (row.id !== selectedId) { select(row); return; }
      heading.current?.focus();
    } else onNotice("info", "当前项目已找不到这条剧情线。");
    onPlotlineOpened?.();
  }, [initialPlotlineId, dirty, saving, conflict, plotlines, projectId, selectedId, select, onNotice, onPlotlineOpened]);

  return (
    <div className="novel-planning-body">
      <div className="novel-planning-lead novel-planning-lead-row">
        <div>
          <h2>剧情线</h2>
          <p className="novel-meta">
            主线与支线独立于大纲树；节点可以同时属于多条剧情线，删除剧情线不删除节点。
          </p>
        </div>
        <button
          type="button"
          className={
            plotlines.length === 0 && !creating
              ? "novel-btn novel-btn-ghost"
              : "novel-btn"
          }
          disabled={blocked || dirty || conflict}
          onClick={startNew}
        >
          <Plus size={14} /> 新建剧情线
        </button>
      </div>
      {conflict && <div className="novel-banner novel-banner-error" role="alert">剧情线数据已变化，草稿已保留；请复制需要的内容，重新读取并放弃修改后再编辑。</div>}
      {missingVersion && <div className="novel-banner novel-banner-error" role="alert">未取得剧情线版本，请重新读取。</div>}
      {(saveError || conflict || missingVersion) && <button type="button" className="novel-btn-ghost" disabled={saving} onClick={() => void refresh()}>重新读取剧情线（保留草稿）</button>}
      {saveError && <div className="novel-banner novel-banner-error" role="alert">{saveError}</div>}

      {plotlines.length === 0 && !creating ? (
        <EmptyState
          size="lg"
          framed
          icon={<Route size={22} />}
          title="还没有剧情线"
          hint="剧情线是跨多个大纲节点持续推进的叙事轨迹（主线、支线、人物线、悬念线）。先把主线写清楚，再按需要补其他线；删除剧情线不会删除节点。"
          action={
            <button type="button" className="novel-btn" disabled={blocked || dirty || conflict} onClick={startNew}>
              新建第一条剧情线
            </button>
          }
        />
      ) : (
        <div className="novel-planning-grid">
          <div className="novel-outline-pane" aria-label="剧情线列表">
            {plotlines.length === 0 ? (
              <p className="novel-muted">正在编辑新剧情线…</p>
            ) : (
              <ul className="novel-list">
                {plotlines.map((plotline) => (
                  <li key={plotline.id}>
                    <button
                      type="button"
                      data-plotline-id={plotline.id}
                      className={`novel-planning-list-row${plotline.id === selectedId ? " is-active" : ""}`}
                      disabled={saving || dirty || conflict}
                      onClick={() => select(plotline)}
                    >
                      <span className="novel-row-main">
                        <span className="novel-row-line">
                          <span className="novel-row-name">{lineLabels.get(plotline.id)}</span>
                          <span className="novel-row-status" data-status={plotline.status}>
                            {PLOTLINE_STATUS_LABELS[plotline.status]}
                          </span>
                        </span>
                        <span className="novel-row-meta">
                          {PLOTLINE_KIND_LABELS[plotline.kind]} · {linkedNodes.get(plotline.id)?.length ?? 0} 个节点
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          {draft && (
            <div className="novel-outline-editor">
              <div className="novel-section-head">
                <h3 className="novel-section-title" ref={heading} tabIndex={-1}>
                  {creating ? "新建剧情线" : archived ? "查看剧情线" : "编辑剧情线"}
                </h3>
              </div>
              <Field label="名称" htmlFor="plotline-name">
                <input
                  id="plotline-name"
                  className="novel-input"
                  value={draft.name}
                  disabled={blocked}
                  aria-invalid={Boolean(errors.name)}
                  onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                />
                {errors.name && <span className="novel-field-error">{errors.name}</span>}
              </Field>
              <div className="novel-field-grid">
                <Field label="类型">
                  <Select
                    ariaLabel="剧情线类型"
                    value={draft.kind}
                    options={PLOTLINE_KIND_OPTIONS}
                    disabled={blocked}
                    onChange={(kind) => setDraft({ ...draft, kind })}
                  />
                </Field>
                <Field label="状态">
                  <Select
                    ariaLabel="剧情线状态"
                    value={draft.status}
                    options={PLOTLINE_STATUS_OPTIONS}
                    disabled={blocked}
                    onChange={(status) => setDraft({ ...draft, status })}
                  />
                </Field>
              </div>
              <Field label="核心问题" htmlFor="plotline-question" hint="这条线持续追问什么？">
                <textarea
                  id="plotline-question"
                  className="novel-textarea"
                  value={draft.coreQuestion}
                  disabled={blocked}
                  onChange={(event) => setDraft({ ...draft, coreQuestion: event.target.value })}
                />
              </Field>
              <Field label="摘要" htmlFor="plotline-summary">
                <textarea
                  id="plotline-summary"
                  className="novel-textarea novel-textarea-lg"
                  value={draft.summary}
                  disabled={blocked}
                  onChange={(event) => setDraft({ ...draft, summary: event.target.value })}
                />
              </Field>
              <div className="novel-form-actions">
                <button type="button" className="novel-btn" disabled={blocked || conflict} onClick={() => void save()}>
                  {saving ? "保存中…" : creating ? "创建剧情线" : "保存剧情线"}
                </button>
                {!creating && selected && (
                  <>
                    <button
                      type="button"
                      className="novel-btn-ghost"
                      disabled={blocked || dirty || conflict}
                      onClick={() => void movePlotline(-1)}
                    >
                      上移
                    </button>
                    <button
                      type="button"
                      className="novel-btn-ghost"
                      disabled={blocked || dirty || conflict}
                      onClick={() => void movePlotline(1)}
                    >
                      下移
                    </button>
                    <button
                      type="button"
                      className="novel-btn-ghost is-danger"
                      disabled={blocked || dirty || conflict}
                      onClick={() => void askDelete(selected.id)}
                    >
                      <Trash2 size={14} /> 删除
                    </button>
                  </>
                )}
                <button type="button" className="novel-btn-ghost" disabled={saving} onClick={discardPlotlineEdits}>放弃修改</button>
              </div>
              {!creating && selected && (
                <PlotlineLinkedNodes key={selected.id} rows={linkedNodes.get(selected.id) ?? []}
                  dirty={dirty} navigationBlocked={navigationBlocked}
                  onOpen={onOpenOutlineNode && openLinkedNode} />
              )}
            </div>
          )}
        </div>
      )}
      <ConfirmDialog
        open={Boolean(deleteTarget) && !saving}
        title="删除剧情线？"
        danger
        confirmLabel="删除剧情线"
        detail={deleteTarget && `「${deleteTarget.target.name}」会移除 ${deleteTarget.impact.nodeLinksRemoved} 个节点关联。保留 ${deleteTarget.impact.weakThreadLinksPreserved} 个伏笔弱引用并标为失效。${planningReferencesRemoved(deleteTarget.impact, deleteTarget.currentReferences)}场景、时间事件、节点与正文保留。`}
        onCancel={cancelDelete}
        onConfirm={() => void confirmDelete()}
      />
    </div>
  );
}
