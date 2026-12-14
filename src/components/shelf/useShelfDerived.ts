/**
 * 暂存架的轻量派生与快捷入口：筛选计数、清空筛选、复制文件、收藏、移动到分组。
 *
 * 都是「读当前页/当前选择 → 调一个 store 动作」，没有自己的状态；抽出来是为了让
 * 渲染树拿到的是一组现成值，而不是在 JSX 里再算一遍。
 */
import { useUiStore } from "../../store/useUiStore";
import { errorMessage } from "../../lib/errors";
import type { ShelfItem } from "../../lib/contracts/models";
import type { Dispatch, SetStateAction } from "react";
import type { ShelfDependencies } from "./shelfDependencyTypes";

type UiState = ReturnType<typeof useUiStore.getState>;
type StoreState = ReturnType<ShelfDependencies["store"]["getState"]>;

export interface ShelfDerivedDeps {
  filter: StoreState["filter"];
  setFilter: StoreState["setFilter"];
  items: ShelfItem[];
  total: number;
  stats: StoreState["stats"];
  selectedIds: string[];
  moveToGroup: StoreState["moveToGroup"];
  updateItem: StoreState["updateItem"];
  showToast: UiState["showToast"];
  /** 翻译函数：键是字面量联合，这里按调用点收敛成宽签名。 */
  t: unknown;
  setSearchDraft: Dispatch<SetStateAction<string>>;
  dependencies: ShelfDependencies;
}

export function useShelfDerived(input: ShelfDerivedDeps) {
  const { filter, setFilter, items, total, stats, selectedIds, moveToGroup, updateItem, showToast, setSearchDraft, dependencies } = input;
  const t = input.t as (key: string, vars?: Record<string, string | number>) => string;

  const hasFilters =
    filter.search.trim() !== "" ||
    filter.kind !== "all" ||
    filter.group_id !== "all" ||
    filter.favorite_only;
  const filterCount =
    (filter.kind !== "all" ? 1 : 0) +
    (filter.group_id !== "all" ? 1 : 0) +
    (filter.favorite_only ? 1 : 0);
  const shelfHasItems = (stats?.total ?? 0) > 0;
  const filteredEmpty = shelfHasItems && total === 0 && items.length === 0;
  const clearFilters = () => {
    setSearchDraft("");
    void setFilter({ search: "", kind: "all", group_id: "all", favorite_only: false });
  };

  const copyFilesOf = (ids: string[]) => {
    dependencies.files
      .copyFiles(ids)
      .then(() => showToast("文件已复制，可在资源管理器粘贴", { kind: "success" }))
      .catch((e) => showToast(`复制所选文件失败：${errorMessage(e)}`, { kind: "error" }));
  };

  const copySelectedFiles = () => copyFilesOf(selectedIds);

  /** 批量收藏（或取消收藏）：逐项收集结果，部分失败明确报告。 */
  const favoriteItems = (ids: readonly string[], favorite = true) => {
    if (ids.length === 0) return;
    void (async () => {
      // 逐项结果单独收集：批量部分失败不能整体丢弃或一律报成功。
      const results = await Promise.all(
        ids.map((id) =>
          updateItem(id, { favorite }).then(
            () => true,
            () => false,
          ),
        ),
      );
      const failed = results.filter((ok) => !ok).length;
      const done = ids.length - failed;
      if (failed === 0) showToast(favorite ? "已收藏所选" : "已取消收藏", { kind: "success" });
      else if (done === 0) showToast("更新收藏失败，请稍后重试", { kind: "error" });
      else showToast(`已更新 ${done} 项，${failed} 项失败`, { kind: "warning" });
    })();
  };

  const favoriteSelected = () => favoriteItems(selectedIds);

  const moveSelectedToGroup = (groupId: string) => {
    moveToGroup(selectedIds, groupId)
      .then((report) => {
        if (report.rejected.length > 0) {
          showToast(t("shelf.group.folderRejected", { count: report.rejected.length }), {
            kind: "warning",
          });
        } else {
          showToast("已移动", { kind: "success" });
        }
      })
      .catch((e) => showToast(`移动分组失败：${errorMessage(e)}`, { kind: "error" }));
  };

  /** 右键菜单项：只列与当前集合相关的动作；不适用项禁用并说明。 */

  return {
    hasFilters,
    filterCount,
    shelfHasItems,
    filteredEmpty,
    clearFilters,
    copyFilesOf,
    copySelectedFiles,
    favoriteItems,
    favoriteSelected,
    moveSelectedToGroup,
  };
}
