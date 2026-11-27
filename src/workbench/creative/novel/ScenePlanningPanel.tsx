//! 小说 Phase 2「场景规划」模块：章节内场景列表 + 计划字段 + 关联。
//!
//! 场景是计划单位，不是正文存储单位：正文仍只写 `novel_chapters.content`，
//! 场景摘要不会复制正文，也不保存字符 offset。章节允许零场景直接写作。

import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  Plus,
  Trash2,
} from "lucide-react";
import { ConfirmDialog, EmptyState, Select, type SelectOption } from "../../../components/ui";
import type { CreativeModuleProps } from "../types";
import {
  novelChapterList,
  novelCharacterList,
  novelSceneDelete,
  novelSceneLinksSet,
  novelScenePlanningSnapshot,
  novelSceneReorder,
  novelSceneSave,
  novelStoryPlanningSnapshot,
  novelTimelineSnapshot,
  novelWorldviewList,
} from "./ipc";
import type { NovelChapterSummary, NovelCharacter, NovelWorldviewEntry } from "./types";
import type { NovelOutlineNode, NovelPlotline } from "./storyPlanning";
import type {
  NovelSceneLink,
  NovelScenePlan,
  NovelTimelineEvent,
  SceneLinkDraft,
  ScenePlanDraft,
  SceneStatus,
  TimelineFieldErrors,
} from "./timelineScene";
import {
  SCENE_LINK_ENTITY_LABELS,
  SCENE_STATUSES,
  SCENE_STATUS_LABELS,
  emptySceneDraft,
  sceneChapterScenes,
  sceneDraftFrom,
  validateSceneDraft,
} from "./timelineScene";
import { Field, FormSection, LoadError, errorText } from "./shared";

const SCENE_STATUS_OPTIONS: SelectOption<SceneStatus>[] = SCENE_STATUSES.map((status) => ({
  value: status,
  label: SCENE_STATUS_LABELS[status],
}));

function ArchivedSceneBanner() {
  return (
    <div className="novel-banner novel-banner-archived" role="status">
      项目已归档，场景规划只读；恢复为进行中后才能新增、编辑、排序或删除。
    </div>
  );
}

type SceneData = {
  scenes: NovelScenePlan[];
  links: NovelSceneLink[];
  chapters: NovelChapterSummary[];
  characters: NovelCharacter[];
  worldviews: NovelWorldviewEntry[];
  plotlines: NovelPlotline[];
  nodes: NovelOutlineNode[];
  events: NovelTimelineEvent[];
};

function useSceneData(projectId: string) {
  const [data, setData] = useState<SceneData>({
    scenes: [],
    links: [],
    chapters: [],
    characters: [],
    worldviews: [],
    plotlines: [],
    nodes: [],
    events: [],
  });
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

  async function load(showSpinner = false) {
    const seq = ++seqRef.current;
    if (showSpinner) setLoading(true);
    setLoadError(null);
    try {
      const [
        sceneResult,
        chapterResult,
        characterResult,
        worldviewResult,
        planning,
        timeline,
      ] = await Promise.all([
        novelScenePlanningSnapshot(projectId),
        novelChapterList(projectId),
        novelCharacterList(projectId),
        novelWorldviewList(projectId),
        novelStoryPlanningSnapshot(projectId),
        novelTimelineSnapshot(projectId),
      ]);
      if (!mountedRef.current || seq !== seqRef.current) return;
      setData({
        scenes: sceneResult.scenes,
        links: sceneResult.links,
        chapters: chapterResult.chapters,
        characters: characterResult.characters,
        worldviews: worldviewResult.entries,
        plotlines: planning.plotlines,
        nodes: planning.nodes,
        events: timeline.events,
      });
      setLoadError(null);
    } catch (error) {
      if (!mountedRef.current || seq !== seqRef.current) return;
      setLoadError(errorText(error));
    } finally {
      if (mountedRef.current && seq === seqRef.current) setLoading(false);
    }
  }

  useEffect(() => {
    void load(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  return { ...data, loading, loadError, reload: () => load(false) };
}

function SceneFields({
  draft,
  setDraft,
  errors,
  archived,
  saving,
  chapter,
  characters,
  locations,
}: {
  draft: ScenePlanDraft;
  setDraft: (draft: ScenePlanDraft) => void;
  errors: TimelineFieldErrors;
  archived: boolean;
  saving: boolean;
  chapter: NovelChapterSummary | null;
  characters: NovelCharacter[];
  locations: NovelWorldviewEntry[];
}) {
  const characterOptions: SelectOption<string>[] = characters.map((item) => ({
    value: item.id,
    label: item.name,
  }));
  const locationOptions: SelectOption<string>[] = locations.map((item) => ({
    value: item.id,
    label: item.name,
  }));
  return (
    <div className="novel-scene-fields">
      <div className="novel-scene-context">
        <BookOpen size={13} />
        <span>
          所属章节：<strong>{chapter?.title ?? "未选择"}</strong>
          {chapter ? ` · 正文已有 ${chapter.wordCount} 字` : ""}
        </span>
      </div>
      <Field label="场景标题" htmlFor="scene-title" hint="必填；不是正文章节标题">
        <input
          id="scene-title"
          className="novel-input"
          value={draft.title}
          disabled={archived || saving}
          aria-invalid={Boolean(errors.title)}
          onChange={(event) => setDraft({ ...draft, title: event.target.value })}
        />
        {errors.title && <span className="novel-field-error">{errors.title}</span>}
      </Field>
      <Field label="场景摘要" htmlFor="scene-summary" hint="计划摘要，不复制正文">
        <textarea
          id="scene-summary"
          className="novel-textarea"
          rows={3}
          value={draft.summary}
          disabled={archived || saving}
          onChange={(event) => setDraft({ ...draft, summary: event.target.value })}
        />
      </Field>
      <div className="novel-field-grid">
        <Field label="场景目的" htmlFor="scene-goal">
          <textarea
            id="scene-goal"
            className="novel-textarea"
            rows={2}
            value={draft.sceneGoal}
            disabled={archived || saving}
            onChange={(event) => setDraft({ ...draft, sceneGoal: event.target.value })}
          />
        </Field>
        <Field label="冲突" htmlFor="scene-conflict">
          <textarea
            id="scene-conflict"
            className="novel-textarea"
            rows={2}
            value={draft.conflict}
            disabled={archived || saving}
            onChange={(event) => setDraft({ ...draft, conflict: event.target.value })}
          />
        </Field>
        <Field label="结果 / 局势变化" htmlFor="scene-outcome">
          <textarea
            id="scene-outcome"
            className="novel-textarea"
            rows={2}
            value={draft.outcome}
            disabled={archived || saving}
            onChange={(event) => setDraft({ ...draft, outcome: event.target.value })}
          />
        </Field>
        <Field label="POV 人物">
          <Select
            ariaLabel="场景 POV 人物"
            value={draft.povCharacterId}
            options={characterOptions}
            placeholder="不指定 POV"
            disabled={archived || saving}
            onChange={(id) => setDraft({ ...draft, povCharacterId: id || null })}
          />
        </Field>
        <Field label="地点" hint="只接受当前项目 kind=location">
          <Select
            ariaLabel="场景地点"
            value={draft.locationId}
            options={locationOptions}
            placeholder="不指定地点"
            disabled={archived || saving}
            onChange={(id) => setDraft({ ...draft, locationId: id || null })}
          />
        </Field>
        <Field label="预计字数" htmlFor="scene-target-words">
          <input
            id="scene-target-words"
            type="number"
            min={0}
            max={100000}
            className="novel-input"
            value={draft.targetWordCount}
            disabled={archived || saving}
            onChange={(event) =>
              setDraft({ ...draft, targetWordCount: Number(event.target.value) })
            }
          />
        </Field>
        <Field label="起始情绪" htmlFor="scene-emotion-start">
          <input
            id="scene-emotion-start"
            className="novel-input"
            value={draft.emotionalStart}
            disabled={archived || saving}
            onChange={(event) => setDraft({ ...draft, emotionalStart: event.target.value })}
          />
        </Field>
        <Field label="结束情绪" htmlFor="scene-emotion-end">
          <input
            id="scene-emotion-end"
            className="novel-input"
            value={draft.emotionalEnd}
            disabled={archived || saving}
            onChange={(event) => setDraft({ ...draft, emotionalEnd: event.target.value })}
          />
        </Field>
        <Field label="故事时间说明" htmlFor="scene-story-time" hint="自由描述；精确时间请去时间线">
          <input
            id="scene-story-time"
            className="novel-input"
            value={draft.storyTimeRef}
            disabled={archived || saving}
            onChange={(event) => setDraft({ ...draft, storyTimeRef: event.target.value })}
          />
        </Field>
        <Field label="场景状态">
          <Select
            ariaLabel="场景状态"
            value={draft.status}
            options={SCENE_STATUS_OPTIONS}
            disabled={archived || saving}
            onChange={(status) => setDraft({ ...draft, status })}
          />
        </Field>
      </div>
    </div>
  );
}

function SceneLinks({
  selected,
  draftLinks,
  setDraftLinks,
  archived,
  saving,
  characters,
  plotlines,
  nodes,
  events,
}: {
  selected: NovelScenePlan | null;
  draftLinks: SceneLinkDraft[];
  setDraftLinks: (links: SceneLinkDraft[]) => void;
  archived: boolean;
  saving: boolean;
  characters: NovelCharacter[];
  plotlines: NovelPlotline[];
  nodes: NovelOutlineNode[];
  events: NovelTimelineEvent[];
}) {
  const groups: Array<{
    type: SceneLinkDraft["entityType"];
    label: string;
    items: Array<{ id: string; name: string }>;
  }> = [
    {
      type: "character",
      label: SCENE_LINK_ENTITY_LABELS.character,
      items: characters.map((item) => ({ id: item.id, name: item.name })),
    },
    {
      type: "plotline",
      label: SCENE_LINK_ENTITY_LABELS.plotline,
      items: plotlines.map((item) => ({ id: item.id, name: item.name })),
    },
    {
      type: "outline_node",
      label: SCENE_LINK_ENTITY_LABELS.outline_node,
      items: nodes.map((item) => ({ id: item.id, name: item.title })),
    },
    {
      type: "timeline_event",
      label: SCENE_LINK_ENTITY_LABELS.timeline_event,
      items: events.map((item) => ({ id: item.id, name: item.title })),
    },
  ];

  const isSelected = (type: SceneLinkDraft["entityType"], id: string) =>
    draftLinks.some((link) => link.entityType === type && link.entityId === id);

  function toggle(type: SceneLinkDraft["entityType"], id: string) {
    setDraftLinks(
      isSelected(type, id)
        ? draftLinks.filter((link) => !(link.entityType === type && link.entityId === id))
        : [...draftLinks, { entityType: type, entityId: id, role: "", note: "" }],
    );
  }

  if (!selected) {
    return <p className="novel-muted">先保存场景，再关联人物、剧情线、大纲 Beat 与时间事件。</p>;
  }

  return (
    <div className="novel-scene-links">
      <p className="novel-meta">
        场景参与者、剧情线、大纲 Beat 与时间事件用独立关联行保存；地点在上面字段中直接选择。
      </p>
      {groups.map((group) => (
        <FormSection key={group.type} title={`${group.label}（${group.items.length}）`}>
          {group.items.length === 0 ? (
            <p className="novel-muted">当前项目暂无可用{group.label}。</p>
          ) : (
            <div className="novel-check-grid">
              {group.items.map((item) => (
                <label key={`${group.type}:${item.id}`} className="novel-check-row">
                  <input
                    type="checkbox"
                    checked={isSelected(group.type, item.id)}
                    disabled={archived || saving}
                    onChange={() => toggle(group.type, item.id)}
                  />
                  <span>{item.name}</span>
                </label>
              ))}
            </div>
          )}
        </FormSection>
      ))}
    </div>
  );
}

function SceneDetail({
  selected,
  creating,
  chapter,
  draft,
  setDraft,
  archived,
  saving,
  saveError,
  onSave,
  onDelete,
  links,
  setLinks,
  linksSaving,
  linksError,
  saveLinks,
  characters,
  plotlines,
  nodes,
  events,
  locations,
}: {
  selected: NovelScenePlan | null;
  creating: boolean;
  chapter: NovelChapterSummary | null;
  draft: ScenePlanDraft;
  setDraft: (draft: ScenePlanDraft) => void;
  archived: boolean;
  saving: boolean;
  saveError: string | null;
  onSave: () => void;
  onDelete: () => void;
  links: SceneLinkDraft[];
  setLinks: (links: SceneLinkDraft[]) => void;
  linksSaving: boolean;
  linksError: string | null;
  saveLinks: () => Promise<void>;
  characters: NovelCharacter[];
  plotlines: NovelPlotline[];
  nodes: NovelOutlineNode[];
  events: NovelTimelineEvent[];
  locations: NovelWorldviewEntry[];
}) {
  const [tab, setTab] = useState<"fields" | "links">("fields");
  useEffect(() => {
    setTab("fields");
  }, [selected?.id, creating]);

  return (
    <aside className="novel-scene-detail" aria-label="场景规划详情">
      <header className="novel-scene-detail-head">
        <div>
          <p className="novel-meta">{creating ? "新建场景" : "场景详情"}</p>
          <h2>{creating ? "未命名场景" : selected?.title ?? "场景"}</h2>
        </div>
        {!creating && selected && (
          <button
            type="button"
            className="novel-icon-btn"
            aria-label="删除场景"
            data-tip="删除场景"
            disabled={archived || saving}
            onClick={onDelete}
          >
            <Trash2 size={13} />
          </button>
        )}
      </header>
      {saveError && <div className="novel-banner novel-banner-error" role="alert">{saveError}</div>}
      {linksError && <div className="novel-banner novel-banner-error" role="alert">{linksError}</div>}
      <div className="novel-planning-tabs" role="tablist" aria-label="场景详情页签">
        {[
          { id: "fields" as const, label: "计划字段" },
          { id: "links" as const, label: "关联" },
        ].map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            className={`novel-planning-tab${tab === item.id ? " is-active" : ""}`}
            onClick={() => setTab(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>
      {tab === "fields" ? (
        <>
          <SceneFields
            draft={draft}
            setDraft={setDraft}
            errors={validateSceneDraft(draft)}
            archived={archived}
            saving={saving}
            chapter={chapter}
            characters={characters}
            locations={locations}
          />
          <div className="novel-form-actions">
            <button
              type="button"
              className="novel-btn novel-btn-primary"
              disabled={archived || saving || !draft.chapterId}
              onClick={onSave}
            >
              {saving ? "保存中…" : creating ? "创建场景" : "保存场景"}
            </button>
            {selected && (
              <button type="button" className="novel-btn" onClick={() => setTab("links")}>
                维护关联
              </button>
            )}
          </div>
        </>
      ) : (
        <>
          <SceneLinks
            selected={selected}
            draftLinks={links}
            setDraftLinks={setLinks}
            archived={archived}
            saving={saving || linksSaving}
            characters={characters}
            plotlines={plotlines}
            nodes={nodes}
            events={events}
          />
          {selected && (
            <div className="novel-form-actions">
              <button
                type="button"
                className="novel-btn novel-btn-primary"
                disabled={archived || saving || linksSaving}
                onClick={() => void saveLinks()}
              >
                {linksSaving ? "保存中…" : "保存关联"}
              </button>
            </div>
          )}
        </>
      )}
    </aside>
  );
}

function SceneList({
  scenes,
  selectedId,
  onSelect,
  onCreate,
  onMove,
  onDelete,
  archived,
  busy,
}: {
  scenes: NovelScenePlan[];
  selectedId: string | null;
  onSelect: (scene: NovelScenePlan) => void;
  onCreate: () => void;
  onMove: (scene: NovelScenePlan, direction: -1 | 1) => void;
  onDelete: (scene: NovelScenePlan) => void;
  archived: boolean;
  busy: boolean;
}) {
  const [dragId, setDragId] = useState<string | null>(null);
  return (
    <section className="novel-scene-list" aria-label="章节场景列表">
      <header className="novel-scene-list-head">
        <div>
          <h2>场景</h2>
          <p className="novel-meta">章节内规划顺序，不等于故事时间。</p>
        </div>
        <button
          type="button"
          className="novel-btn novel-btn-primary"
          disabled={archived || busy}
          onClick={onCreate}
        >
          <Plus size={13} /> 新建
        </button>
      </header>
      {scenes.length === 0 ? (
        <EmptyState
          title="本章没有场景规划"
          hint="可以直接写正文；场景是可选拆解，不会复制或覆盖正文。"
          action={
            <button
              type="button"
              className="novel-btn novel-btn-primary"
              disabled={archived || busy}
              onClick={onCreate}
            >
              新建场景
            </button>
          }
        />
      ) : (
        <ul className="novel-scene-rows">
          {scenes.map((scene, index) => (
            <li
              key={scene.id}
              draggable={!archived && !busy}
              onDragStart={() => setDragId(scene.id)}
              onDragOver={(event) => event.preventDefault()}
              onDrop={() => {
                if (!dragId || dragId === scene.id) {
                  setDragId(null);
                  return;
                }
                const from = scenes.findIndex((item) => item.id === dragId);
                if (from < 0) {
                  setDragId(null);
                  return;
                }
                onMove(scene, from < index ? 1 : -1);
                setDragId(null);
              }}
            >
              <button
                type="button"
                className={`novel-scene-row${selectedId === scene.id ? " is-selected" : ""}`}
                aria-label={`场景 ${scene.title}`}
                onClick={() => onSelect(scene)}
              >
                <span className="novel-scene-order">{index + 1}</span>
                <span className="novel-scene-row-main">
                  <strong>{scene.title}</strong>
                  <span>
                    {SCENE_STATUS_LABELS[scene.status]} · {scene.targetWordCount} 字目标
                  </span>
                </span>
              </button>
              <div className="novel-scene-row-actions">
                <button
                  type="button"
                  className="novel-icon-btn"
                  aria-label={`上移场景 ${scene.title}`}
                  data-tip="上移"
                  disabled={archived || busy || index === 0}
                  onClick={() => onMove(scene, -1)}
                >
                  <ArrowUp size={12} />
                </button>
                <button
                  type="button"
                  className="novel-icon-btn"
                  aria-label={`下移场景 ${scene.title}`}
                  data-tip="下移"
                  disabled={archived || busy || index === scenes.length - 1}
                  onClick={() => onMove(scene, 1)}
                >
                  <ArrowDown size={12} />
                </button>
                <button
                  type="button"
                  className="novel-icon-btn"
                  aria-label={`删除场景 ${scene.title}`}
                  data-tip="删除场景"
                  disabled={archived || busy}
                  onClick={() => onDelete(scene)}
                >
                  <Trash2 size={12} />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function ScenePlanningPanel({ projectId, archived, onNotice }: CreativeModuleProps) {
  const data = useSceneData(projectId);
  const [chapterId, setChapterId] = useState<string>("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState<ScenePlanDraft>(() => emptySceneDraft("", 0));
  const [links, setLinks] = useState<SceneLinkDraft[]>([]);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [linksSaving, setLinksSaving] = useState(false);
  const [linksError, setLinksError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<NovelScenePlan | null>(null);

  useEffect(() => {
    if (data.chapters.length === 0) {
      setChapterId("");
      return;
    }
    if (!data.chapters.some((chapter) => chapter.id === chapterId)) {
      setChapterId(data.chapters[0].id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.chapters]);

  const chapterScenes = useMemo(
    // 依赖必须落在稳定的数据字段上：useSceneData 每次 render 都会返回新对象，
    // 直接依赖 `data` 会让 memo 失效、effect 每次都写 draft/links，形成更新死循环。
    () => sceneChapterScenes({ scenes: data.scenes, links: data.links }, chapterId),
    [data.scenes, data.links, chapterId],
  );
  const chapterOptions = useMemo(
    () => data.chapters.map((item) => ({ value: item.id, label: item.title })),
    [data.chapters],
  );
  const chapter = data.chapters.find((item) => item.id === chapterId) ?? null;
  const selected = data.scenes.find((scene) => scene.id === selectedId) ?? null;
  const locations = data.worldviews.filter((entry) => entry.kind === "location");

  useEffect(() => {
    if (creating) return;
    if (selected && selected.chapterId === chapterId) {
      setDraft(sceneDraftFrom(selected));
      setLinks(
        data.links
          .filter((link) => link.sceneId === selected.id)
          .map((link) => ({
            entityType: link.entityType,
            entityId: link.entityId,
            role: link.role,
            note: link.note,
          })),
      );
      return;
    }
    const first = chapterScenes[0] ?? null;
    setSelectedId(first?.id ?? null);
    setDraft(first ? sceneDraftFrom(first) : emptySceneDraft(chapterId, chapterScenes.length));
    setLinks(
      first
        ? data.links
            .filter((link) => link.sceneId === first.id)
            .map((link) => ({
              entityType: link.entityType,
              entityId: link.entityId,
              role: link.role,
              note: link.note,
            }))
        : [],
    );
  }, [chapterId, chapterScenes, creating, data.links, selected]);

  function selectScene(scene: NovelScenePlan) {
    setCreating(false);
    setSelectedId(scene.id);
    setDraft(sceneDraftFrom(scene));
    setLinks(
      data.links
        .filter((link) => link.sceneId === scene.id)
        .map((link) => ({
          entityType: link.entityType,
          entityId: link.entityId,
          role: link.role,
          note: link.note,
        })),
    );
    setSaveError(null);
    setLinksError(null);
  }

  function startCreate() {
    if (!chapterId) return;
    setCreating(true);
    setSelectedId(null);
    setDraft(emptySceneDraft(chapterId, chapterScenes.length));
    setLinks([]);
    setSaveError(null);
    setLinksError(null);
  }

  async function saveScene() {
    setSaving(true);
    setSaveError(null);
    try {
      const saved = await novelSceneSave(projectId, draft, creating ? null : selectedId);
      if (creating) {
        await novelSceneLinksSet(projectId, saved.id, links);
      }
      setCreating(false);
      setSelectedId(saved.id);
      setDraft(sceneDraftFrom(saved));
      onNotice("ok", creating ? "场景已创建" : "场景已保存");
      await data.reload();
    } catch (error) {
      setSaveError(errorText(error));
    } finally {
      setSaving(false);
    }
  }

  async function saveSceneLinks() {
    if (!selected) return;
    setLinksSaving(true);
    setLinksError(null);
    try {
      await novelSceneLinksSet(projectId, selected.id, links);
      onNotice("ok", "场景关联已保存");
      await data.reload();
    } catch (error) {
      setLinksError(errorText(error));
    } finally {
      setLinksSaving(false);
    }
  }

  async function moveScene(scene: NovelScenePlan, direction: -1 | 1) {
    const index = chapterScenes.findIndex((item) => item.id === scene.id);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= chapterScenes.length) return;
    const ordered = chapterScenes.map((item) => item.id);
    [ordered[index], ordered[target]] = [ordered[target], ordered[index]];
    setSaving(true);
    setSaveError(null);
    try {
      await novelSceneReorder(projectId, chapterId, ordered);
      await data.reload();
    } catch (error) {
      setSaveError(errorText(error));
    } finally {
      setSaving(false);
    }
  }

  async function deleteScene() {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleteTarget(null);
    setSaving(true);
    setSaveError(null);
    try {
      await novelSceneDelete(projectId, target.id);
      onNotice("ok", `已删除场景「${target.title}」`);
      if (selectedId === target.id) {
        setSelectedId(null);
        setCreating(false);
      }
      await data.reload();
    } catch (error) {
      setSaveError(errorText(error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="novel-planning-root novel-scene-root">
      {archived && <ArchivedSceneBanner />}
      {data.loadError && <LoadError message={data.loadError} onRetry={() => void data.reload()} />}
      {data.loading && <p className="novel-muted">加载场景规划…</p>}
      {!data.loading && data.chapters.length === 0 ? (
        <EmptyState
          title="还没有章节"
          hint="场景挂在章节下，但不是写作前置条件。先到「正文」创建章节并直接写作，之后再来拆场景。"
          action={
            <button type="button" className="novel-btn" disabled>
              暂无章节可规划
            </button>
          }
        />
      ) : (
        !data.loading && (
          <div className="novel-scene-layout">
            <section className="novel-scene-chapters">
              <Field label="选择章节">
                <Select
                  ariaLabel="场景所属章节"
                  value={chapterId}
                  options={chapterOptions}
                  disabled={saving}
                  onChange={(id) => {
                    setChapterId(id);
                    setCreating(false);
                    setSelectedId(null);
                  }}
                />
              </Field>
              <p className="novel-meta">
                切换章节不会改写正文；章节已写内容：{chapter?.wordCount ?? 0} 字。
              </p>
            </section>
            <SceneList
              scenes={chapterScenes}
              selectedId={selectedId}
              onSelect={selectScene}
              onCreate={startCreate}
              onMove={(scene, direction) => void moveScene(scene, direction)}
              onDelete={setDeleteTarget}
              archived={archived}
              busy={saving}
            />
            {(selected || creating) && (
              <SceneDetail
                selected={selected}
                creating={creating}
                chapter={chapter}
                draft={draft}
                setDraft={setDraft}
                archived={archived}
                saving={saving}
                saveError={saveError}
                onSave={() => void saveScene()}
                onDelete={() => setDeleteTarget(selected)}
                links={links}
                setLinks={setLinks}
                linksSaving={linksSaving}
                linksError={linksError}
                saveLinks={saveSceneLinks}
                characters={data.characters}
                plotlines={data.plotlines}
                nodes={data.nodes}
                events={data.events}
                locations={locations}
              />
            )}
            {!selected && !creating && chapterScenes.length > 0 && (
              <aside className="novel-scene-detail novel-timeline-placeholder">
                <p className="novel-muted">从左侧选择一个场景查看计划字段与关联。</p>
              </aside>
            )}
          </div>
        )
      )}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="删除场景？"
        danger
        confirmLabel="删除场景"
        detail={
          deleteTarget
            ? `“${deleteTarget.title}”的场景计划与关联会删除；正文、章节和故事时间线事件不受影响。删除章节时其场景会级联清理。`
            : undefined
        }
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void deleteScene()}
      />
    </div>
  );
}
