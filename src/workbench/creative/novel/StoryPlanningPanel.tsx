//! 小说 Phase 1「故事规划」模块：企划 / 大纲 / 剧情线三个页签。
//!
//! 约束：
//! - 只读快照来自 `novel_story_planning_snapshot`，不在前端拼跨项目数据；
//! - 切项目由壳层换 key 重挂，本模块不缓存跨项目状态；
//! - 归档态只读，所有写入口置灰并说明原因；
//! - 大纲父链循环、跨项目父节点、章节弱引用都由后端事务校验，前端只做即时提示；
//! - 大纲与正文互不覆盖：节点只保存计划字段，不写 `novel_chapters.content`。

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  BookOpenText,
  CalendarClock,
  Info,
  ListTree,
  PenLine,
  Plus,
  Route,
  Target,
  Trash2,
} from "lucide-react";
import {
  ConfirmDialog,
  EmptyState,
  SearchField,
  Select,
  type SelectOption,
} from "../../../components/ui";
import type { CreativeModuleProps } from "../types";
import {
  novelChapterList,
  novelOutlineNodeDelete,
  novelOutlineNodeMove,
  novelOutlineNodePlotlinesSet,
  novelOutlineNodeSave,
  novelOutlineReorder,
  novelPlotlineDelete,
  novelPlotlineReorder,
  novelPlotlineSave,
  novelStoryBriefSave,
  novelStoryPlanningSnapshot,
} from "./ipc";
import type { NovelChapterSummary } from "./types";
import {
  OUTLINE_NODE_KINDS,
  OUTLINE_NODE_KIND_LABELS,
  OUTLINE_NODE_STATUSES,
  OUTLINE_NODE_STATUS_LABELS,
  PLOTLINE_KINDS,
  PLOTLINE_KIND_LABELS,
  PLOTLINE_STATUSES,
  PLOTLINE_STATUS_LABELS,
  STORY_BRIEF_STATUSES,
  STORY_BRIEF_STATUS_LABELS,
  buildOutlineTree,
  canMoveOutlineNode,
  validateOutlineNodeDraft,
  validatePlotlineDraft,
  validateStoryBriefDraft,
  type NovelOutlineNode,
  type OutlineNodeDraft,
  type NovelPlotline,
  type NovelStoryBrief,
  type NovelStoryPlanningSnapshot,
  type OutlineNodeKind,
  type OutlineNodeStatus,
  type PlotlineDraft,
  type PlotlineKind,
  type PlotlineStatus,
  type StoryBriefDraft,
  type StoryBriefStatus,
  type FieldErrors,
} from "./storyPlanning";
import { Field, LoadError, TagEditor, errorText } from "./shared";
import { useModuleGuard } from "../../../lib/moduleGuard";
import "./storyPlanning.css";
import "./storyPlanningBrief.css";
import "./storyPlanningOutline.css";

type PlanningTab = "brief" | "outline" | "plotlines";

const TABS: Array<{ id: PlanningTab; label: string; icon: ReactNode }> = [
  { id: "brief", label: "企划", icon: <BookOpenText size={15} /> },
  { id: "outline", label: "大纲", icon: <ListTree size={15} /> },
  { id: "plotlines", label: "剧情线", icon: <Route size={15} /> },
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
const PLOTLINE_KIND_OPTIONS: SelectOption<PlotlineKind>[] = PLOTLINE_KINDS.map((value) => ({
  value,
  label: PLOTLINE_KIND_LABELS[value],
}));
const PLOTLINE_STATUS_OPTIONS: SelectOption<PlotlineStatus>[] = PLOTLINE_STATUSES.map((value) => ({
  value,
  label: PLOTLINE_STATUS_LABELS[value],
}));
const BRIEF_STATUS_OPTIONS: SelectOption<StoryBriefStatus>[] = STORY_BRIEF_STATUSES.map(
  (value) => ({ value, label: STORY_BRIEF_STATUS_LABELS[value] }),
);

function briefDraft(brief: NovelStoryBrief | null, projectName: string): StoryBriefDraft {
  if (brief) {
    return {
      title: brief.title,
      genre: brief.genre,
      audience: brief.audience,
      premise: brief.premise,
      logline: brief.logline,
      theme: brief.theme,
      synopsis: brief.synopsis,
      tone: brief.tone,
      povStrategy: brief.povStrategy,
      tense: brief.tense,
      plannedDeadline: brief.plannedDeadline,
      constraints: brief.constraints,
      status: brief.status,
    };
  }
  return {
    title: projectName,
    genre: [],
    audience: "",
    premise: "",
    logline: "",
    theme: "",
    synopsis: "",
    tone: "",
    povStrategy: "",
    tense: "",
    plannedDeadline: null,
    constraints: [],
    status: "draft",
  };
}

function nodeDraft(node: NovelOutlineNode): OutlineNodeDraft {
  return {
    parentId: node.parentId,
    nodeKind: node.nodeKind,
    title: node.title,
    summary: node.summary,
    status: node.status,
    targetChapterId: node.targetChapterId,
    sortOrder: node.sortOrder,
  };
}

function plotlineDraft(plotline: NovelPlotline): PlotlineDraft {
  return {
    name: plotline.name,
    kind: plotline.kind,
    coreQuestion: plotline.coreQuestion,
    summary: plotline.summary,
    status: plotline.status,
    sortOrder: plotline.sortOrder,
  };
}

/** 草稿与基线是否完全一致：只用于「是否存在未保存修改」与模块级离开保护。 */
function sameBriefDraft(a: StoryBriefDraft, b: StoryBriefDraft): boolean {
  return (
    a.title === b.title &&
    a.audience === b.audience &&
    a.premise === b.premise &&
    a.logline === b.logline &&
    a.theme === b.theme &&
    a.synopsis === b.synopsis &&
    a.tone === b.tone &&
    a.povStrategy === b.povStrategy &&
    a.tense === b.tense &&
    a.plannedDeadline === b.plannedDeadline &&
    a.status === b.status &&
    a.genre.length === b.genre.length &&
    a.genre.every((value, index) => value === b.genre[index]) &&
    a.constraints.length === b.constraints.length &&
    a.constraints.every((value, index) => value === b.constraints[index])
  );
}

function sameOutlineNodeDraft(a: OutlineNodeDraft | null, b: OutlineNodeDraft | null): boolean {
  if (!a || !b) return a === b;
  return (
    a.parentId === b.parentId &&
    a.nodeKind === b.nodeKind &&
    a.title === b.title &&
    a.summary === b.summary &&
    a.status === b.status &&
    a.targetChapterId === b.targetChapterId &&
    a.sortOrder === b.sortOrder
  );
}

function samePlotlineDraft(a: PlotlineDraft | null, b: PlotlineDraft | null): boolean {
  if (!a || !b) return a === b;
  return (
    a.name === b.name &&
    a.kind === b.kind &&
    a.coreQuestion === b.coreQuestion &&
    a.summary === b.summary &&
    a.status === b.status &&
    a.sortOrder === b.sortOrder
  );
}

function countDescendants(nodes: NovelOutlineNode[], nodeId: string): number {
  const children = new Map<string, string[]>();
  for (const node of nodes) {
    if (!node.parentId) continue;
    const list = children.get(node.parentId) ?? [];
    list.push(node.id);
    children.set(node.parentId, list);
  }
  let count = 0;
  const stack = [...(children.get(nodeId) ?? [])];
  while (stack.length > 0) {
    const current = stack.pop()!;
    count += 1;
    stack.push(...(children.get(current) ?? []));
  }
  return count;
}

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

// ── 企划表单 ────────────────────────────────────────────────────────

/** 右栏「核心定位」只读概览行：值来自草稿，空值给空态引导，不编造内容。 */
function SpbMetaRow({ label, value }: { label: string; value: string }) {
  const empty = value.trim().length === 0;
  return (
    <div className="novel-spb-meta-row">
      <dt className="novel-spb-meta-label">{label}</dt>
      <dd className={`novel-spb-meta-value${empty ? " is-empty" : ""}`}>
        {empty ? "未填写" : value}
      </dd>
    </div>
  );
}

/**
 * 字段说明：只陈述字段用途与 `validateStoryBriefDraft` 的校验上限，
 * 不生成推荐题材 / 参考作品等伪内容。
 */
const BRIEF_HELP: Array<{ label: string; text: string }> = [
  { label: "作品名称", text: "必填，最多 200 字；可与项目名不同。" },
  { label: "作品类型", text: "逗号分隔，最多 20 项，每项最多 50 字。" },
  { label: "目标读者", text: "选填，最多 200 字。" },
  { label: "核心卖点", text: "选填，最多 1000 字；建议写清主角、目标、冲突与代价。" },
  { label: "一句话故事", text: "选填，最多 1000 字；用一句话讲完整个故事。" },
  { label: "故事主题", text: "选填，最多 1000 字。" },
  { label: "基调 / 风格", text: "选填，最多 200 字。" },
  { label: "叙事视角", text: "选填，最多 200 字，例如第一人称、多视角。" },
  { label: "叙事时态", text: "选填，最多 200 字，例如过去时、现在时。" },
  { label: "故事梗概", text: "选填，最多 100000 字；摘要不会写进章节正文。" },
  { label: "计划完成日期", text: "选填，格式 YYYY-MM-DD。" },
  { label: "创作约束", text: "逗号分隔，最多 50 项，每项最多 200 字。" },
];

function BriefForm({
  projectId,
  brief,
  projectName,
  archived,
  onSaved,
  onNotice,
}: {
  projectId: string;
  brief: NovelStoryBrief | null;
  projectName: string;
  archived: boolean;
  onSaved: () => Promise<void>;
  onNotice: CreativeModuleProps["onNotice"];
}) {
  const baseline = useMemo(() => briefDraft(brief, projectName), [brief, projectName]);
  const [draft, setDraft] = useState<StoryBriefDraft>(baseline);
  const [errors, setErrors] = useState<FieldErrors<keyof StoryBriefDraft>>({});
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  /** 有已保存企划时默认查看态；没有企划时先给创建引导，显式进入编辑后再展示表单。 */
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    setDraft(baseline);
    setErrors({});
  }, [baseline]);

  const dirty = editing && !sameBriefDraft(draft, baseline);

  /**
   * 放弃未保存修改：恢复基线草稿并退出编辑态。
   * 由 `useModuleGuard` 在模块 / 项目切换确认后调用，也用于「取消」按钮。
   */
  function discardEdits() {
    setDraft(baseline);
    setErrors({});
    setSaveError(null);
    setEditing(false);
  }

  useModuleGuard({
    id: `novel-story-planning-brief:${projectId}`,
    label: "故事企划编辑",
    dirty: dirty && !archived,
    discard: discardEdits,
  });

  async function save() {
    const result = validateStoryBriefDraft(draft);
    if (!result.ok) {
      setErrors(result.errors);
      setSaveError("请先修正标红字段");
      return;
    }
    setErrors({});
    setSaving(true);
    setSaveError(null);
    try {
      await novelStoryBriefSave(projectId, result.value);
      onNotice("ok", "故事企划已保存");
      setEditing(false);
      await onSaved();
    } catch (error) {
      setSaveError(errorText(error));
    } finally {
      setSaving(false);
    }
  }

  if (!brief && !editing) {
    return (
      <div className="novel-planning-body novel-spb-body">
        <EmptyState
          size="lg"
          framed={!archived}
          icon={<BookOpenText size={22} />}
          title="还没有故事企划"
          hint="故事企划保存创作定位与约束：书名、类型、目标读者，以及核心卖点、主题、基调、视角与时态。它不写正文，也不会覆盖章节内容。"
          action={
            archived ? undefined : (
              <button
                type="button"
                className="novel-btn"
                onClick={() => setEditing(true)}
              >
                <PenLine size={14} /> 创建企划
              </button>
            )
          }
        />
        {archived && (
          <p className="novel-meta">项目已归档，恢复为进行中后才能创建企划。</p>
        )}
      </div>
    );
  }

  return (
    <div className="novel-planning-body novel-spb-body">
      <div className="novel-planning-lead novel-spb-lead">
        <div>
          <h2>故事企划</h2>
          <p className="novel-meta">
            创作定位与约束，不是正文；目标字数只保存在项目设置里，企划不建第二个目标值。
          </p>
        </div>
        <span className="novel-spb-mode" data-mode={editing ? "edit" : "view"}>
          {editing ? (brief ? "编辑中" : "新建中") : "只读查看"}
        </span>
      </div>
      {saveError && <div className="novel-banner novel-banner-error" role="alert">{saveError}</div>}

      <div className="novel-spb-grid">
        <div className="novel-spb-main">
          <section className="novel-spb-card" aria-label="基础信息">
            <header className="novel-spb-card-head">
              <Info size={15} />
              <div className="novel-spb-card-heading">
                <h3>基础信息</h3>
                <p className="novel-meta">书名、类型与目标读者；仅「作品名称」为必填。</p>
              </div>
            </header>
            {editing ? (
              <div className="novel-spb-card-body">
                <div className="novel-spb-row">
                  <Field label="作品名称（必填）" htmlFor="story-title" hint="最多 200 字">
                    <input
                      id="story-title"
                      className="novel-input"
                      value={draft.title}
                      required
                      aria-required="true"
                      disabled={archived || saving}
                      aria-invalid={Boolean(errors.title)}
                      onChange={(event) => setDraft({ ...draft, title: event.target.value })}
                    />
                    {errors.title && <span className="novel-field-error">{errors.title}</span>}
                  </Field>
                  <Field label="作品类型" hint="逗号分隔，最多 20 项">
                    <TagEditor
                      tags={draft.genre}
                      disabled={archived || saving}
                      placeholder="例如：奇幻，成长，悬疑"
                      onChange={(genre) => setDraft({ ...draft, genre })}
                    />
                  </Field>
                </div>
                <div className="novel-spb-row">
                  <Field label="目标读者" htmlFor="story-audience" hint="选填，最多 200 字">
                    <input
                      id="story-audience"
                      className="novel-input"
                      value={draft.audience}
                      disabled={archived || saving}
                      onChange={(event) => setDraft({ ...draft, audience: event.target.value })}
                    />
                  </Field>
                  <Field label="作品状态">
                    <Select
                      ariaLabel="作品状态"
                      value={draft.status}
                      options={BRIEF_STATUS_OPTIONS}
                      disabled={archived || saving}
                      onChange={(status) => setDraft({ ...draft, status })}
                    />
                  </Field>
                </div>
              </div>
            ) : (
              <dl className="novel-spb-meta-list">
                <SpbMetaRow label="作品名称" value={brief?.title ?? ""} />
                <SpbMetaRow label="作品类型" value={(brief?.genre ?? []).join(" / ")} />
                <SpbMetaRow label="目标读者" value={brief?.audience ?? ""} />
                <SpbMetaRow
                  label="作品状态"
                  value={brief ? STORY_BRIEF_STATUS_LABELS[brief.status] : ""}
                />
              </dl>
            )}
          </section>

          <section className="novel-spb-card" aria-label="核心定位">
            <header className="novel-spb-card-head">
              <Target size={15} />
              <div className="novel-spb-card-heading">
                <h3>核心定位</h3>
                <p className="novel-meta">这个故事讲什么、怎么写；全部选填，可先留空再补充。</p>
              </div>
            </header>
            {editing ? (
              <div className="novel-spb-card-body">
                <div className="novel-spb-row">
                  <Field label="故事主题" htmlFor="story-theme" hint="选填，最多 1000 字">
                    <input
                      id="story-theme"
                      className="novel-input"
                      value={draft.theme}
                      disabled={archived || saving}
                      onChange={(event) => setDraft({ ...draft, theme: event.target.value })}
                    />
                  </Field>
                  <Field label="基调 / 风格" htmlFor="story-tone" hint="选填，最多 200 字">
                    <input
                      id="story-tone"
                      className="novel-input"
                      value={draft.tone}
                      disabled={archived || saving}
                      onChange={(event) => setDraft({ ...draft, tone: event.target.value })}
                    />
                  </Field>
                </div>
                <div className="novel-spb-row">
                  <Field label="叙事视角" htmlFor="story-pov" hint="选填，最多 200 字">
                    <input
                      id="story-pov"
                      className="novel-input"
                      value={draft.povStrategy}
                      disabled={archived || saving}
                      onChange={(event) => setDraft({ ...draft, povStrategy: event.target.value })}
                    />
                  </Field>
                  <Field label="叙事时态" htmlFor="story-tense" hint="选填，最多 200 字">
                    <input
                      id="story-tense"
                      className="novel-input"
                      value={draft.tense}
                      disabled={archived || saving}
                      onChange={(event) => setDraft({ ...draft, tense: event.target.value })}
                    />
                  </Field>
                </div>
                <Field
                  label="核心卖点"
                  htmlFor="story-premise"
                  hint="选填，最多 1000 字：主角、目标、冲突与代价"
                >
                  <textarea
                    id="story-premise"
                    className="novel-textarea"
                    value={draft.premise}
                    disabled={archived || saving}
                    onChange={(event) => setDraft({ ...draft, premise: event.target.value })}
                  />
                </Field>
                <Field
                  label="一句话故事（Logline）"
                  htmlFor="story-logline"
                  hint="选填，最多 1000 字"
                >
                  <input
                    id="story-logline"
                    className="novel-input"
                    value={draft.logline}
                    disabled={archived || saving}
                    onChange={(event) => setDraft({ ...draft, logline: event.target.value })}
                  />
                  <span className="novel-spb-counter">{draft.logline.length} 字</span>
                </Field>
              </div>
            ) : (
              <dl className="novel-spb-meta-list">
                <SpbMetaRow label="核心卖点" value={brief?.premise ?? ""} />
                <SpbMetaRow label="一句话故事" value={brief?.logline ?? ""} />
                <SpbMetaRow label="故事主题" value={brief?.theme ?? ""} />
                <SpbMetaRow label="基调 / 风格" value={brief?.tone ?? ""} />
                <SpbMetaRow label="叙事视角" value={brief?.povStrategy ?? ""} />
                <SpbMetaRow label="叙事时态" value={brief?.tense ?? ""} />
              </dl>
            )}
          </section>

          <section className="novel-spb-card" aria-label="故事梗概">
            <header className="novel-spb-card-head">
              <BookOpenText size={15} />
              <div className="novel-spb-card-heading">
                <h3>故事梗概</h3>
                <p className="novel-meta">选填；摘要是计划用文本，不写进章节正文。</p>
              </div>
            </header>
            {editing ? (
              <div className="novel-spb-card-body">
                <Field label="故事梗概（简要）" htmlFor="story-synopsis" hint="最多 100000 字">
                  <textarea
                    id="story-synopsis"
                    className="novel-textarea"
                    value={draft.synopsis}
                    disabled={archived || saving}
                    onChange={(event) => setDraft({ ...draft, synopsis: event.target.value })}
                  />
                  <span className="novel-spb-counter">{draft.synopsis.length} 字</span>
                </Field>
              </div>
            ) : (
              <div className="novel-spb-card-body">
                <p className={`novel-spb-readonly${(brief?.synopsis ?? "").trim() ? "" : " is-empty"}`}>
                  {(brief?.synopsis ?? "").trim() || "未填写"}
                </p>
                <span className="novel-spb-counter">{(brief?.synopsis ?? "").length} 字</span>
              </div>
            )}
          </section>

          <section className="novel-spb-card" aria-label="计划与约束">
            <header className="novel-spb-card-head">
              <CalendarClock size={15} />
              <div className="novel-spb-card-heading">
                <h3>计划与约束</h3>
                <p className="novel-meta">时间计划与创作红线；与项目目标字数分开保存。</p>
              </div>
            </header>
            {editing ? (
              <div className="novel-spb-card-body">
                <Field label="计划完成日期" htmlFor="story-deadline" hint="选填，YYYY-MM-DD">
                  <input
                    id="story-deadline"
                    type="date"
                    className="novel-input"
                    value={draft.plannedDeadline ?? ""}
                    disabled={archived || saving}
                    onChange={(event) =>
                      setDraft({ ...draft, plannedDeadline: event.target.value || null })
                    }
                  />
                  {errors.plannedDeadline && (
                    <span className="novel-field-error">{errors.plannedDeadline}</span>
                  )}
                </Field>
                <Field label="创作约束" hint="最多 50 项，例如「不写穿越」「每章不超过 3000 字」">
                  <TagEditor
                    tags={draft.constraints}
                    disabled={archived || saving}
                    placeholder="用逗号分隔"
                    onChange={(constraints) => setDraft({ ...draft, constraints })}
                  />
                </Field>
              </div>
            ) : (
              <dl className="novel-spb-meta-list">
                <SpbMetaRow label="计划完成日期" value={brief?.plannedDeadline ?? ""} />
                <SpbMetaRow label="创作约束" value={(brief?.constraints ?? []).join(" / ")} />
              </dl>
            )}
          </section>
        </div>

        <aside className="novel-spb-aside" aria-label="填写帮助">
          <section className="novel-spb-card" aria-label="当前定位概览">
            <header className="novel-spb-card-head">
              <Target size={15} />
              <div className="novel-spb-card-heading">
                <h3>当前定位概览</h3>
                <p className="novel-meta">随草稿实时更新；空字段显示「未填写」。</p>
              </div>
            </header>
            <dl className="novel-spb-meta-list">
              <SpbMetaRow label="核心卖点" value={draft.premise} />
              <SpbMetaRow label="一句话故事" value={draft.logline} />
              <SpbMetaRow label="故事主题" value={draft.theme} />
            </dl>
          </section>

          <section className="novel-spb-card" aria-label="字段说明">
            <header className="novel-spb-card-head">
              <Info size={15} />
              <div className="novel-spb-card-heading">
                <h3>字段说明</h3>
                <p className="novel-meta">只解释本页字段用途与校验上限，不自动推荐内容。</p>
              </div>
            </header>
            <dl className="novel-spb-help">
              {BRIEF_HELP.map((item) => (
                <div key={item.label} className="novel-spb-help-row">
                  <dt>{item.label}</dt>
                  <dd>{item.text}</dd>
                </div>
              ))}
            </dl>
          </section>
        </aside>
      </div>

      <div className="novel-form-actions novel-spb-footer">
        {editing ? (
          <>
            <button
              type="button"
              className="novel-btn"
              disabled={archived || saving}
              onClick={() => void save()}
            >
              {saving ? "保存中…" : "保存企划"}
            </button>
            <button
              type="button"
              className="novel-btn-ghost"
              disabled={saving}
              onClick={discardEdits}
            >
              取消
            </button>
          </>
        ) : (
          <button
            type="button"
            className="novel-btn"
            disabled={archived}
            data-tip={archived ? "项目已归档，恢复为进行中后才能修改" : undefined}
            onClick={() => setEditing(true)}
          >
            <PenLine size={14} /> 编辑企划
          </button>
        )}
        <span
          className="novel-spb-save-state"
          data-state={editing ? (dirty ? "dirty" : "clean") : "saved"}
          role="status"
        >
          {editing
            ? dirty
              ? "有未保存修改"
              : "当前内容与已保存版本一致"
            : brief
              ? `已保存 · 上次保存：${brief.updatedAt.replace("T", " ").slice(0, 19)}`
              : "尚未创建企划"}
        </span>
      </div>
    </div>
  );
}

// ── 大纲 ────────────────────────────────────────────────────────────

function OutlineBoard({
  projectId,
  snapshot,
  chapters,
  archived,
  refresh,
  onNotice,
  onGoPlotlines,
}: {
  projectId: string;
  snapshot: NovelStoryPlanningSnapshot;
  chapters: NovelChapterSummary[];
  archived: boolean;
  refresh: () => Promise<void>;
  onNotice: CreativeModuleProps["onNotice"];
  onGoPlotlines: () => void;
}) {
  const nodes = snapshot.nodes;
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
  const [selectedId, setSelectedId] = useState<string | null>(nodes[0]?.id ?? null);
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState<OutlineNodeDraft | null>(null);
  const [errors, setErrors] = useState<FieldErrors<keyof OutlineNodeDraft>>({});
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [plotlineIds, setPlotlineIds] = useState<string[]>([]);
  const [dragId, setDragId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<NovelOutlineNode | null>(null);

  const selected = nodes.find((node) => node.id === selectedId) ?? null;

  useEffect(() => {
    if (creating) return;
    if (selectedId && nodes.some((node) => node.id === selectedId)) {
      const node = nodes.find((item) => item.id === selectedId)!;
      setDraft(nodeDraft(node));
      setPlotlineIds(
        snapshot.nodePlotlines
          .filter((link) => link.nodeId === node.id)
          .map((link) => link.plotlineId),
      );
      return;
    }
    const first = nodes[0] ?? null;
    setSelectedId(first?.id ?? null);
    setDraft(first ? nodeDraft(first) : null);
    setPlotlineIds(
      first
        ? snapshot.nodePlotlines
            .filter((link) => link.nodeId === first.id)
            .map((link) => link.plotlineId)
        : [],
    );
    setCreating(false);
  }, [nodes, snapshot.nodePlotlines, selectedId, creating]);

  function select(node: NovelOutlineNode) {
    setCreating(false);
    setSelectedId(node.id);
    setDraft(nodeDraft(node));
    setPlotlineIds(
      snapshot.nodePlotlines
        .filter((link) => link.nodeId === node.id)
        .map((link) => link.plotlineId),
    );
    setErrors({});
    setSaveError(null);
  }

  function startNew(parentId: string | null) {
    const siblings = nodes.filter((node) => node.parentId === parentId);
    setCreating(true);
    setSelectedId(null);
    setErrors({});
    setSaveError(null);
    setPlotlineIds([]);
    setDraft({
      parentId,
      nodeKind: "beat",
      title: "",
      summary: "",
      status: "planned",
      targetChapterId: null,
      sortOrder: siblings.length,
    });
  }

  async function save() {
    if (!draft) return;
    const result = validateOutlineNodeDraft(draft, creating ? undefined : selectedId ?? undefined);
    if (!result.ok) {
      setErrors(result.errors);
      setSaveError("请先修正标红字段");
      return;
    }
    setSaving(true);
    setSaveError(null);
    setErrors({});
    try {
      const saved = await novelOutlineNodeSave(projectId, result.value, creating ? null : selectedId);
      await novelOutlineNodePlotlinesSet(projectId, saved.id, plotlineIds);
      onNotice("ok", creating ? "大纲节点已创建" : "大纲节点已保存");
      setCreating(false);
      setSelectedId(saved.id);
      await refresh();
    } catch (error) {
      setSaveError(errorText(error));
    } finally {
      setSaving(false);
    }
  }

  async function moveNode(nodeId: string, parentId: string | null, sortOrder: number) {
    const result = canMoveOutlineNode(nodes, nodeId, parentId);
    if (!result.ok) {
      const reason =
        result.reason === "cycle"
          ? "不能移动到自己的子节点下"
          : result.reason === "self-parent"
            ? "节点不能以自身为父级"
            : "目标父级无效";
      onNotice("error", reason);
      return;
    }
    try {
      await novelOutlineNodeMove(projectId, nodeId, parentId, sortOrder);
      onNotice("ok", "大纲顺序已更新");
      setSelectedId(nodeId);
      await refresh();
    } catch (error) {
      onNotice("error", errorText(error));
    }
  }

  async function reorder(parentId: string | null, orderedIds: string[]) {
    if (archived) return;
    try {
      await novelOutlineReorder(projectId, parentId, orderedIds);
      onNotice("ok", "同级顺序已保存");
      await refresh();
    } catch (error) {
      onNotice("error", errorText(error));
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    try {
      await novelOutlineNodeDelete(projectId, deleteTarget.id, true);
      onNotice("ok", "大纲节点及其子节点已删除");
      setDeleteTarget(null);
      setSelectedId(null);
      await refresh();
    } catch (error) {
      onNotice("error", errorText(error));
    }
  }

  const baseNodeDraft = selected ? nodeDraft(selected) : null;
  /** 新建节点只有填过内容才算未保存；编辑节点按与已保存基线比较。 */
  const outlineDirty = creating
    ? Boolean(draft && (draft.title.trim() || draft.summary.trim()))
    : Boolean(draft) && !sameOutlineNodeDraft(draft, baseNodeDraft);

  /** 放弃未保存修改：关闭新建或恢复当前节点的已保存草稿。 */
  function discardOutlineEdits() {
    setErrors({});
    setSaveError(null);
    if (creating) {
      setCreating(false);
      const first = nodes[0] ?? null;
      setSelectedId(first?.id ?? null);
      setDraft(first ? nodeDraft(first) : null);
      setPlotlineIds(
        first
          ? snapshot.nodePlotlines
              .filter((link) => link.nodeId === first.id)
              .map((link) => link.plotlineId)
          : [],
      );
      return;
    }
    if (selected) {
      setDraft(nodeDraft(selected));
      setPlotlineIds(
        snapshot.nodePlotlines
          .filter((link) => link.nodeId === selected.id)
          .map((link) => link.plotlineId),
      );
    }
  }

  useModuleGuard({
    id: `novel-story-planning-outline:${projectId}`,
    label: "大纲节点编辑",
    dirty: outlineDirty && !archived,
    discard: discardOutlineEdits,
  });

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

  const hasEditor = creating || Boolean(selected);

  function renderNode(node: NovelOutlineNode, depth: number) {
    const childCount = nodes.filter((item) => item.parentId === node.id).length;
    const children = treeCycleChildren(tree, node.id);
    return (
      <li key={node.id}>
        <div
          className={`novel-planning-node${node.id === selectedId ? " is-active" : ""}`}
          style={{ paddingLeft: `${8 + depth * 16}px` }}
          draggable={!archived}
          onDragStart={() => setDragId(node.id)}
          onDragEnd={() => setDragId(null)}
          onDragOver={(event) => {
            if (!archived && dragId && dragId !== node.id) event.preventDefault();
          }}
          onDrop={(event) => {
            event.preventDefault();
            if (!dragId || dragId === node.id) return;
            void moveNode(dragId, node.parentId, node.sortOrder);
            setDragId(null);
          }}
        >
          <button type="button" className="novel-planning-node-main" onClick={() => select(node)}>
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
        {children.length > 0 && (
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
          disabled={archived}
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
      {saveError && <div className="novel-banner novel-banner-error" role="alert">{saveError}</div>}

      {nodes.length === 0 && !creating ? (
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
              disabled={archived}
              onClick={() => startNew(null)}
            >
              <Plus size={14} /> 创建第一个大纲节点
            </button>
          }
          secondaryAction={
            <button
              type="button"
              className="novel-btn-ghost"
              disabled={archived}
              onClick={onGoPlotlines}
            >
              <Plus size={14} /> 新建剧情线
            </button>
          }
        />
      ) : (
        <div className="novel-planning-grid">
          <div className="novel-outline-pane" aria-label="大纲树">
            {nodes.length === 0 ? (
              <p className="novel-muted">正在编辑新节点…</p>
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
                <button type="button" className="novel-btn" disabled={archived || saving} onClick={() => void save()}>
                  {saving ? "保存中…" : creating ? "创建节点" : "保存节点"}
                </button>
                {!creating && selected && (
                  <>
                    <button
                      type="button"
                      className="novel-btn-ghost"
                      disabled={archived || saving}
                      onClick={() => startNew(selected.id)}
                    >
                      新建子节点
                    </button>
                    <button
                      type="button"
                      className="novel-btn-ghost is-danger"
                      disabled={archived || saving}
                      onClick={() => setDeleteTarget(selected)}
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
                    disabled={archived || saving}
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
                    disabled={archived || saving}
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
      )}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="删除大纲节点？"
        danger
        confirmLabel="级联删除"
        detail={
          deleteTarget
            ? `“${deleteTarget.title}”及其 ${countDescendants(nodes, deleteTarget.id)} 个子节点会一起删除；正文与人物不受影响。`
            : undefined
        }
        onCancel={() => setDeleteTarget(null)}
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

// ── 剧情线 ──────────────────────────────────────────────────────────

function PlotlineBoard({
  projectId,
  snapshot,
  archived,
  refresh,
  onNotice,
}: {
  projectId: string;
  snapshot: NovelStoryPlanningSnapshot;
  archived: boolean;
  refresh: () => Promise<void>;
  onNotice: CreativeModuleProps["onNotice"];
}) {
  const plotlines = snapshot.plotlines;
  const [selectedId, setSelectedId] = useState<string | null>(plotlines[0]?.id ?? null);
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState<PlotlineDraft | null>(null);
  const [errors, setErrors] = useState<FieldErrors<keyof PlotlineDraft>>({});
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<NovelPlotline | null>(null);

  const selected = plotlines.find((plotline) => plotline.id === selectedId) ?? null;

  useEffect(() => {
    if (creating) return;
    if (selectedId && plotlines.some((plotline) => plotline.id === selectedId)) {
      const plotline = plotlines.find((item) => item.id === selectedId)!;
      setDraft(plotlineDraft(plotline));
      return;
    }
    const first = plotlines[0] ?? null;
    setSelectedId(first?.id ?? null);
    setDraft(first ? plotlineDraft(first) : null);
    setCreating(false);
  }, [plotlines, selectedId, creating]);

  function select(plotline: NovelPlotline) {
    setCreating(false);
    setSelectedId(plotline.id);
    setDraft(plotlineDraft(plotline));
    setErrors({});
    setSaveError(null);
  }

  function startNew() {
    setCreating(true);
    setSelectedId(null);
    setDraft({
      name: "",
      kind: "main",
      coreQuestion: "",
      summary: "",
      status: "planned",
      sortOrder: plotlines.length,
    });
    setErrors({});
    setSaveError(null);
  }

  async function save() {
    if (!draft) return;
    const result = validatePlotlineDraft(draft);
    if (!result.ok) {
      setErrors(result.errors);
      setSaveError("请先修正标红字段");
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const saved = await novelPlotlineSave(projectId, result.value, creating ? null : selectedId);
      onNotice("ok", creating ? "剧情线已创建" : "剧情线已保存");
      setCreating(false);
      setSelectedId(saved.id);
      await refresh();
    } catch (error) {
      setSaveError(errorText(error));
    } finally {
      setSaving(false);
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    try {
      await novelPlotlineDelete(projectId, deleteTarget.id);
      onNotice("ok", "剧情线已删除；关联节点保留");
      setDeleteTarget(null);
      setSelectedId(null);
      await refresh();
    } catch (error) {
      onNotice("error", errorText(error));
    }
  }

  async function movePlotline(delta: number) {
    if (!selected) return;
    const ordered = plotlines
      .slice()
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((plotline) => plotline.id);
    const index = ordered.indexOf(selected.id);
    const next = index + delta;
    if (next < 0 || next >= ordered.length) return;
    [ordered[index], ordered[next]] = [ordered[next], ordered[index]];
    try {
      await novelPlotlineReorder(projectId, ordered);
      onNotice("ok", "剧情线顺序已保存");
      await refresh();
    } catch (error) {
      onNotice("error", errorText(error));
    }
  }

  const nodeCount = (plotlineId: string) =>
    snapshot.nodePlotlines.filter((link) => link.plotlineId === plotlineId).length;

  const basePlotlineDraft = selected ? plotlineDraft(selected) : null;
  const plotlineDirty = creating
    ? Boolean(
        draft &&
          (draft.name.trim() ||
            draft.coreQuestion.trim() ||
            draft.summary.trim() ||
            draft.kind !== "main" ||
            draft.status !== "planned")
      )
    : Boolean(draft) && !samePlotlineDraft(draft, basePlotlineDraft);

  /** 放弃未保存修改：关闭新建或恢复当前剧情线的已保存草稿。 */
  function discardPlotlineEdits() {
    setErrors({});
    setSaveError(null);
    if (creating) {
      setCreating(false);
      const first = plotlines[0] ?? null;
      setSelectedId(first?.id ?? null);
      setDraft(first ? plotlineDraft(first) : null);
      return;
    }
    if (selected) setDraft(plotlineDraft(selected));
  }

  useModuleGuard({
    id: `novel-story-planning-plotlines:${projectId}`,
    label: "剧情线编辑",
    dirty: plotlineDirty && !archived,
    discard: discardPlotlineEdits,
  });

  return (
    <div className="novel-planning-body">
      <div className="novel-planning-lead novel-planning-lead-row">
        <div>
          <h2>剧情线</h2>
          <p className="novel-meta">
            主线与支线独立于大纲树；节点可以同时属于多条剧情线，删除剧情线不删除节点。
          </p>
        </div>
        <button type="button" className="novel-btn" disabled={archived} onClick={startNew}>
          <Plus size={14} /> 新建剧情线
        </button>
      </div>
      {saveError && <div className="novel-banner novel-banner-error" role="alert">{saveError}</div>}

      {plotlines.length === 0 && !creating ? (
        <EmptyState
          size="lg"
          framed
          icon={<Route size={22} />}
          title="还没有剧情线"
          hint="剧情线是跨多个大纲节点持续推进的叙事轨迹（主线、支线、人物线、悬念线）。先把主线写清楚，再按需要补其他线；删除剧情线不会删除节点。"
          action={
            <button type="button" className="novel-btn" disabled={archived} onClick={startNew}>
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
                      className={`novel-planning-list-row${plotline.id === selectedId ? " is-active" : ""}`}
                      onClick={() => select(plotline)}
                    >
                      <span className="novel-row-main">
                        <span className="novel-row-line">
                          <span className="novel-row-name">{plotline.name}</span>
                          <span className="novel-row-status" data-status={plotline.status}>
                            {PLOTLINE_STATUS_LABELS[plotline.status]}
                          </span>
                        </span>
                        <span className="novel-row-meta">
                          {PLOTLINE_KIND_LABELS[plotline.kind]} · {nodeCount(plotline.id)} 个节点
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          {(creating || selected) && draft && (
            <div className="novel-outline-editor">
              <div className="novel-section-head">
                <h3 className="novel-section-title">{creating ? "新建剧情线" : "编辑剧情线"}</h3>
              </div>
              <Field label="名称" htmlFor="plotline-name">
                <input
                  id="plotline-name"
                  className="novel-input"
                  value={draft.name}
                  disabled={archived || saving}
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
                    disabled={archived || saving}
                    onChange={(kind) => setDraft({ ...draft, kind })}
                  />
                </Field>
                <Field label="状态">
                  <Select
                    ariaLabel="剧情线状态"
                    value={draft.status}
                    options={PLOTLINE_STATUS_OPTIONS}
                    disabled={archived || saving}
                    onChange={(status) => setDraft({ ...draft, status })}
                  />
                </Field>
              </div>
              <Field label="核心问题" htmlFor="plotline-question" hint="这条线持续追问什么？">
                <textarea
                  id="plotline-question"
                  className="novel-textarea"
                  value={draft.coreQuestion}
                  disabled={archived || saving}
                  onChange={(event) => setDraft({ ...draft, coreQuestion: event.target.value })}
                />
              </Field>
              <Field label="摘要" htmlFor="plotline-summary">
                <textarea
                  id="plotline-summary"
                  className="novel-textarea novel-textarea-lg"
                  value={draft.summary}
                  disabled={archived || saving}
                  onChange={(event) => setDraft({ ...draft, summary: event.target.value })}
                />
              </Field>
              <div className="novel-form-actions">
                <button type="button" className="novel-btn" disabled={archived || saving} onClick={() => void save()}>
                  {saving ? "保存中…" : creating ? "创建剧情线" : "保存剧情线"}
                </button>
                {!creating && selected && (
                  <>
                    <button
                      type="button"
                      className="novel-btn-ghost"
                      disabled={archived || saving}
                      onClick={() => void movePlotline(-1)}
                    >
                      上移
                    </button>
                    <button
                      type="button"
                      className="novel-btn-ghost"
                      disabled={archived || saving}
                      onClick={() => void movePlotline(1)}
                    >
                      下移
                    </button>
                    <button
                      type="button"
                      className="novel-btn-ghost is-danger"
                      disabled={archived || saving}
                      onClick={() => setDeleteTarget(selected)}
                    >
                      <Trash2 size={14} /> 删除
                    </button>
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      )}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="删除剧情线？"
        danger
        confirmLabel="删除剧情线"
        detail={
          deleteTarget
            ? `“${deleteTarget.name}”会从 ${nodeCount(deleteTarget.id)} 个节点的关联中移除；节点与正文保留。`
            : undefined
        }
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void confirmDelete()}
      />
    </div>
  );
}

// ── 主面板 ──────────────────────────────────────────────────────────

export function StoryPlanningPanel({ projectId, projectName, archived, onNotice }: CreativeModuleProps) {
  const [tab, setTab] = useState<PlanningTab>("brief");
  const [snapshot, setSnapshot] = useState<NovelStoryPlanningSnapshot | null>(null);
  const [chapters, setChapters] = useState<NovelChapterSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const seqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      seqRef.current += 1;
    };
  }, []);

  useEffect(() => {
    setSnapshot(null);
    setChapters([]);
    setTab("brief");
  }, [projectId]);

  const load = async () => {
    const seq = ++seqRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const [planning, chapterResult] = await Promise.all([
        novelStoryPlanningSnapshot(projectId),
        novelChapterList(projectId),
      ]);
      if (!mountedRef.current || seq !== seqRef.current) return;
      setSnapshot(planning);
      setChapters(chapterResult.chapters);
    } catch (error) {
      if (!mountedRef.current || seq !== seqRef.current) return;
      setLoadError(errorText(error));
    } finally {
      if (mountedRef.current && seq === seqRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  async function refresh() {
    const seq = ++seqRef.current;
    try {
      const [planning, chapterResult] = await Promise.all([
        novelStoryPlanningSnapshot(projectId),
        novelChapterList(projectId),
      ]);
      if (!mountedRef.current || seq !== seqRef.current) return;
      setSnapshot(planning);
      setChapters(chapterResult.chapters);
      setLoadError(null);
    } catch (error) {
      if (!mountedRef.current || seq !== seqRef.current) return;
      setLoadError(errorText(error));
      onNotice("error", errorText(error));
    }
  }

  return (
    <div className="novel-planning-root novel-sp-root">
      <div className="novel-planning-tabs" role="tablist" aria-label="故事规划">
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            className={`novel-planning-tab${tab === item.id ? " is-active" : ""}`}
            onClick={() => setTab(item.id)}
          >
            {item.icon}
            <span>{item.label}</span>
            {snapshot && (
              <span className="novel-count">
                {item.id === "brief"
                  ? snapshot.brief
                    ? "已建立"
                    : "未建立"
                  : item.id === "outline"
                    ? snapshot.nodes.length
                    : snapshot.plotlines.length}
              </span>
            )}
          </button>
        ))}
      </div>

      {archived && <StoryArchivedBanner />}
      {loadError && <LoadError message={loadError} onRetry={() => void load()} />}
      {loading && !snapshot && <p className="novel-muted">加载故事规划…</p>}

      {snapshot && (
        <>
          {tab === "brief" && (
            <BriefForm
              projectId={projectId}
              brief={snapshot.brief}
              projectName={projectName}
              archived={archived}
              onSaved={refresh}
              onNotice={onNotice}
            />
          )}
          {tab === "outline" && (
            <OutlineBoard
              projectId={projectId}
              snapshot={snapshot}
              chapters={chapters}
              archived={archived}
              refresh={async () => {
                await refresh();
              }}
              onNotice={onNotice}
              onGoPlotlines={() => setTab("plotlines")}
            />
          )}
          {tab === "plotlines" && (
            <PlotlineBoard
              projectId={projectId}
              snapshot={snapshot}
              archived={archived}
              refresh={refresh}
              onNotice={onNotice}
            />
          )}
        </>
      )}
    </div>
  );
}

