//! 网址分区导航：仅展示分区与转发交互，业务状态和写入由 BrowserWorkspace 持有。

import { AlertTriangle, Plus, Settings2 } from "lucide-react";
import { useLocale } from "../../../hooks/useLocale";
import type { GroupPresentation } from "../../../lib/contracts/models/grouping";
import { groupColorClass, groupIcon } from "../../../grouping/visuals";
import { RAIL_UNGROUPED_KEY, railDropAttrs } from "../railDrop";
import type { BrowserScope } from "./browserModel";

const UngroupedIcon = groupIcon("inbox");

interface Props {
  groups: GroupPresentation[];
  scope: BrowserScope;
  ungroupedCount: number;
  loadError: string | null;
  onScopeChange: (scope: BrowserScope) => void;
  onManage: () => void;
  onCreate: () => void;
  onRefresh: () => void;
  /** 网址卡片正在被拖动：分区项显示「可放置」态；只有分区吃网址卡片。 */
  dragActive: boolean;
  isDropTarget: (groupId: string | null) => boolean;
}

export default function BrowserGroupNavigation({
  groups, scope, ungroupedCount, loadError, onScopeChange, onManage, onCreate, onRefresh,
  dragActive, isDropTarget,
}: Props) {
  const { t } = useLocale();
  const isGroupScope = typeof scope === "object";
  const currentGroupId = isGroupScope ? scope.groupId : null;
  return (
    <div className="browser-rail-groups">
      <div className="browser-rail-groups-head">
        <span>{t("browser.rail.groups")}</span>
        <button
          type="button"
          className="icon-btn sm"
          aria-label={t("browser.rail.manage")}
          data-tip={t("browser.rail.manage")}
          onClick={onManage}
        >
          <Settings2 size={12} aria-hidden="true" />
        </button>
      </div>
      {loadError ? (
        <button
          type="button"
          className="browser-rail-error"
          onClick={onRefresh}
        >
          <AlertTriangle size={11} aria-hidden="true" /> {t("browser.retry")}
        </button>
      ) : null}
      <div className="browser-rail-group-list">
        {groups.map((group) => {
          const Icon = groupIcon(group.icon_key);
          const active = isGroupScope && currentGroupId === group.id;
          return (
            <button
              key={group.id}
              type="button"
              className={`browser-rail-group${active ? " is-active" : ""}${
                dragActive ? " is-drop-available" : ""
              }${isDropTarget(group.id) ? " is-drop-target" : ""}`}
              aria-pressed={active}
              aria-label={t("browser.group.viewAria", { name: group.name })}
              {...railDropAttrs("website-group", group.id)}
              onClick={() => onScopeChange({ kind: "group", groupId: group.id })}
              data-browser-group={group.id}
            >
              <span className={`browser-group-dot ${groupColorClass(group.color_token)}`}>
                <Icon size={12} aria-hidden="true" />
              </span>
              <span className="browser-rail-group-name" data-tip={group.name}>
                {group.name}
              </span>
              <em>{group.item_count}</em>
            </button>
          );
        })}
        {groups.length > 0 || ungroupedCount > 0 ? (
          <button
            type="button"
            className={`browser-rail-group${isGroupScope && currentGroupId === null ? " is-active" : ""}${
              dragActive ? " is-drop-available" : ""
            }${isDropTarget(null) ? " is-drop-target" : ""}`}
            aria-pressed={isGroupScope && currentGroupId === null}
            onClick={() => onScopeChange({ kind: "group", groupId: null })}
            {...railDropAttrs("website-group", RAIL_UNGROUPED_KEY)}
            data-browser-group={"none"}
          >
            <span className="browser-group-dot is-neutral">
              <UngroupedIcon size={12} aria-hidden="true" />
            </span>
            <span className="browser-rail-group-name">{t("browser.rail.ungrouped")}</span>
            <em>{ungroupedCount}</em>
          </button>
        ) : null}
      </div>
      <button
        type="button"
        className="browser-rail-create"
        onClick={onCreate}
      >
        <Plus size={13} aria-hidden="true" /> {t("browser.createGroup")}
      </button>
    </div>
  );
}
