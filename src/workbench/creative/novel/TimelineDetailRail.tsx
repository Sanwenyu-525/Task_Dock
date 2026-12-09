import type { ComponentType } from "react";
import { Anchor, ChevronRight, List, MapPin, Route, Users, UsersRound } from "lucide-react";
import { WorkspaceState } from "../../../components/ui";
import type { NovelCharacter, NovelChapterSummary, NovelWorldviewEntry } from "./types";
import type { VolumeLabelSource } from "./chapterLabels";
import type { NovelOutlineNode, NovelPlotline } from "./storyPlanning";
import type { NovelEventLink, NovelEventPresentation, NovelScenePlan, NovelTimelineEvent, NovelTimelineRelation } from "./timelineScene";
import { RELATION_TYPE_LABELS, eventTimeLabel } from "./timelineScene";
import { fallbackEntityLabel } from "./timelineData";
import { TimelinePresentationSummary } from "./TimelineExistingRecords";
import type { TimelineDetailTab as DetailTab } from "./useTimelineContinuityNavigation";

type TlxIcon = ComponentType<{
  size?: number | string;
  "aria-hidden"?: boolean;
  className?: string;
}>;

type RailItem = { id: string; name: string; detail?: string };

function ParticipantLinks({ items, blocked, onOpen }: {
  items: RailItem[]; blocked: boolean; onOpen: (id: string) => void;
}) {
  const nameCounts = new Map<string, number>();
  const labelCounts = new Map<string, number>();
  for (const { name, detail } of items) {
    nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
    const label = detail ? `${name}（${detail}）` : name;
    labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1);
  }
  return items.map(({ id, name, detail }) => {
    const named = detail && nameCounts.get(name)! > 1 ? `${name}（${detail}）` : name;
    const label = (labelCounts.get(named) ?? 0) > 1 ? `${named} · ${id}` : named;
    return <button key={id} type="button" className="novel-tlx-rail-link" data-character-id={id}
      aria-label={`打开人物档案：${label}`} disabled={blocked} onClick={() => onOpen(id)}>
      {label}<ChevronRight size={12} aria-hidden />
    </button>;
  });
}

/** 详情页只读摘要轨：时间关系 / 参与方 / 出场记录，全部派生自已加载快照；编辑跳对应页签。 */
export function TimelineDetailRail({
  selected,
  relations,
  presentations,
  links,
  events,
  characters,
  plotlines,
  worldviews,
  nodes,
  chapters,
  volumes,
  scenes,
  onOpenCharacter,
  characterReadBlocked,
  onJump,
}: {
  selected: NovelTimelineEvent;
  relations: NovelTimelineRelation[];
  presentations: NovelEventPresentation[];
  links: NovelEventLink[];
  events: NovelTimelineEvent[];
  characters: NovelCharacter[];
  plotlines: NovelPlotline[];
  worldviews: NovelWorldviewEntry[];
  nodes: NovelOutlineNode[];
  chapters: NovelChapterSummary[];
  volumes: VolumeLabelSource[];
  scenes: NovelScenePlan[];
  onOpenCharacter?: (id: string) => void;
  characterReadBlocked: boolean;
  onJump: (tab: DetailTab) => void;
}) {
  const peerEvent = (relation: NovelTimelineRelation) => {
    const peerId =
      relation.fromEventId === selected.id ? relation.toEventId : relation.fromEventId;
    return events.find((event) => event.id === peerId) ?? null;
  };

  function relationTag(relation: NovelTimelineRelation): { cls: string; label: string } {
    const out = relation.fromEventId === selected.id;
    switch (relation.relationType) {
      case "before":
        return out ? { cls: "is-after", label: "后续事件" } : { cls: "is-before", label: "前置事件" };
      case "after":
        return out ? { cls: "is-before", label: "前置事件" } : { cls: "is-after", label: "后续事件" };
      case "causes":
        return { cls: "is-other", label: out ? "导致" : "被导致" };
      case "caused_by":
        return { cls: "is-other", label: out ? "由…导致" : "导致" };
      default:
        return { cls: "is-other", label: RELATION_TYPE_LABELS[relation.relationType] };
    }
  }

  const linkGroups: Array<{
    key: string;
    label: string;
    icon: TlxIcon;
    items: RailItem[];
  }> = [
    {
      key: "character",
      label: "人物",
      icon: Users,
      items: links
        .filter((link) => link.entityType === "character")
        .map((link) => {
          const person = characters.find(item => item.id === link.entityId && item.projectId === selected.projectId);
          const details = [person?.aliases, person?.faction, link.role].filter(Boolean);
          return { id: link.entityId, name: person?.name ?? fallbackEntityLabel("已关联人物", link.entityId),
            detail: [...new Set(details)].join(" · ") };
        }),
    },
    {
      key: "faction",
      label: "组织",
      icon: UsersRound,
      items: links
        .filter((link) => link.entityType === "worldview")
        .map((link) => worldviews.find((item) => item.id === link.entityId))
        .filter((entry) => entry?.kind === "faction")
        .map((entry) => ({ id: entry!.id, name: entry!.name })),
    },
    {
      key: "location",
      label: "地点",
      icon: MapPin,
      items: links
        .filter((link) => link.entityType === "worldview")
        .map((link) => worldviews.find((item) => item.id === link.entityId))
        .filter((entry) => entry?.kind === "location")
        .map((entry) => ({ id: entry!.id, name: entry!.name })),
    },
    {
      key: "plotline",
      label: "剧情线",
      icon: Route,
      items: links
        .filter((link) => link.entityType === "plotline")
        .map((link) => ({
          id: link.entityId,
          name: plotlines.find((item) => item.id === link.entityId)?.name ?? "未知剧情线",
        })),
    },
    {
      key: "outline_node",
      label: "大纲节点",
      icon: List,
      items: links
        .filter((link) => link.entityType === "outline_node")
        .map((link) => ({
          id: link.entityId,
          name: nodes.find((item) => item.id === link.entityId)?.title ?? "未知节点",
        })),
    },
  ];

  const summary = (names: string[]) =>
    names.length === 0 ? "暂无关联" : names.slice(0, 3).join("、") + (names.length > 3 ? "…" : "");
  // 已关联但类型不在摘要组内（如世界观条目）也会让 links 非空；这里只按摘要组统计，
  // 全部组为空时才给「去关联」引导，避免有数据却提示没有参与方。
  const linkedCount = linkGroups.reduce((sum, group) => sum + group.items.length, 0);

  return (
    <div className="novel-tlx-rail">
      <section className="novel-tlx-rail-card" aria-label="时间关系摘要">
        <header className="novel-tlx-rail-head">
          <span className="novel-tlx-rail-title">
            <Anchor size={14} aria-hidden /> 时间关系
          </span>
          <button type="button" className="novel-tlx-rail-link" onClick={() => onJump("relations")}>
            管理 <ChevronRight size={12} aria-hidden />
          </button>
        </header>
        {relations.length === 0 ? (
          <p className="novel-tlx-rail-empty">尚未建立早于 / 晚于 / 因果等关系。</p>
        ) : (
          relations.map((relation) => {
            const peer = peerEvent(relation);
            const tag = relationTag(relation);
            return (
              <div key={relation.id} className="novel-tlx-rail-row">
                <span className={`novel-tlx-chain-tag ${tag.cls}`}>{tag.label}</span>
                <span className="novel-tlx-rail-row-main">
                  <strong>{peer?.title ?? "未知事件"}</strong>
                  <span>{peer ? eventTimeLabel(peer, null) : "—"}</span>
                </span>
              </div>
            );
          })
        )}
      </section>

      <section className="novel-tlx-rail-card" aria-label="参与方摘要">
        <header className="novel-tlx-rail-head">
          <span className="novel-tlx-rail-title">
            <Users size={14} aria-hidden /> 参与方
          </span>
          <button type="button" className="novel-tlx-rail-link" onClick={() => onJump("links")}>
            管理 <ChevronRight size={12} aria-hidden />
          </button>
        </header>
        {linkedCount === 0 ? (
          <WorkspaceState
            kind="no-data"
            density="inline"
            title="该事件还没有参与方或关联"
            hint="可关联人物、组织、地点、剧情线与大纲节点；关联后再保存。"
            action={
              <button type="button" className="novel-tlx-rail-link" onClick={() => onJump("links")}>
                去关联 <ChevronRight size={12} aria-hidden />
              </button>
            }
          />
        ) : (
          linkGroups.map((group) => {
            const Icon = group.icon;
            return (
              <div key={group.key} className="novel-tlx-rail-row">
                <Icon size={15} className="novel-tlx-rail-row-icon" aria-hidden />
                <span className="novel-tlx-rail-row-main">
                  <strong>{group.label}</strong>
                  {group.key === "character" && group.items.length > 0 && onOpenCharacter
                    ? <ParticipantLinks items={group.items} blocked={characterReadBlocked} onOpen={onOpenCharacter} />
                    : <span>{summary(group.items.map((item) => item.name))}</span>}
                </span>
                <span className="novel-tlx-rail-count">{group.items.length}</span>
              </div>
            );
          })
        )}
      </section>

      <TimelinePresentationSummary presentations={presentations} chapters={chapters} volumes={volumes}
        scenes={scenes} onShowAll={() => onJump("presentations")} />
    </div>
  );
}
