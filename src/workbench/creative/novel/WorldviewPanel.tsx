//! 世界观设定模块（A2/A3/A4）：地点 / 势力 / 事件 / 道具 / 能力规则 / 自定义，
//! 类型、名称、标签可查询筛选；设定可关联章节，解绑不删设定或章节。

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Box,
  CalendarDays,
  Compass,
  Globe2,
  MapPin,
  Package,
  Shield,
  Sparkles,
} from "lucide-react";
import { EmptyState, Select, type SelectOption } from "../../../components/ui";
import WorkspaceSplit from "../../WorkspaceSplit";
import type { CreativeModuleProps } from "../types";
import {
  novelWorldviewDelete,
  novelWorldviewList,
  novelWorldviewSave,
} from "./ipc";
import {
  WORLDVIEW_KIND_LABELS,
  type NovelEntityRef,
  type NovelWorldviewEntry,
  type WorldviewDraft,
  type WorldviewKind,
} from "./types";
import { ArchivedBanner, errorText, Field, FormSection, LoadError, TagEditor } from "./shared";
import { RefSection } from "./RefSection";

const EMPTY_DRAFT: WorldviewDraft = {
  kind: "location",
  name: "",
  description: "",
  tags: [],
};

const KIND_OPTIONS: SelectOption<WorldviewKind>[] = (
  Object.keys(WORLDVIEW_KIND_LABELS) as WorldviewKind[]
).map((value) => ({ value, label: WORLDVIEW_KIND_LABELS[value] }));

const KIND_FILTERS: Array<{ value: WorldviewKind | "all"; label: string }> = [
  { value: "all", label: "全部类型" },
  ...KIND_OPTIONS.map((option) => ({ value: option.value as WorldviewKind, label: option.label })),
];

type KindFilter = WorldviewKind | "all";

const KIND_STAT_ICONS: Record<WorldviewKind, typeof MapPin> = {
  location: MapPin,
  faction: Shield,
  event: CalendarDays,
  item: Package,
  ability: Sparkles,
  custom: Box,
};

const WORLDVIEW_KINDS = Object.keys(WORLDVIEW_KIND_LABELS) as WorldviewKind[];

const KIND_FILTER_OPTIONS: SelectOption<KindFilter>[] = KIND_FILTERS.map((filter) => ({
  value: filter.value,
  label: filter.label,
}));

export function WorldviewPanel({ projectId, archived, onNotice }: CreativeModuleProps) {
  const [entries, setEntries] = useState<NovelWorldviewEntry[]>([]);
  /** 全量条目数（由后端统计，不受类型/关键词筛选影响）。 */
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [kindFilter, setKindFilter] = useState<KindFilter>("all");
  const [search, setSearch] = useState("");

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState<WorldviewDraft>(EMPTY_DRAFT);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [deleteArmed, setDeleteArmed] = useState(false);
  const [entryRefs, setEntryRefs] = useState<NovelEntityRef[]>([]);
  /** 顶部类型统计来自独立的「全部类型 + 无关键词」查询，不随筛选变化。 */
  const [kindCounts, setKindCounts] = useState<Record<WorldviewKind, number> | null>(null);
  const [totalAll, setTotalAll] = useState<number | null>(null);
  const [countsError, setCountsError] = useState<string | null>(null);

  const seqRef = useRef(0);
  const countsSeqRef = useRef(0);
  const detailRef = useRef<HTMLDivElement>(null);

  // 切换设定或新建时回到表单顶部，避免继承上一条的滚动位置。
  useEffect(() => {
    detailRef.current?.scrollTo?.({ top: 0 });
  }, [selectedId, creating]);

  const loadEntries = useCallback(async () => {
    const token = ++seqRef.current;
    setLoading(true);
    try {
      const result = await novelWorldviewList(
        projectId,
        kindFilter === "all" ? null : kindFilter,
        search.trim() || null,
      );
      if (token !== seqRef.current) return;
      setEntries(result.entries ?? []);
      setTotal(typeof result.total === "number" ? result.total : (result.entries ?? []).length);
      setLoadError(null);
    } catch (error) {
      if (token !== seqRef.current) return;
      setLoadError(errorText(error));
    } finally {
      if (token === seqRef.current) setLoading(false);
    }
  }, [projectId, kindFilter, search]);

  const loadCounts = useCallback(async () => {
    const token = ++countsSeqRef.current;
    try {
      // 顶部统计只看全量，不受左侧类型/关键词筛选影响。
      const result = await novelWorldviewList(projectId, null, null);
      if (token !== countsSeqRef.current) return;
      const next = {
        location: 0,
        faction: 0,
        event: 0,
        item: 0,
        ability: 0,
        custom: 0,
      } satisfies Record<WorldviewKind, number>;
      for (const entry of result.entries ?? []) {
        if (entry.kind in next) next[entry.kind] += 1;
      }
      setKindCounts(next);
      setTotalAll(typeof result.total === "number" ? result.total : (result.entries ?? []).length);
      setCountsError(null);
    } catch (error) {
      if (token !== countsSeqRef.current) return;
      // 统计失败不影响列表与编辑：保留旧值并把错误写进顶部说明，不显示成 0。
      setCountsError(errorText(error));
    }
  }, [projectId]);

  useEffect(() => {
    // 切项目先作废旧统计请求并清空旧统计，避免一帧显示上一个项目的类型数。
    countsSeqRef.current += 1;
    seqRef.current += 1;
    setKindCounts(null);
    setTotalAll(null);
    setCountsError(null);
    setEntryRefs([]);
    return () => {
      countsSeqRef.current += 1;
      seqRef.current += 1;
    };
  }, [projectId]);

  useEffect(() => {
    void loadEntries();
  }, [loadEntries]);

  useEffect(() => {
    void loadCounts();
  }, [loadCounts]);

  function selectEntry(entry: NovelWorldviewEntry) {
    setCreating(false);
    setSelectedId(entry.id);
    setDraft({
      kind: entry.kind,
      name: entry.name,
      description: entry.description,
      tags: entry.tags,
    });
    setSaveError(null);
    setDeleteArmed(false);
    setEntryRefs([]);
  }

  function resetDetail(openForCreate: boolean) {
    setSelectedId(null);
    setCreating(openForCreate);
    setDraft(EMPTY_DRAFT);
    setSaveError(null);
    setDeleteArmed(false);
    setEntryRefs([]);
  }

  function startNew() {
    resetDetail(true);
  }

  // 已选中/正在新建时不依赖列表里是否还能找到该条：筛选掉当前编辑项不应关闭表单。
  const editorOpen = creating || selectedId !== null;

  // 列表五态：过滤（搜索或类型）生效时的空结果不能判定为「整个集合为空」。
  // 已有数据时保持列表可见（保存后刷新不闪回空态），失败提示由上方 LoadError 承担。
  const filtering = search.trim() !== "" || kindFilter !== "all";
  const listState: "loading" | "error" | "empty" | "filtered" | "ready" =
    entries.length > 0
      ? "ready"
      : loading
        ? "loading"
        : loadError !== null
          ? "error"
          : filtering
            ? "filtered"
            : "empty";

  async function saveEntry() {
    if (archived || saving) return;
    if (!draft.name.trim()) {
      setSaveError("设定名称不能为空");
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const result = await novelWorldviewSave(projectId, draft, selectedId);
      onNotice("ok", selectedId ? "设定已更新" : `已新建设定「${result.entry.name}」`);
      await loadEntries();
      await loadCounts();
      selectEntry(result.entry);
    } catch (error) {
      setSaveError(errorText(error));
      onNotice("error", `保存设定失败：${errorText(error)}`);
    } finally {
      setSaving(false);
    }
  }

  async function removeEntry() {
    if (!selectedId || archived || saving) return;
    if (!deleteArmed) {
      setDeleteArmed(true);
      return;
    }
    setSaving(true);
    try {
      await novelWorldviewDelete(selectedId);
      onNotice("ok", "设定已删除");
      resetDetail(false);
      await loadEntries();
      await loadCounts();
    } catch (error) {
      onNotice("error", `删除设定失败：${errorText(error)}`);
    } finally {
      setSaving(false);
      setDeleteArmed(false);
    }
  }

  return (
    <div className="novel-worldview-shell">
      <div className="novel-worldview-stats" role="group" aria-label="世界观类型统计">
        <button
          type="button"
          className="novel-world-stat"
          data-active={kindFilter === "all" ? "true" : "false"}
          aria-pressed={kindFilter === "all"}
          onClick={() => setKindFilter("all")}
        >
          <span className="novel-world-stat-icon" data-kind="all" aria-hidden="true">
            <Globe2 size={17} />
          </span>
          <span className="novel-world-stat-body">
            <strong>{totalAll ?? (countsError ? "—" : "…")}</strong>
            <span>世界观条目总数</span>
            <small>全部类型</small>
          </span>
        </button>
        {WORLDVIEW_KINDS.map((kind) => {
          const Icon = KIND_STAT_ICONS[kind];
          return (
            <button
              key={kind}
              type="button"
              className="novel-world-stat"
              data-active={kindFilter === kind ? "true" : "false"}
              aria-pressed={kindFilter === kind}
              onClick={() => setKindFilter(kind)}
            >
              <span className="novel-world-stat-icon" data-kind={kind} aria-hidden="true">
                <Icon size={17} />
              </span>
              <span className="novel-world-stat-body">
                <strong>{kindCounts?.[kind] ?? (countsError ? "—" : "…")}</strong>
                <span>{WORLDVIEW_KIND_LABELS[kind]}</span>
                <small>{kindFilter === kind ? "当前筛选" : "点击筛选"}</small>
              </span>
            </button>
          );
        })}
      </div>
      {countsError && (
        <div className="novel-world-counts-error" role="alert">
          <span>类型统计读取失败：{countsError}</span>
          <button type="button" className="novel-btn-ghost" onClick={() => void loadCounts()}>
            重试
          </button>
        </div>
      )}

      <div className="novel-split-root">
      <WorkspaceSplit
        id="novel-worldview"
        sidebarLabel="世界观列表"
        defaultWidth={280}
        minWidth={220}
        maxWidth={360}
        sidebar={
          <div className="novel-sidebar">
            <div className="novel-sidebar-head">
              <span className="novel-eyebrow">设定</span>
              <strong>世界观</strong>
              <span className="novel-count">
                {filtering ? `筛选 ${entries.length} / 共 ${total} 条` : `共 ${total} 条`}
              </span>
            </div>
            <div className="novel-toolbar">
              <input
                type="search"
                className="novel-input novel-search"
                placeholder="搜索名称 / 描述 / 标签"
                aria-label="搜索设定"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
              <button
                type="button"
                className="novel-btn novel-new-btn"
                disabled={archived}
                onClick={startNew}
              >
                新建设定
              </button>
            </div>
            {/* 类型筛选：紧凑单选下拉，替代会常驻横向滚动条的类型标签栏。 */}
            <div className="novel-type-filter">
              <Select
                value={kindFilter}
                options={KIND_FILTER_OPTIONS}
                onChange={(value) => setKindFilter(value)}
                ariaLabel="按类型筛选"
                size="sm"
                block
              />
            </div>

            {loadError && <LoadError message={loadError} onRetry={() => void loadEntries()} />}
            {listState === "loading" && <p className="novel-muted">加载中…</p>}

            {listState === "ready" && (
            <ul className="novel-list">
          {entries.map((entry) => (
            <li key={entry.id}>
              <button
                type="button"
                className={`novel-list-row${entry.id === selectedId ? " is-active" : ""}`}
                onClick={() => selectEntry(entry)}
              >
                <span className="novel-row-kind-icon" data-kind={entry.kind} aria-hidden="true">
                  {(() => {
                    const Icon = KIND_STAT_ICONS[entry.kind];
                    return <Icon size={15} />;
                  })()}
                </span>
                <span className="novel-row-main">
                  <span className="novel-row-line">
                    <span className="novel-row-name">{entry.name}</span>
                  </span>
                  <span className="novel-row-meta">
                    {WORLDVIEW_KIND_LABELS[entry.kind]}
                    {entry.tags.length > 0 ? ` · ${entry.tags.join("、")}` : ""}
                  </span>
                </span>
              </button>
            </li>
          ))}
            </ul>
            )}
            {listState === "empty" && (
              <div className="novel-empty-guide">
                <p className="novel-empty-guide-title">还没有世界观设定</p>
                <p className="novel-empty-guide-hint">
                  用上方「新建设定」创建第一条设定，集中记录地点、势力、事件、物品与规则。
                </p>
              </div>
            )}
            {listState === "filtered" && (
              <EmptyState
                className="novel-empty-panel"
                framed
                title="没有匹配的设定"
                hint="换个关键词或切换类型；搜索与类型筛选会同时生效。"
                action={
                  <button
                    type="button"
                    className="novel-btn-ghost"
                    onClick={() => {
                      setSearch("");
                      setKindFilter("all");
                    }}
                  >
                    清空筛选
                  </button>
                }
              />
            )}
          </div>
        }
      >
        <div className="novel-detail" ref={detailRef}>
        {archived && <ArchivedBanner />}

        {!editorOpen && listState === "error" && (
          <p className="novel-empty-note is-error">设定列表读取失败，请在左侧重试。</p>
        )}

        {!editorOpen && listState === "empty" && (
          <p className="novel-empty-note">
            还没有世界观设定。创建后会在这里显示完整描述与关联章节。
          </p>
        )}

        {!editorOpen && listState === "filtered" && (
          <p className="novel-empty-note">当前筛选没有匹配的设定，清空筛选后可从左侧选择查看。</p>
        )}

        {!editorOpen && listState === "ready" && (
          <EmptyState
            className="novel-empty-detail"
            icon={<Compass size={18} />}
            title="选择一条设定"
            hint="从左侧选择地点、势力或规则条目查看详情。"
          />
        )}

        {editorOpen && (
          <>
            <div className="novel-detail-head">
              <div className="novel-detail-identity">
                <span className="novel-avatar-xl" data-kind={draft.kind} aria-hidden="true">
                  {(() => {
                    const Icon = KIND_STAT_ICONS[draft.kind];
                    return <Icon size={20} />;
                  })()}
                </span>
                <div className="novel-detail-title-group">
                  <span className="novel-eyebrow">{creating ? "新建设定" : "设定条目"}</span>
                  <strong className="novel-detail-title">{draft.name.trim() || "未命名设定"}</strong>
                  <span className="novel-detail-chips">
                    <span className="novel-chip">{WORLDVIEW_KIND_LABELS[draft.kind]}</span>
                    {draft.tags.slice(0, 3).map((tag) => (
                      <span key={tag} className="novel-chip novel-chip-sm">{tag}</span>
                    ))}
                    {selectedId && (
                      <span className="novel-chip novel-chip-sm">关联 {entryRefs.length} 章</span>
                    )}
                  </span>
                </div>
              </div>
            </div>
            <div className="novel-form">
              <FormSection
                title="设定内容"
                description="类型与名称用于筛选与检索；描述区按写作需要自由组织。"
              >
                <div className="novel-field-grid">
                  <Field label="类型">
                    <Select
                      value={draft.kind}
                      options={KIND_OPTIONS}
                      onChange={(value) => setDraft({ ...draft, kind: value })}
                      ariaLabel="设定类型"
                      disabled={archived || saving}
                    />
                  </Field>
                  <Field label="名称" htmlFor="novel-world-name">
                    <input
                      id="novel-world-name"
                      type="text"
                      className="novel-input"
                      disabled={archived || saving}
                      value={draft.name}
                      onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                    />
                  </Field>
                  <div className="novel-field-span">
                    <Field label="标签">
                      <TagEditor
                        tags={draft.tags}
                        disabled={archived || saving}
                        onChange={(tags) => setDraft({ ...draft, tags })}
                      />
                    </Field>
                  </div>
                </div>
                <Field label="描述" htmlFor="novel-world-desc">
                  <textarea
                    id="novel-world-desc"
                    className="novel-textarea novel-textarea-lg"
                    disabled={archived || saving}
                    rows={8}
                    value={draft.description}
                    onChange={(event) => setDraft({ ...draft, description: event.target.value })}
                  />
                </Field>
              </FormSection>

              {saveError && (
                <p className="novel-inline-error" role="alert">
                  {saveError}
                </p>
              )}

              <div className="novel-form-actions">
                <button
                  type="button"
                  className="novel-btn"
                  disabled={archived || saving}
                  onClick={() => void saveEntry()}
                >
                  {saving ? "保存中…" : "保存设定"}
                </button>
                <button
                  type="button"
                  className={`novel-btn-ghost${deleteArmed ? " is-danger" : ""}`}
                  disabled={archived || saving || !selectedId}
                  onClick={() => void removeEntry()}
                >
                  {deleteArmed ? "再次点击确认删除" : "删除设定"}
                </button>
              </div>
            </div>

            {selectedId && (
              <RefSection
                projectId={projectId}
                entityType="worldview"
                entityId={selectedId}
                disabled={archived}
                onNotice={onNotice}
                title="关联章节"
                onRefsChange={setEntryRefs}
              />
            )}
          </>
        )}
        </div>
      </WorkspaceSplit>
      </div>
    </div>
  );
}
