import { CalendarClock, CalendarDays, List, Plus, Rows3 } from "lucide-react";
import {
  EmptyState,
  SearchField,
  SectionTabs,
  Select,
  WorkspaceState,
} from "../../../components/ui";
import { TIME_PRECISIONS, TIME_PRECISION_LABELS } from "./timelineScene";
import {
  isTimelineRefUnavailable,
  type TimelineRefErrors,
} from "./timelineData";
import { TimelineBoardViews } from "./TimelineBoardViews";
import { TimelineCalendarView } from "./TimelineCalendarView";
import { NovelChapterPicker } from "./NovelChapterPicker";
import {
  TIMELINE_PAGE_SIZE,
  useTimelineBoard,
  type TimelineBoardData,
} from "./useTimelineBoard";

/** 查询工具与结果始终分开呈现，无结果时仍可改词和撤销单项筛选。 */
export function TimelineBoard(
  props: TimelineBoardData & {
    onSelect: (id: string) => void;
    onCreate: () => void;
    characterTruncated: boolean;
    worldviewTruncated: boolean;
    refErrors: TimelineRefErrors;
    archived: boolean;
    chaptersLoaded?: boolean;
  },
) {
  const {
    snapshot,
    selectedId,
    onSelect,
    onCreate,
    chapters,
    characters,
    plotlines,
    worldviews,
    characterTruncated,
    worldviewTruncated,
    refErrors,
    archived,
  } = props;
  const board = useTimelineBoard(props);
  const { filters, updateFilter, characterSearch, worldviewSearch } = board;
  const searching =
    Boolean(filters.query.trim()) &&
    [characterSearch, worldviewSearch].some(
      (state) => state.status === "loading" || state.status === "idle",
    );
  const searchFailed = [characterSearch, worldviewSearch].some(
    (state) => state.error !== null,
  );
  const searchTruncated = [characterSearch, worldviewSearch].some(
    (state) => state.status === "ready" && state.truncated,
  );
  const plotlinesUnavailable = isTimelineRefUnavailable(
    refErrors,
    "storyPlanning",
    plotlines.length,
  );
  const charactersUnavailable =
    isTimelineRefUnavailable(refErrors, "characters", characters.length) &&
    characterSearch.status !== "ready";
  const worldviewsUnavailable =
    isTimelineRefUnavailable(refErrors, "worldviews", worldviews.length) &&
    worldviewSearch.status !== "ready";
  const events = snapshot.events;
  return (
    <section
      ref={board.boardRef}
      className="novel-timeline-board novel-tlx-board"
      aria-label="时间线事件列表"
    >
      <header className="novel-tlx-board-head">
        <SectionTabs
          items={[
            { id: "timeline", label: "时间线", icon: CalendarClock },
            { id: "calendar", label: "故事日历", icon: CalendarDays },
            { id: "lanes", label: "泳道", icon: Rows3 },
            { id: "list", label: "列表", icon: List },
          ]}
          activeId={board.view}
          onChange={(id) => board.setView(id)}
          aria-label="时间线视图"
          idPrefix="tlx-view"
          data-tab-appearance="segmented"
          size="sm"
        />
        <div className="novel-tlx-head-actions">
          <span
            className="novel-count"
            aria-label={`共 ${events.length} 个事件`}
          >
            共 {events.length} 个事件
          </span>
          <button
            type="button"
            className={
              events.length === 0
                ? "novel-btn novel-btn-ghost"
                : "novel-btn novel-btn-primary"
            }
            disabled={archived}
            onClick={onCreate}
          >
            <Plus size={14} /> 新建事件
          </button>
        </div>
      </header>
      {events.length === 0 ? (
        <EmptyState
          size="lg"
          framed
          title="还没有时间线事件"
          hint="先记录故事世界内发生的事。时间可以填精确时刻 / 区间，也可以只写相对锚点（“某事件之后三天”）或未知时间；不确定的时间不必编造日期。场景规划不是写正文的前置条件。"
          action={
            <button
              type="button"
              className="novel-btn novel-btn-primary"
              disabled={archived}
              onClick={onCreate}
            >
              新建第一个事件
            </button>
          }
        />
      ) : (
        <>
          <div role="search" className="novel-tlx-toolbar" aria-label="查找时间线事件">
            <SearchField
              value={filters.query}
              onChange={(value) => updateFilter("query", value)}
              placeholder="搜索事件、人物、地点、章节…"
              ariaLabel="搜索时间线事件"
              className="novel-tlx-search"
            />
            <div className="novel-tlx-filters">
              <Select
                ariaLabel="按剧情线筛选"
                value={filters.plotline}
                options={plotlinesUnavailable ? [] : [
                  { value: "", label: "全部剧情线" },
                  ...plotlines.map((item) => ({
                    value: item.id,
                    label: item.name,
                  })),
                ]}
                placeholder={
                  plotlinesUnavailable ? "剧情线暂不可用" : "全部剧情线"
                }
                disabled={plotlinesUnavailable}
                onChange={(value) => updateFilter("plotline", value)}
              />
              <Select
                ariaLabel="按人物筛选"
                value={filters.character}
                options={charactersUnavailable ? [] : [
                  { value: "", label: "全部人物" },
                  ...[...board.characterNames].map(([id, name]) => ({
                    value: id,
                    label: name,
                  })),
                ]}
                placeholder={
                  charactersUnavailable ? "人物暂不可用" : "全部人物"
                }
                disabled={charactersUnavailable}
                onChange={(value) => updateFilter("character", value)}
              />
              <Select
                ariaLabel="按势力筛选"
                value={filters.faction}
                options={worldviewsUnavailable ? [] : [
                  { value: "", label: "全部势力" },
                  ...[...board.worldviewNames]
                    .filter(([, item]) => item.kind === "faction")
                    .map(([id, item]) => ({ value: id, label: item.name })),
                ]}
                placeholder={
                  worldviewsUnavailable ? "势力暂不可用" : "全部势力"
                }
                disabled={worldviewsUnavailable}
                onChange={(value) => updateFilter("faction", value)}
              />
              <Select
                ariaLabel="按地点筛选"
                value={filters.location}
                options={worldviewsUnavailable ? [] : [
                  { value: "", label: "全部地点" },
                  ...[...board.worldviewNames]
                    .filter(([, item]) => item.kind === "location")
                    .map(([id, item]) => ({ value: id, label: item.name })),
                ]}
                placeholder={
                  worldviewsUnavailable ? "地点暂不可用" : "全部地点"
                }
                disabled={worldviewsUnavailable}
                onChange={(value) => updateFilter("location", value)}
              />
              <NovelChapterPicker
                ariaLabel="按呈现章节筛选"
                value={filters.chapter}
                options={board.chapterOptions}
                emptyLabel="全部呈现章节"
                placeholder="全部呈现章节"
                onChange={(value) => updateFilter("chapter", value)}
              />
              <Select
                ariaLabel="按时间精度筛选"
                value={filters.precision}
                options={[
                  { value: "", label: "全部时间精度" },
                  ...TIME_PRECISIONS.map((value) => ({
                    value,
                    label: TIME_PRECISION_LABELS[value],
                  })),
                ]}
                placeholder="全部时间精度"
                onChange={(value) => updateFilter("precision", value)}
              />
            </div>
          </div>
          {(characterTruncated || worldviewTruncated) && (
            <p className="novel-tlx-field-hint">
              人物 /
              地点筛选先显示已加载候选；在搜索框输入名称可检索全书关联对象。
            </p>
          )}
          {searching && (
            <p role="status" className="novel-tlx-field-hint">
              正在搜索全书人物与设定；已匹配事件仍可查看。
            </p>
          )}
          {searchFailed && (
            <div role="status" className="novel-tlx-field-hint">
              人物或设定搜索失败，当前结果可能不完整。
              <button
                type="button"
                className="novel-btn-ghost"
                onClick={board.retrySearch}
              >
                重试关联搜索
              </button>
            </div>
          )}
          {searchTruncated && (
            <div className="novel-tlx-result-actions">
              <span role="status" className="novel-tlx-field-hint">
                还有未检索的关联对象；可继续检索或输入更具体的名称，当前事件结果可能不完整。
              </span>
              {characterSearch.truncated && (
                <button
                  type="button"
                  className="novel-btn-ghost"
                  disabled={characterSearch.loadingMore}
                  onClick={characterSearch.loadMore}
                >
                  {characterSearch.loadingMore
                    ? "正在检索更多人物…"
                    : "继续检索人物匹配"}
                  （已检索 {characterSearch.rows.length}）
                </button>
              )}
              {worldviewSearch.truncated && (
                <button
                  type="button"
                  className="novel-btn-ghost"
                  disabled={worldviewSearch.loadingMore}
                  onClick={worldviewSearch.loadMore}
                >
                  {worldviewSearch.loadingMore
                    ? "正在检索更多设定…"
                    : "继续检索设定匹配"}
                  （已检索 {worldviewSearch.rows.length}）
                </button>
              )}
            </div>
          )}
          <div className="novel-tlx-result-actions">
            <span role="status" className="novel-meta">
              {searching || searchFailed || searchTruncated
                ? "当前匹配"
                : "匹配"}{" "}
              {board.visibleEvents.length} / {events.length} 个事件
            </span>
            {board.filtersActive && (
              <button
                type="button"
                className="novel-btn-ghost"
                onClick={board.clearFilters}
              >
                清除筛选
              </button>
            )}
            {selectedId && (
              <button
                type="button"
                className="novel-btn-ghost"
                onClick={() => board.locateEvent(selectedId)}
              >
                定位原事件
              </button>
            )}
          </div>
          {board.visibleEvents.length === 0 ? (
            <WorkspaceState
              kind={
                searching
                  ? "loading"
                  : searchFailed || searchTruncated
                    ? "stale-error"
                    : "no-results"
              }
              title={
                searching
                  ? "正在检索关联对象"
                  : searchFailed || searchTruncated
                    ? "当前结果中没有匹配事件"
                    : "没有匹配筛选条件的事件"
              }
              hint={
                searching
                  ? "关联对象搜索完成后更新结果，也可继续修改关键词。"
                  : searchFailed || searchTruncated
                    ? "关联搜索尚未完整返回；可重试或缩小关键词，原始事件未改变。"
                    : "可直接修改关键词或撤销筛选；原始事件未改变。"
              }
            />
          ) : board.view === "calendar" ? (
            <TimelineCalendarView
              key={JSON.stringify([props.projectId, board.calendarLocation])}
              events={board.visibleEvents}
              selectedId={selectedId}
              locateId={board.calendarLocation?.id ?? null}
              onSelect={onSelect}
              anchorTitle={board.anchorTitle}
            />
          ) : (
            <TimelineBoardViews
              view={board.view}
              lanes={board.lanes}
              events={board.pageEvents}
              selectedId={selectedId}
              onSelect={onSelect}
              anchorTitle={board.anchorTitle}
              linkNamesByEvent={board.linkNamesByEvent}
              presentationsByEvent={board.presentationsByEvent}
            />
          )}
          {board.view !== "calendar" && board.visibleEvents.length > TIMELINE_PAGE_SIZE && (
            <nav
              className="novel-tlx-result-actions"
              aria-label="时间线事件分页"
            >
              <button
                type="button"
                className="novel-btn-ghost"
                disabled={board.currentPage === 0}
                onClick={() => board.setPage(board.currentPage - 1)}
              >
                上一页事件
              </button>
              <span className="novel-meta">
                第 {board.currentPage + 1} / {board.pageCount} 页 · 每页{" "}
                {TIMELINE_PAGE_SIZE} 个事件
              </span>
              <button
                type="button"
                className="novel-btn-ghost"
                disabled={board.currentPage + 1 >= board.pageCount}
                onClick={() => board.setPage(board.currentPage + 1)}
              >
                下一页事件
              </button>
            </nav>
          )}
        </>
      )}
      {props.chaptersLoaded !== false &&
        chapters.length === 0 &&
        events.length > 0 && (
          <p className="novel-meta novel-timeline-hint">
            还没有章节也可先记录事件；叙事呈现与场景规划不阻塞正文写作。
          </p>
        )}
    </section>
  );
}
