import {
  CalendarClock,
  CalendarRange,
  CircleHelp,
  Hourglass,
  Info,
  Route,
  Users,
  UsersRound,
} from "lucide-react";
import {
  EVENT_STATUS_LABELS,
  TIME_KIND_LABELS,
  eventTimeLabel,
  type NovelEventPresentation,
  type NovelTimelineEvent,
  type TimeKind,
} from "./timelineScene";
import type { TimelineLane, TimelineViewMode } from "./useTimelineBoard";

const TIME_KIND_META = {
  absolute: { icon: CalendarClock, hint: "如：第三年春季" },
  interval: { icon: CalendarRange, hint: "如：高三上学期·春季" },
  relative: { icon: Hourglass, hint: "如：相对锚点事件三天后" },
  unknown: { icon: CircleHelp, hint: "暂未明确时间" },
};

/** 本页窗口的三种真实结构；事件排序沿用快照，不把读者接触顺序当故事时间。 */
export function TimelineBoardViews({
  view,
  lanes,
  events,
  selectedId,
  onSelect,
  anchorTitle,
  linkNamesByEvent,
  presentationsByEvent,
}: {
  view: TimelineViewMode;
  lanes: TimelineLane[];
  events: NovelTimelineEvent[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  anchorTitle: (event: NovelTimelineEvent) => string | null;
  linkNamesByEvent: Map<string, string[]>;
  presentationsByEvent: Map<string, NovelEventPresentation[]>;
}) {
  if (view === "list")
    return (
      <div
        id="tlx-view-panel-list"
        role="tabpanel"
        aria-labelledby="tlx-view-tab-list"
      >
        <div className="novel-timeline-table-wrap">
          <table className="novel-timeline-table">
            <thead>
              <tr>
                <th>事件</th>
                <th>故事时间</th>
                <th>状态</th>
                <th>叙事呈现数</th>
              </tr>
            </thead>
            <tbody>
              {events.map((event) => (
                <tr
                  key={event.id}
                  className={selectedId === event.id ? "is-selected" : ""}
                  data-timeline-board-event-id={event.id}
                  tabIndex={0}
                  aria-selected={selectedId === event.id}
                  onClick={() => onSelect(event.id)}
                  onKeyDown={(key) => {
                    if (key.key === "Enter" || key.key === " ") {
                      key.preventDefault();
                      onSelect(event.id);
                    }
                  }}
                >
                  <td>{event.title}</td>
                  <td>{eventTimeLabel(event, anchorTitle(event))}</td>
                  <td>{EVENT_STATUS_LABELS[event.status]}</td>
                  <td>{presentationsByEvent.get(event.id)?.length ?? 0}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  if (view === "lanes")
    return (
      <div
        id="tlx-view-panel-lanes"
        role="tabpanel"
        aria-labelledby="tlx-view-tab-lanes"
      >
        <div className="novel-timeline-lanes">
          {lanes.map((lane) => (
            <section
              key={lane.key}
              className="novel-timeline-lane"
              aria-label={lane.label}
            >
              <header>
                <span className="novel-meta">泳道</span>
                <h3>{lane.label}</h3>
                <span className="novel-count">本页 {lane.events.length}</span>
              </header>
              <div className="novel-timeline-lane-events">
                {lane.events.map((event) => (
                  <button
                    key={event.id}
                    type="button"
                    className={`novel-timeline-lane-chip${selectedId === event.id ? " is-selected" : ""}`}
                    data-timeline-board-event-id={event.id}
                    aria-pressed={selectedId === event.id}
                    onClick={() => onSelect(event.id)}
                  >
                    {event.title}
                    <span>{eventTimeLabel(event, anchorTitle(event))}</span>
                  </button>
                ))}
              </div>
            </section>
          ))}
        </div>
      </div>
    );
  return (
    <div
      id="tlx-view-panel-timeline"
      role="tabpanel"
      aria-labelledby="tlx-view-tab-timeline"
    >
      <div className="novel-tlx-axis" aria-label="时间轴分组">
        <div className="novel-tlx-axis-head" aria-hidden="true">
          <div className="novel-tlx-row-label novel-tlx-axis-caption">
            <div className="novel-tlx-row-label-text">
              <strong>故事内时间轴</strong>
              <span>
                本页 {events.length} 个事件 · 按记录顺序排列 ·
                时间位置以标签为准
              </span>
            </div>
          </div>
          <div className="novel-tlx-axis-head-track" />
        </div>
        {lanes.map((lane) => {
          const isPlotline = lane.key.startsWith("plotline:"),
            isCharacter = lane.key.startsWith("character:");
          const LaneIcon = isPlotline
            ? Route
            : isCharacter
              ? Users
              : UsersRound;
          return (
            <section
              key={lane.key}
              className="novel-tlx-row"
              aria-label={lane.label}
            >
              <header className="novel-tlx-row-label">
                <LaneIcon size={15} aria-hidden />
                <div className="novel-tlx-row-label-text">
                  <strong>{lane.label}</strong>
                  <span>
                    {isPlotline ? "剧情线" : isCharacter ? "人物" : "未关联"}
                  </span>
                </div>
              </header>
              <div className="novel-tlx-track">
                {lane.events.map((event) => {
                  const KindIcon = TIME_KIND_META[event.timeKind].icon,
                    names = linkNamesByEvent.get(event.id) ?? [];
                  const tone =
                    event.status === "confirmed"
                      ? "is-ok"
                      : event.status === "disputed"
                        ? "is-warn"
                        : event.status === "cancelled"
                          ? "is-muted"
                          : "";
                  return (
                    <button
                      key={event.id}
                      type="button"
                      data-timeline-board-event-id={event.id}
                      className={`novel-tlx-card novel-tlx-is-${event.timeKind}${selectedId === event.id ? " is-selected" : ""}`}
                      aria-pressed={selectedId === event.id}
                      onClick={() => onSelect(event.id)}
                    >
                      <KindIcon size={16} aria-hidden />
                      <span className="novel-tlx-card-main">
                        <strong>{event.title}</strong>
                        {event.summary.trim() && (
                          <span className="novel-tlx-card-summary">
                            {event.summary}
                          </span>
                        )}
                        <span className="novel-tlx-card-meta">
                          <span className="novel-tlx-card-time">
                            {eventTimeLabel(event, anchorTitle(event))}
                          </span>
                          <span className={`novel-tlx-card-status ${tone}`}>
                            {EVENT_STATUS_LABELS[event.status]}
                          </span>
                        </span>
                        {names.length > 0 && (
                          <span className="novel-tlx-card-links">
                            {names.slice(0, 3).map((name) => (
                              <span key={name} className="novel-tlx-card-link">
                                {name}
                              </span>
                            ))}
                            {names.length > 3 && (
                              <span className="novel-tlx-card-link">
                                +{names.length - 3}
                              </span>
                            )}
                          </span>
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>
      <footer className="novel-tlx-legend" role="note">
        <span className="novel-tlx-legend-title">时间类型图例：</span>
        {(Object.keys(TIME_KIND_META) as TimeKind[]).map((kind) => {
          const Icon = TIME_KIND_META[kind].icon;
          return (
            <span key={kind} className="novel-tlx-legend-item">
              <Icon size={15} aria-hidden />
              <span className="novel-tlx-legend-text">
                <strong>{TIME_KIND_LABELS[kind]}</strong>
                <span>{TIME_KIND_META[kind].hint}</span>
              </span>
            </span>
          );
        })}
        <span className="novel-tlx-legend-note">
          <Info size={13} aria-hidden />
          故事时间与章节叙事顺序分开管理
        </span>
      </footer>
    </div>
  );
}
