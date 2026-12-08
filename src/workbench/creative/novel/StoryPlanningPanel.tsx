//! 小说 Phase 1「故事规划」模块：企划 / 大纲 / 剧情线三个子视图。
//!
//! 约束：
//! - 只读快照来自 `novel_story_planning_snapshot`，不在前端拼跨项目数据；
//! - 切项目由壳层换 key 重挂，本模块不缓存跨项目状态；
//! - 归档态只读，所有写入口置灰并说明原因；
//! - 大纲父链循环、跨项目父节点、章节弱引用都由后端事务校验，前端只做即时提示；
//! - 大纲与正文互不覆盖：节点只保存计划字段，不写 `novel_chapters.content`。

import {
  useEffect,
  useMemo,
  useState,
  type ComponentType,
  type CSSProperties,
} from "react";
import {
  BookOpenText,
  ChevronDown,
  ChevronRight,
  ListTree,
  Plus,
  Route,
  Trash2,
} from "lucide-react";
import {
  ConfirmDialog,
  DataCard,
  EmptyState,
  PageHeader,
  SearchField,
  SectionTabs,
  Select,
  WorkspaceState,
  type SelectOption,
} from "../../../components/ui";
import type { CreativeModuleProps } from "../types";
import type { NovelChapterSummary } from "./types";
import { planningReferencesRemoved } from "./planningReferenceImpact";
import {
  OUTLINE_NODE_KINDS,
  OUTLINE_NODE_KIND_LABELS,
  OUTLINE_NODE_STATUSES,
  OUTLINE_NODE_STATUS_LABELS,
  PLOTLINE_KIND_LABELS,
  buildOutlineTree,
  type NovelOutlineNode,
  type NovelStoryPlanningSnapshot,
  type OutlineNodeKind,
  type OutlineNodeStatus,
} from "./storyPlanning";
import { Field, LoadError } from "./shared";
import { useOutlineEditor } from "./useOutlineEditor";
import { OutlineChapterAction } from "./OutlineChapterAction";
import { PlotlineBoard } from "./PlotlineBoard";
import { BriefForm } from "./StoryBriefForm";
import { useStoryPlanningData } from "./useStoryPlanningData";
import "./storyPlanning.css";
import "./storyPlanningBrief.css";
import "./storyPlanningOutline.css";

type PlanningTab = "brief" | "outline" | "plotlines";

const TABS: Array<{ id: PlanningTab; label: string; icon: ComponentType<{ size?: number }> }> = [
  { id: "brief", label: "企划", icon: BookOpenText },
  { id: "outline", label: "大纲", icon: ListTree },
  { id: "plotlines", label: "剧情线", icon: Route },
];

function StoryArchivedBanner() {
  return (
    <div className="novel-banner novel-banner-archived" role="status">
      项目已归档，故事规划只读；恢复为进行中后才能修改企划、大纲或剧情线。
    </div>
  );
}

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

// ── 大纲 ────────────────────────────────────────────────────────────

function OutlineBoard({
  projectId,
  snapshot,
  chapters,
  volumes,
  volumeError,
  archived,
  refresh,
  onNotice,
  onGoPlotlines,
  onDirtyChange,
  openManuscriptChapter,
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
  onDirtyChange?: (dirty: boolean) => void;
  openManuscriptChapter?: (chapterId: string | null) => void;
}) {
  const { nodes, selected, selectedId, creating, draft, setDraft, plotlineIds, setPlotlineIds,
    errors, saving, saveError, deleteTarget, cancelDelete, select, startNew, save, moveNode,
    reorder, askDelete, confirmDelete, discardOutlineEdits, createChapter, dirty, conflict, missingVersion } =
    useOutlineEditor({ projectId, snapshot, archived, refresh, onNotice, onDirtyChange });
  const blocked = archived || saving || missingVersion;
  const actionBlocked = blocked || dirty || conflict;
  const plotlines = snapshot.plotlines;
  const [query, setQuery] = useState("");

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
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const [collapsedIds, setCollapsedIds] = useState<ReadonlySet<string>>(new Set());

  const parentOptions: SelectOption<string>[] = useMemo(() => {
    const excluded = selectedId ? descendantIds(nodes, selectedId) : new Set<string>();
    const options: SelectOption<string>[] = [{ value: "", label: "顶层（无父节点）" }];
    for (const node of nodes) {
      if (node.id === selectedId || excluded.has(node.id)) continue;
      options.push({ value: node.id, label: `${node.title}（${OUTLINE_NODE_KIND_LABELS[node.nodeKind]}）` });
    }
    return options;
  }, [nodes, selectedId]);

  const chapterOptions: SelectOption<string>[] = useMemo(
    () => [
      { value: "", label: "未关联章节" },
      ...chapters.map((chapter) => ({
        value: chapter.id,
        label: `${chapter.title}（${chapter.wordCount} 字）`,
      })),
    ],
    [chapters],
  );

  const hasEditor = Boolean(draft);

  function toggleCollapse(id: string) {
    setCollapsedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function renderNode(node: NovelOutlineNode, depth: number) {
    const childCount = nodes.filter((item) => item.parentId === node.id).length;
    const children = treeCycleChildren(tree, node.id);
    const collapsed = collapsedIds.has(node.id);
    const isDropTarget = dropTargetId === node.id;
    return (
      <li key={node.id}>
        <div
          className={`novel-planning-node${node.id === selectedId ? " is-active" : ""}${
            isDropTarget ? " is-drop-target" : ""
          }`}
          style={{ "--spo-depth": depth } as CSSProperties}
          draggable={!actionBlocked}
          onDragStart={() => setDragId(node.id)}
          onDragEnd={() => {
            setDragId(null);
            setDropTargetId(null);
          }}
          onDragLeave={() => {
            if (dropTargetId === node.id) setDropTargetId(null);
          }}
          onDragOver={(event) => {
            if (!actionBlocked && dragId && dragId !== node.id) {
              event.preventDefault();
              setDropTargetId(node.id);
            }
          }}
          onDrop={(event) => {
            event.preventDefault();
            const dragged = dragId;
            setDragId(null);
            setDropTargetId(null);
            if (!dragged || dragged === node.id) return;
            void moveNode(dragged, node.parentId, node.sortOrder);
          }}
        >
          {children.length > 0 ? (
            <button
              type="button"
              className="novel-spo-collapse"
              aria-expanded={!collapsed}
              aria-label={`${collapsed ? "展开" : "收起"}子项：${node.title}`}
              onClick={() => toggleCollapse(node.id)}
            >
              {collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
            </button>
          ) : (
            <span className="novel-spo-collapse is-placeholder" aria-hidden="true" />
          )}
          <button type="button" className="novel-planning-node-main" disabled={saving || dirty || conflict} onClick={() => select(node)}>
            <span className="novel-planning-node-head">
              <span className="novel-planning-node-title">{node.title}</span>
              {childCount > 0 && <span className="novel-meta">{childCount} 子项</span>}
            </span>
            <span className="novel-planning-node-meta">
              <span className="novel-chip">{OUTLINE_NODE_KIND_LABELS[node.nodeKind]}</span>
              <span className="novel-row-status" data-status={node.status}>
                {OUTLINE_NODE_STATUS_LABELS[node.status]}
              </span>
            </span>
          </button>
        </div>
        {children.length > 0 && !collapsed && (
          <ul className="novel-planning-tree">
            {children.map((child) => renderNode(child.node, depth + 1))}
          </ul>
        )}
      </li>
    );
  }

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
          className="novel-btn"
          disabled={actionBlocked}
          onClick={() => startNew(null)}
        >
          <Plus size={14} /> 添加节点
        </button>
      </div>
      <p className="novel-spo-lead">
        一个项目一棵大纲树；拖到另一节点上调整同级顺序，层级用右侧父级选择。大纲不改写正文。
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

      {nodes.length === 0 && !draft ? (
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
            <div className="novel-outline-pane" aria-label="大纲树">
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
                <ul className="novel-planning-tree">
                  {tree.roots.map((root) => renderNode(root.node, 0))}
                </ul>
              )}
            </div>
            {hasEditor && draft && (
              <div className="novel-outline-editor">
                <div className="novel-section-head">
                  <h3 className="novel-section-title">{creating ? "新建节点" : "编辑节点"}</h3>
                </div>
                <Field label="标题" htmlFor="outline-title">
                  <input
                    id="outline-title"
                    className="novel-input"
                    value={draft.title}
                    disabled={archived || saving}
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
                      disabled={archived || saving}
                      onChange={(nodeKind) => setDraft({ ...draft, nodeKind })}
                    />
                  </Field>
                  <Field label="状态">
                    <Select
                      ariaLabel="节点状态"
                      value={draft.status}
                      options={NODE_STATUS_OPTIONS}
                      disabled={archived || saving}
                      onChange={(status) => setDraft({ ...draft, status })}
                    />
                  </Field>
                </div>
                <Field label="父级">
                  <Select
                    ariaLabel="父级节点"
                    value={draft.parentId ?? ""}
                    options={parentOptions}
                    disabled={archived || saving}
                    onChange={(parentId) => {
                      const parent = parentId || null;
                      const siblings = nodes.filter((node) => node.parentId === parent);
                      setDraft({ ...draft, parentId: parent, sortOrder: siblings.length });
                    }}
                  />
                </Field>
                <Field label="目标章节" hint="弱引用；章节删除后这里会自动变为未关联">
                  <Select
                    ariaLabel="目标章节"
                    value={draft.targetChapterId ?? ""}
                    options={chapterOptions}
                    disabled={archived || saving}
                    onChange={(value) => setDraft({ ...draft, targetChapterId: value || null })}
                  />
                </Field>
                <Field label="摘要" htmlFor="outline-summary">
                  <textarea
                    id="outline-summary"
                    className="novel-textarea novel-textarea-lg"
                    value={draft.summary}
                    disabled={archived || saving}
                    onChange={(event) => setDraft({ ...draft, summary: event.target.value })}
                  />
                </Field>
                {!creating && <OutlineChapterAction node={selected} projectId={projectId} chapters={chapters} volumes={volumes} volumeError={volumeError}
                  archived={archived} blocked={saving || dirty || conflict || missingVersion}
                  dirty={dirty} saving={saving} onCreate={createChapter} onOpen={openManuscriptChapter} />}
                {plotlines.length > 0 ? (
                  <fieldset className="novel-outline-plotlines">
                    <legend>关联剧情线</legend>
                    {plotlines.map((plotline) => (
                      <label key={plotline.id} className="novel-check-row">
                        <input
                          type="checkbox"
                          checked={plotlineIds.includes(plotline.id)}
                          disabled={archived || saving}
                          onChange={(event) => {
                            setPlotlineIds((current) =>
                              event.target.checked
                                ? [...current, plotline.id]
                                : current.filter((id) => id !== plotline.id),
                            );
                          }}
                        />
                        <span>{plotline.name}</span>
                        <span className="novel-chip">{PLOTLINE_KIND_LABELS[plotline.kind]}</span>
                      </label>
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
                  <button type="button" className="novel-btn-ghost" disabled={saving} onClick={discardOutlineEdits}>放弃修改</button>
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
        detail={deleteTarget && `「${deleteTarget.target.title}」及其 ${deleteTarget.impact.descendants} 个子节点会一起删除。将移除 ${deleteTarget.impact.nodeLinksRemoved} 条剧情线关联，并解除 ${deleteTarget.impact.arcNodesDetached} 个弧光节点的引用。${planningReferencesRemoved(deleteTarget.impact, deleteTarget.currentReferences)}场景、时间事件、章节正文与弧光文字保留。`}
        onCancel={cancelDelete}
        onConfirm={() => void confirmDelete()}
      />
    </div>
  );
}

/** 树节点查找：递归拿到指定 id 的子节点，避免在渲染函数里重复扫描整棵树。 */
function treeCycleChildren(
  tree: ReturnType<typeof buildOutlineTree>,
  nodeId: string,
): Array<{ node: NovelOutlineNode }> {
  const stack = [...tree.roots];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current.node.id === nodeId) return current.children;
    stack.push(...current.children);
  }
  return [];
}

// ── 主面板 ──────────────────────────────────────────────────────────

interface StoryPlanningPanelProps extends CreativeModuleProps {
  openManuscriptChapter?: (chapterId: string | null) => void;
  initialTab?: PlanningTab;
}

export function StoryPlanningPanel({ projectId, projectName, archived, onNotice, switchModule, openManuscriptChapter, initialTab = "brief" }: StoryPlanningPanelProps) {
  const [plotlineDirty, setPlotlineDirty] = useState(false);
  const [briefDirty, setBriefDirty] = useState(false);
  const [outlineDirty, setOutlineDirty] = useState(false);
  const [tab, setTab] = useState<PlanningTab>(initialTab);
  const { snapshot, chapters, volumes, volumeError, firstChapter, chapterOrderError, loading, loadError, load, refresh } = useStoryPlanningData(projectId, onNotice);
  useEffect(() => {
    setTab(initialTab);
    setBriefDirty(false);
    setPlotlineDirty(false); setOutlineDirty(false);
  }, [projectId, initialTab]);

  const firstLoadFailed = Boolean(loadError) && snapshot === null;
  const staleRefreshFailed = Boolean(loadError) && snapshot !== null;
  const tabsLocked = briefDirty || plotlineDirty || outlineDirty;
  const writingLabel = firstChapter && openManuscriptChapter
    ? (archived ? "查看首章" : "打开首章继续写")
    : chapters.length === 0 && !archived ? "开始写作" : "打开正文";

  function openWriting() {
    if (tabsLocked || loading) return;
    if (openManuscriptChapter) openManuscriptChapter(firstChapter?.id ?? null);
    else void switchModule("manuscript");
  }

  return (
    <section className="novel-planning-root novel-sp-root" aria-label="故事规划">
      <PageHeader
        title="故事规划"
        subtitle="故事企划、大纲结构与剧情线：创作定位、层级节点与叙事轨迹统一维护；大纲是创作计划，不改写正文。"
        testId="story-planning-header"
        primary={snapshot && tab === "brief" ? (
          <button type="button" className="novel-btn" disabled={tabsLocked || loading} onClick={openWriting}>
            <BookOpenText size={14} /> {writingLabel}
          </button>
        ) : undefined}
      />

      {archived && <StoryArchivedBanner />}

      {firstLoadFailed ? (
        <LoadError message={loadError ?? "读取失败"} onRetry={() => void load()} />
      ) : !snapshot ? (
        <WorkspaceState kind="loading" title="正在读取故事规划…" />
      ) : (
        <>
          {staleRefreshFailed && (
            <WorkspaceState
              kind="stale-error"
              title="更新失败，正在显示上次数据"
              hint={loadError ?? undefined}
              action={
                <button type="button" className="novel-btn" onClick={() => void refresh()}>
                  重新读取
                </button>
              }
              testId="sp-stale-error"
            />
          )}
          {loading && !staleRefreshFailed && (
            <WorkspaceState kind="refreshing" density="inline" title="正在更新…" />
          )}

          <SectionTabs
            items={TABS.map((item) => ({
              id: item.id,
              label: item.label,
              icon: item.icon,
              disabled: tabsLocked && item.id !== tab,
            }))}
            activeId={tab}
            onChange={(id) => setTab(id as PlanningTab)}
            aria-label="故事规划子视图"
            idPrefix="sp"
          />

          <div
            id="sp-panel-brief"
            role="tabpanel"
            aria-labelledby="sp-tab-brief"
            hidden={tab !== "brief"}
          >
            <p className="novel-meta">
              {tabsLocked ? "请先保存或取消未保存的故事规划修改，再进入正文。" :
                chapters.length === 0
                  ? (archived ? "当前还没有章节；项目已归档，恢复为进行中后可在正文创建第一章。" : "当前还没有章节；进入正文后，在章节目录中新建第一章。")
                  : chapterOrderError
                    ? `暂时无法确定首章：${chapterOrderError}`
                    : firstChapter && openManuscriptChapter
                      ? `按出版顺序打开首章：${firstChapter.title}。${archived ? "归档项目仅可查看。" : ""}`
                      : "进入正文后，在章节目录中选择要继续写的章节。"}
            </p>
            <BriefForm
              key={projectId}
              projectId={projectId}
              brief={snapshot.brief}
              revision={snapshot.briefRevision}
              onDirtyChange={setBriefDirty}
              projectName={projectName}
              archived={archived}
              onSaved={refresh}
              onNotice={onNotice}
            />
          </div>
          {tab === "outline" && (
            <div id="sp-panel-outline" role="tabpanel" aria-labelledby="sp-tab-outline">
              <OutlineBoard
                key={projectId}
                onDirtyChange={setOutlineDirty}
                projectId={projectId}
                snapshot={snapshot}
                chapters={chapters}
                volumes={volumes}
                volumeError={volumeError}
                archived={archived}
                refresh={refresh}
                onNotice={onNotice}
                onGoPlotlines={() => setTab("plotlines")}
                openManuscriptChapter={openManuscriptChapter}
              />
            </div>
          )}
          {tab === "plotlines" && (
            <div id="sp-panel-plotlines" role="tabpanel" aria-labelledby="sp-tab-plotlines">
              <PlotlineBoard
                key={projectId}
                onDirtyChange={setPlotlineDirty}
                projectId={projectId}
                snapshot={snapshot}
                archived={archived}
                refresh={refresh}
                onNotice={onNotice}
              />
            </div>
          )}
        </>
      )}
    </section>
  );
}
