import { BookOpen } from "lucide-react";
import { WorkspaceState } from "../../../components/ui";
import type { CreativeModuleProps } from "../types";
import type { NovelSceneLink, SceneLinkDraft } from "./timelineScene";

export interface AsideLinkGroup {
  type: SceneLinkDraft["entityType"];
  label: string;
  available: boolean;
  items: Array<{ id: string; name: string; readable?: boolean }>;
}

/** 候选勾选可立即回显，只有已保存且已读到的对象才可跨页打开。 */
export function SceneLinkedObjectGroup({ group, savedLinks, navigateTo, navigationBlocked }: {
  group: AsideLinkGroup;
  savedLinks: NovelSceneLink[];
  navigateTo?: CreativeModuleProps["navigateTo"];
  navigationBlocked: boolean;
}) {
  const savedIds = new Set(savedLinks.filter(link => link.entityType === group.type).map(link => link.entityId));
  return (
    <div className="novel-scb-aside-group">
      <div className="novel-scb-aside-group-head">
        <span className="novel-scb-aside-group-label">{group.label}</span>
        <span className="novel-scb-badge">{group.items.length}</span>
      </div>
      {!group.available ? (
        <WorkspaceState kind="unavailable" density="inline" title={`${group.label}暂不可用`}
          hint="辅助数据读取失败；已保存关联不会丢失，重试后恢复。" />
      ) : group.items.length === 0 ? (
        <p className="novel-scb-aside-empty">还没有关联{group.label}。</p>
      ) : (
        <div className="novel-scb-chips">
          {group.items.map(item => {
            const isWorldview = group.type === "worldview";
            const isOutline = group.type === "outline_node";
            const saved = savedIds.has(item.id);
            if ((isWorldview || isOutline) && saved && navigateTo) {
              return <button key={item.id} type="button" className="novel-btn-ghost novel-scb-chip"
                data-worldview-entry-id={isWorldview ? item.id : undefined} data-outline-node-id={isOutline ? item.id : undefined}
                aria-label={`打开${isWorldview ? "设定" : "大纲节点"}：${item.name}`} disabled={navigationBlocked || !item.readable}
                onClick={() => navigateTo(isWorldview
                  ? { moduleId: "worldview", entryId: item.id } : { moduleId: "storyPlanning", outlineNodeId: item.id })}>
                <span>{item.name}</span><BookOpen size={13} aria-hidden="true" />
              </button>;
            }
            return <span key={item.id} className="novel-scb-chip">
              <span>{item.name}</span>
              {(isWorldview || isOutline) && !saved && <small>待保存</small>}
            </span>;
          })}
        </div>
      )}
    </div>
  );
}
