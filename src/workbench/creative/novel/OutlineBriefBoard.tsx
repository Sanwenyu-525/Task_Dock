import { useEffect, useMemo, useRef, useState } from "react";
import { ListTree, Plus, Trash2 } from "lucide-react";
import { ConfirmDialog, DataCard, EmptyState, SearchField, Select, WorkspaceState, type SelectOption } from "../../../components/ui";
import type { CreativeModuleProps } from "../types";
import type { NovelChapterSummary } from "./types";
import { planningReferencesRemoved } from "./planningReferenceImpact";
import { outlineBriefRemovalCounts, type OutlineDeleteImpact } from "./outlineIpc";
import { OUTLINE_NODE_KINDS, OUTLINE_NODE_KIND_LABELS, OUTLINE_NODE_STATUSES, OUTLINE_NODE_STATUS_LABELS, PLOTLINE_KIND_LABELS, buildOutlineTree, type NovelOutlineNode, type NovelStoryPlanningSnapshot, type OutlineNodeKind, type OutlineNodeStatus } from "./storyPlanning";
import { Field } from "./shared";
import { useOutlineEditor } from "./useOutlineEditor";
import { usePlanningLinkGuard } from "./usePlanningLinkGuard";
import { plotlineChoiceLabels } from "./plotlineLabels";
import { OutlineChapterAction } from "./OutlineChapterAction";
import { OutlineTargetChapter } from "./OutlineTargetChapter";
import { OutlineBriefTree } from "./OutlineBriefTree";
import { OutlineBriefEditor } from "./OutlineBriefEditor";
import { OutlineSceneReferences } from "./WorldviewSceneReferences";

const KIND_OPTIONS: SelectOption<OutlineNodeKind>[] = OUTLINE_NODE_KINDS.map((value) => ({
  value,
  label: OUTLINE_NODE_KIND_LABELS[value],
}));
const NODE_STATUS_OPTIONS: SelectOption<OutlineNodeStatus>[] = OUTLINE_NODE_STATUSES.map(
  (value) => ({ value, label: OUTLINE_NODE_STATUS_LABELS[value] }),
);
function descendantIds(nodes: NovelOutlineNode[], nodeId: string): Set<string> {
  const children = new Map<string, string[]>();
  for (const node of nodes) {
    if (!node.parentId) continue;
    const list = children.get(node.parentId) ?? [];
    list.push(node.id);
    children.set(node.parentId, list);
  }
  const result = new Set<string>();
  const stack = [...(children.get(nodeId) ?? [])];
  while (stack.length > 0) {
    const current = stack.pop()!;
    result.add(current);
    stack.push(...(children.get(current) ?? []));
  }
  return result;
}

function outlineBriefRemovalText(impact: OutlineDeleteImpact["impact"]): string {
  const { refs, versions, complete } = outlineBriefRemovalCounts(impact);
  if (!complete) {
    const known = [refs === null ? "" : `${refs} 条企划字段引用`, versions === null ? "" : `${versions} 条引用版本记录`].filter(Boolean);
    return `企划引用及版本记录也会随节点删除。${known.length ? `已核实：${known.join("、")}。` : ""}当前删除预览未提供完整企划引用影响，无法核实其余数量（不代表 0 条）。为保护资料，请重新获取预览；如仍缺少影响，请更新桌面端。企划原文保留。`;
  }
  return `另将删除 ${refs} 条企划字段引用和 ${versions} 条引用版本记录；企划原文保留。`;
}

// ── 大纲 ────────────────────────────────────────────────────────────

export function OutlineBriefBoard({
  projectId,
  snapshot,
  chapters,
  volumes,
  volumeError,
  archived,
  refresh,
  onNotice,
  onGoPlotlines,
  onReturnToProgress,
  sourcePlotline,
  sourceChapter,
  onOpenPlotline,
  onDirtyChange,
  openManuscriptChapter,
  navigateTo,
  onOpenScene,
  refreshing,
  initialNodeId,
  initialChapter,
  onNodeOpened,
}: {
  projectId: string;
  snapshot: NovelStoryPlanningSnapshot;
  chapters: NovelChapterSummary[];
  volumes: Array<{ id: string; title: string; sortOrder: number }>;
  volumeError: string | null;
  archived: boolean;
  refresh: () => Promise<void>;
  onNotice: CreativeModuleProps["onNotice"];
  onGoPlotlines: () => void;
  onReturnToProgress?: () => void;
  sourcePlotline?: { nodeId: string; plotlineId: string } | null;
  sourceChapter?: { nodeId: string; chapterId: string } | null;
  onOpenPlotline?: (nodeId: string, plotlineId: string, isCurrent: () => boolean, returning?: boolean) => void;
  onDirtyChange?: (dirty: boolean) => void;
  openManuscriptChapter?: (chapterId: string | null) => void;
  navigateTo?: CreativeModuleProps["navigateTo"];
  onOpenScene?: (sceneId: string, nodeId: string) => void;
  refreshing?: boolean;
  initialNodeId?: string | null;
  initialChapter?: NovelChapterSummary | null;
  onNodeOpened?: () => void;
}) {
  const [refsDirty, setRefsDirty] = useState(false);
  const { nodes, selected, selectedId, creating, draft, setDraft, plotlineIds, setPlotlineIds,
    errors, saving, saveError, deleteTarget, cancelDelete, select, startNew, save, moveNode,
    reorder, askDelete, confirmDelete, discardOutlineEdits, createChapter, dirty, conflict, missingVersion } =
    useOutlineEditor({ projectId, snapshot, initialChapter, archived, refresh, onNotice });
  const blocked = archived || saving || missingVersion || refsDirty;
  const actionBlocked = blocked || dirty || conflict;
  const formBlocked = archived || saving || refsDirty;
  const jumpBlocked = creating || saving || dirty || conflict || refsDirty || Boolean(deleteTarget);
  const guard = usePlanningLinkGuard(selectedId, jumpBlocked);
  const origin = selected && sourcePlotline?.nodeId === selected.id ? sourcePlotline : null;
  const chapterOrigin = !creating && selected && sourceChapter?.nodeId === selected.id && navigateTo ? sourceChapter : null;
  const savedLines = useMemo(() => new Set(snapshot.nodePlotlines
    .filter(link => link.projectId === projectId && link.nodeId === selectedId)
    .map(link => link.plotlineId)), [projectId, selectedId, snapshot.nodePlotlines]);
  const plotlines = useMemo(() => snapshot.plotlines.filter(row => row.projectId === projectId), [snapshot.plotlines, projectId]);
  const lineLabels = useMemo(() => plotlineChoiceLabels(plotlines), [plotlines]);
  const [query, setQuery] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const treePane = useRef<HTMLDivElement>(null);
  useEffect(() => { onDirtyChange?.(dirty || saving || refsDirty); }, [dirty, saving, refsDirty, onDirtyChange]);
  useEffect(() => {
    if (!initialChapter) return;
    heading.current?.focus();
    onNodeOpened?.();
  }, [initialChapter, onNodeOpened]);
  useEffect(() => {
    if (!initialNodeId || saving || dirty || refsDirty || conflict) return;
    const target = nodes.find((node) => node.id === initialNodeId);
    if (target) {
      setQuery("");
      if (selectedId !== target.id) { select(target); return; }
      treePane.current?.querySelector(".novel-planning-node.is-active")?.scrollIntoView?.({ block: "nearest" });
      heading.current?.focus();
    } else onNotice("error", "目标大纲节点已不存在，请重新读取故事规划后再试。");
    onNodeOpened?.();
  }, [initialNodeId, nodes, saving, dirty, refsDirty, conflict, selectedId, select, onNodeOpened, onNotice]);

  // 章节汇总：章节数 / 总字数由 novel_chapter_list 真实求和；未归入大纲 = 章节未被任何节点的 targetChapterId 引用。
  const totalWords = useMemo(
    () => chapters.reduce((sum, chapter) => sum + (chapter.wordCount ?? 0), 0),
    [chapters],
  );
  const referencedChapterIds = useMemo(
    () =>
      new Set(
        nodes
          .map((node) => node.targetChapterId)
          .filter((id): id is string => Boolean(id)),
      ),
    [nodes],
  );
  const unassignedChapterCount = useMemo(
    () => chapters.filter((chapter) => !referencedChapterIds.has(chapter.id)).length,
    [chapters, referencedChapterIds],
  );

  const visibleNodes = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    if (!keyword) return nodes;
    return nodes.filter(
      (node) =>
        node.title.toLowerCase().includes(keyword) ||
        node.summary.toLowerCase().includes(keyword),
    );
  }, [nodes, query]);
  const tree = useMemo(() => buildOutlineTree(visibleNodes), [visibleNodes]);
  const parentOptions: SelectOption<string>[] = useMemo(() => {
    const excluded = selectedId ? descendantIds(nodes, selectedId) : new Set<string>();
    const options: SelectOption<string>[] = [{ value: "", label: "顶层（无父节点）" }];
    for (const node of nodes) {
      if (node.id === selectedId || excluded.has(node.id)) continue;
      options.push({ value: node.id, label: `${node.title}（${OUTLINE_NODE_KIND_LABELS[node.nodeKind]}）` });
    }
    return options;
  }, [nodes, selectedId]);

  const hasEditor = Boolean(draft);
  const outlineEmpty = nodes.length === 0 && !draft;

  return (
    <div className="novel-planning-body novel-spo-root">
      <div className="novel-spo-toolbar">
        <SearchField
          value={query}
          onChange={setQuery}
          placeholder="搜索大纲节点（标题、摘要…）"
          ariaLabel="搜索大纲节点"
          className="novel-spo-search"
        />
        <button
          type="button"
          className={
            outlineEmpty ? "novel-btn novel-btn-ghost" : "novel-btn"
          }
          disabled={actionBlocked}
          onClick={() => startNew(null)}
        >
          <Plus size={14} /> 添加节点
        </button>
        {onReturnToProgress && (
          <button type="button" className="novel-btn-ghost" disabled={jumpBlocked || refreshing}
            onClick={onReturnToProgress}>返回进度对照</button>
        )}
      </div>
      <p className="novel-spo-lead">
        {onReturnToProgress && (creating || dirty || refsDirty || conflict)
          ? "请先保存或放弃修改，再返回进度对照。"
          : "一个项目一棵大纲树；拖到另一节点上调整同级顺序，层级用右侧父级选择。大纲不改写正文。"}
      </p>
      {(tree.orphanIds.length > 0 || tree.cycleIds.length > 0) && (
        <div className="novel-banner novel-banner-warning" role="status">
          {tree.orphanIds.length > 0 && <span>有 {tree.orphanIds.length} 个节点找不到父级，已按顶层展示。</span>}
          {tree.cycleIds.length > 0 && <span>有 {tree.cycleIds.length} 个节点处于父链循环，暂不渲染。</span>}
        </div>
      )}
      {(conflict || missingVersion) && <div className="novel-banner novel-banner-warning" role="status">
        {missingVersion ? "缺少大纲版本，请重新读取后再修改。" : "大纲已更新，当前草稿已保留；请先复制需要的文字，再放弃修改以载入最新版本。"}
        <button type="button" className="novel-btn-ghost" disabled={saving} onClick={() => void refresh()}>重新读取大纲</button>
      </div>}
      {saveError && <div className="novel-banner novel-banner-error" role="alert">{saveError}</div>}

      {outlineEmpty ? (
        <EmptyState
          size="lg"
          framed
          icon={<ListTree size={22} />}
          title="还没有建立结构化大纲"
          hint={
            <>
              一个项目一棵大纲树：幕 / 结构弧 / 情节节点 / 章节引用可以逐层嵌套，也可把已有章节关联为节点。大纲是创作计划，不是正文；调整大纲不会自动修改已写章节。
              {chapters.length > 0 &&
                ` 当前已有 ${chapters.length} 章正文（共 ${totalWords.toLocaleString("zh-CN")} 字），其中未归入大纲 ${unassignedChapterCount} 章。`}
            </>
          }
          action={
            <button
              type="button"
              className="novel-btn"
              disabled={actionBlocked}
              onClick={() => startNew(null)}
            >
              <Plus size={14} /> 创建第一个大纲节点
            </button>
          }
          secondaryAction={
            <button
              type="button"
              className="novel-btn-ghost"
              disabled={actionBlocked}
              onClick={onGoPlotlines}
            >
              <Plus size={14} /> 新建剧情线
            </button>
          }
        />
      ) : (
        <>
          {nodes.length > 0 && (
            <div className="novel-spo-stats" aria-label="大纲上下文统计">
              <DataCard
                label="章节数"
                value={chapters.length}
                description="章节列表中的章节总数"
              />
              <DataCard
                label="总字数"
                value={totalWords.toLocaleString("zh-CN")}
                description="章节正文字数合计"
              />
              <DataCard
                label="未归入大纲"
                value={unassignedChapterCount}
                description="未被大纲节点引用的章节"
              />
            </div>
          )}
          <div className="novel-planning-grid">
            <div className="novel-outline-pane" aria-label="大纲树" ref={treePane}>
              {nodes.length === 0 ? (
                <p className="novel-muted">正在编辑新节点…</p>
              ) : visibleNodes.length === 0 ? (
                <WorkspaceState
                  kind="no-results"
                  title="没有匹配的大纲节点"
                  hint="调整关键词；标题与摘要都会参与匹配。"
                  action={
                    <button
                      type="button"
                      className="novel-btn-ghost"
                      onClick={() => setQuery("")}
                    >
                      清空搜索
                    </button>
                  }
                />
              ) : (
                <OutlineBriefTree nodes={nodes} tree={tree} selectedId={selectedId} blocked={actionBlocked} selectionBlocked={saving || dirty || conflict || refsDirty} onSelect={select} onMove={moveNode} />
              )}
            </div>
            {hasEditor && draft && (
              <div className="novel-outline-editor" data-outline-node-id={creating ? undefined : selectedId}>
                <div className="novel-section-head">
                  <h3 className="novel-section-title" ref={heading} tabIndex={-1}
                    aria-label={!creating && selected ? `大纲节点：${selected.title}` : undefined}>{creating ? "新建节点" : "编辑节点"}</h3>
                  {origin && onOpenPlotline && (lineLabels.has(origin.plotlineId)
                    ? <button type="button" className="novel-btn-ghost" disabled={jumpBlocked}
                        onClick={() => onOpenPlotline(origin.nodeId, origin.plotlineId, guard(), true)}>返回来源剧情线</button>
                    : <span className="novel-meta" role="status">来源剧情线已删除。</span>)}
                  {chapterOrigin && <button type="button" className="novel-btn-ghost" disabled={jumpBlocked || refreshing}
                    onClick={() => navigateTo?.({ moduleId: "manuscript", chapterId: chapterOrigin.chapterId,
                      returnTo: { moduleId: "storyPlanning", outlineNodeId: chapterOrigin.nodeId } })}>返回来源正文</button>}
                </div>
                <Field label="标题" htmlFor="outline-title">
                  <input
                    id="outline-title"
                    className="novel-input"
                    value={draft.title}
                    disabled={formBlocked}
                    aria-invalid={Boolean(errors.title)}
                    onChange={(event) => setDraft({ ...draft, title: event.target.value })}
                  />
                  {errors.title && <span className="novel-field-error">{errors.title}</span>}
                </Field>
                <div className="novel-field-grid">
                  <Field label="节点类型">
                    <Select
                      ariaLabel="节点类型"
                      value={draft.nodeKind}
                      options={KIND_OPTIONS}
                      disabled={formBlocked}
                      onChange={(nodeKind) => setDraft({ ...draft, nodeKind })}
                    />
                  </Field>
                  <Field label="状态">
                    <Select
                      ariaLabel="节点状态"
                      value={draft.status}
                      options={NODE_STATUS_OPTIONS}
                      disabled={formBlocked}
                      onChange={(status) => setDraft({ ...draft, status })}
                    />
                  </Field>
                </div>
                <Field label="父级">
                  <Select
                    ariaLabel="父级节点"
                    value={draft.parentId ?? ""}
                    options={parentOptions}
                    disabled={formBlocked}
                    onChange={(parentId) => {
                      const parent = parentId || null;
                      const siblings = nodes.filter((node) => node.parentId === parent);
                      setDraft({ ...draft, parentId: parent, sortOrder: siblings.length });
                    }}
                  />
                </Field>
                <OutlineTargetChapter projectId={projectId} volumes={volumes} chapters={chapters} volumeError={volumeError}
                  value={draft.targetChapterId} disabled={formBlocked}
                  onChange={(targetChapterId) => setDraft({ ...draft, targetChapterId })} />
                <Field label="摘要" htmlFor="outline-summary">
                  <textarea
                    id="outline-summary"
                    className="novel-textarea novel-textarea-lg"
                    value={draft.summary}
                    disabled={formBlocked}
                    onChange={(event) => setDraft({ ...draft, summary: event.target.value })}
                  />
                </Field>
                {!creating && (!chapterOrigin || selected?.targetChapterId !== chapterOrigin.chapterId) &&
                  <OutlineChapterAction node={selected} projectId={projectId} chapters={chapters} volumes={volumes} volumeError={volumeError}
                  archived={archived} blocked={saving || dirty || conflict || missingVersion || refsDirty}
                  dirty={dirty} saving={saving} onCreate={createChapter}
                  onOpen={navigateTo && selected ? chapterId => navigateTo({
                    moduleId: "manuscript", chapterId, returnTo: { moduleId: "storyPlanning", outlineNodeId: selected.id },
                  }) : openManuscriptChapter} />}
                {!creating && selected && <OutlineSceneReferences projectId={projectId} outlineNodeId={selected.id} revision={snapshot.outlineRevision}
                  blockedReason={saving || dirty || refsDirty || deleteTarget ? "请先完成当前修改，再打开场景。"
                    : conflict || refreshing ? "请先重新读取大纲，再打开场景。" : undefined}
                  onOpenScene={onOpenScene ? sceneId => onOpenScene(sceneId, selected.id) : undefined} />}
                {creating ? <p className="novel-meta">保存节点后，可选择此节点采用的企划字段。</p> : selected && (
                  <OutlineBriefEditor key={selected.id} projectId={projectId} node={selected} snapshot={snapshot} archived={archived}
                    blockedReason={saving ? "正在保存大纲节点，请稍候。" : dirty ? "请先保存或放弃节点修改，再更改企划采用。" : conflict || missingVersion ? "请先重新读取大纲并处理版本冲突，再更改企划采用。" : null}
                    onDirtyChange={setRefsDirty} onSaved={refresh} onNotice={onNotice} />
                )}
                {plotlines.length > 0 ? (
                  <fieldset className="novel-outline-plotlines">
                    <legend>关联剧情线</legend>
                    {plotlines.map((plotline) => (
                      <div key={plotline.id} className="novel-form-actions">
                        <label className="novel-check-row">
                          <input
                            type="checkbox"
                            checked={plotlineIds.includes(plotline.id)}
                            disabled={formBlocked}
                            onChange={(event) => {
                              setPlotlineIds((current) =>
                                event.target.checked
                                  ? [...current, plotline.id]
                                  : current.filter((id) => id !== plotline.id),
                              );
                            }}
                          />
                          <span>{lineLabels.get(plotline.id)}</span>
                          <span className="novel-chip">{PLOTLINE_KIND_LABELS[plotline.kind]}</span>
                        </label>
                        {selected && !creating && onOpenPlotline && plotline.id !== origin?.plotlineId && savedLines.has(plotline.id) &&
                          <button type="button" className="novel-btn-ghost" data-plotline-id={plotline.id}
                            aria-label={`查看剧情线：${lineLabels.get(plotline.id)}`} disabled={jumpBlocked}
                            onClick={() => onOpenPlotline(selected.id, plotline.id, guard())}>查看剧情线</button>}
                      </div>
                    ))}
                  </fieldset>
                ) : (
                  <p className="novel-spo-lead">
                    还没有剧情线可关联；在「剧情线」页签创建后可回到这里勾选。
                  </p>
                )}
                <div className="novel-form-actions">
                  <button type="button" className="novel-btn" disabled={blocked || conflict} onClick={() => void save()}>
                    {saving ? "保存中…" : creating ? "创建节点" : "保存节点"}
                  </button>
                  {!creating && selected && (
                    <>
                      <button
                        type="button"
                        className="novel-btn-ghost"
                        disabled={actionBlocked}
                        onClick={() => startNew(selected.parentId)}
                      >
                        同级节点
                      </button>
                      <button
                        type="button"
                        className="novel-btn-ghost"
                        disabled={actionBlocked}
                        onClick={() => startNew(selected.id)}
                      >
                        新建子节点
                      </button>
                      <button
                        type="button"
                        className="novel-btn-ghost is-danger"
                        disabled={actionBlocked}
                        onClick={() => void askDelete(selected.id)}
                      >
                        <Trash2 size={14} /> 删除
                      </button>
                    </>
                  )}
                  <button type="button" className="novel-btn-ghost" disabled={saving || refsDirty} onClick={discardOutlineEdits}>放弃修改</button>
                </div>
                {!creating && selected && selected.parentId && (
                  <div className="novel-outline-sort-actions">
                    <button
                      type="button"
                      className="novel-btn-ghost"
                      disabled={actionBlocked}
                      onClick={() => {
                        const siblings = nodes
                          .filter((node) => node.parentId === selected.parentId)
                          .sort((a, b) => a.sortOrder - b.sortOrder);
                        const index = siblings.findIndex((node) => node.id === selected.id);
                        if (index <= 0) return;
                        const ordered = siblings.map((node) => node.id);
                        [ordered[index - 1], ordered[index]] = [ordered[index], ordered[index - 1]];
                        void reorder(selected.parentId, ordered);
                      }}
                    >
                      上移
                    </button>
                    <button
                      type="button"
                      className="novel-btn-ghost"
                      disabled={actionBlocked}
                      onClick={() => {
                        const siblings = nodes
                          .filter((node) => node.parentId === selected.parentId)
                          .sort((a, b) => a.sortOrder - b.sortOrder);
                        const index = siblings.findIndex((node) => node.id === selected.id);
                        if (index < 0 || index >= siblings.length - 1) return;
                        const ordered = siblings.map((node) => node.id);
                        [ordered[index], ordered[index + 1]] = [ordered[index + 1], ordered[index]];
                        void reorder(selected.parentId, ordered);
                      }}
                    >
                      下移
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </>
      )}
      <ConfirmDialog
        open={Boolean(deleteTarget) && !saving}
        title="删除大纲节点？"
        danger
        confirmLabel="级联删除"
        confirmDisabled={!deleteTarget || !outlineBriefRemovalCounts(deleteTarget.impact).complete}
        detail={deleteTarget && `「${deleteTarget.target.title}」及其 ${deleteTarget.impact.descendants} 个子节点会一起删除。将移除 ${deleteTarget.impact.nodeLinksRemoved} 条剧情线关联，并解除 ${deleteTarget.impact.arcNodesDetached} 个弧光节点的引用。${planningReferencesRemoved(deleteTarget.impact, deleteTarget.currentReferences)}${outlineBriefRemovalText(deleteTarget.impact)}场景、时间事件、章节正文与弧光文字保留。`}
        onCancel={cancelDelete}
        onConfirm={() => void confirmDelete()}
      />
    </div>
  );
}
