// 回收站的选择提示条与右键菜单。
//
// 这两块都只读「当前选中集」与「这一行的落点」，与列表虚拟化、分页缓存无关，
// 单独成层后视图的 JSX 只剩工具条、列表、详情三段接线。
import type { UseLocaleResult } from "../../hooks/useLocale";

import RecycleFreeMenu from "./RecycleFreeMenu";

export interface RecycleContextLayerProps {
  selectedIds: Set<string>;
  restorableIds: string[];
  selectedAllAnomaly: boolean;
  actionsBusy: boolean;
  ctxMenu: { x: number; y: number; id: string } | null;
  t: UseLocaleResult["t"];
  onClearSelection: () => void;
  onCloseMenu: () => void;
  onRestore: (ids: string[]) => void;
  onPurge: (ids: string[]) => void;
}

export default function RecycleContextLayer({
  selectedIds,
  restorableIds,
  selectedAllAnomaly,
  actionsBusy,
  ctxMenu,
  t,
  onClearSelection,
  onCloseMenu,
  onRestore,
  onPurge,
}: RecycleContextLayerProps) {
  return (
    <>
      {selectedIds.size > 0 && (
        <div className="rc-selection-bar" role="status">
          <span>{t("fw.recycle.selected", { count: selectedIds.size })}</span>
          <button type="button" className="btn sm" onClick={onClearSelection}>
            {t("fw.recycle.clearSelection")}
          </button>
        </div>
      )}

      {ctxMenu && (
        <RecycleFreeMenu
          x={ctxMenu.x}
          y={ctxMenu.y}
          menuLabel={t("fw.recycle.menuLabel")}
          onClose={onCloseMenu}
          items={[
            {
              key: "restore",
              label: t("fw.recycle.restore"),
              disabled: actionsBusy || restorableIds.length === 0,
              onSelect: () => onRestore(restorableIds),
            },
            {
              key: "purge",
              label: selectedAllAnomaly ? t("fw.recycle.purgeIndexOnly") : t("fw.recycle.purge"),
              disabled: actionsBusy,
              danger: true,
              onSelect: () => onPurge([...selectedIds]),
            },
          ]}
        />
      )}
    </>
  );
}
