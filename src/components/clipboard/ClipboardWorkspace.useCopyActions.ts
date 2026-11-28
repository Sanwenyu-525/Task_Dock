//! 从 ClipboardWorkspace.useActions 拆出：读取/复制类业务动作。
//!
//! 职责：单条复制、条目置顶/收藏、分组复制（富文本/文件）、分组置顶/收藏、
//! 打开链接、定位本地文件。删除/清空/建组/合并/批量/关联/暂停等管理类动作
//! 见 ClipboardWorkspace.useManageActions。忙态由父级 manage hook 持有并经 setBusy 注入。

import {
  clipboardCopyGroupFiles,
  clipboardCopyGroupRich,
  clipboardCopyItem,
  clipboardOpenUrl,
  clipboardRevealLocalPath,
  clipboardToggleGroup,
  clipboardToggleItem,
  type ClipboardGroup,
  type ClipboardItem,
} from "../../lib/bridge";
import { errorMessage } from "../../lib/errors";
import { objectHint } from "../../lib/clipboardUi";
import { useClipboardStore, type ClipboardFilters } from "../../store/useClipboardStore";
import { reportCopy, type CopyReportToast } from "./ClipboardWorkspace.copyReport";

interface UseCopyActionsOptions {
  showToast: CopyReportToast;
  filters: ClipboardFilters;
  patchItem: (item: ClipboardItem) => void;
  patchGroup: (group: ClipboardGroup) => void;
  load: (opts?: { append?: boolean; silent?: boolean }) => Promise<void>;
  setBusy: (busy: string | null) => void;
}

export function useCopyActions({
  showToast,
  filters,
  patchItem,
  patchGroup,
  load,
  setBusy,
}: UseCopyActionsOptions) {
  async function onCopyItem(item: ClipboardItem) {
    try {
      const r = await clipboardCopyItem(item.id);
      reportCopy(r, showToast);
      // 复制不改变排序：只就地更新使用次数，避免整表刷新导致分页丢失或滚动跳顶。
      // 统计没落库时不能显示次数（否则 UI 与数据库永久不一致）。
      if (r.stats_recorded !== false) useClipboardStore.getState().bumpItemCopy(item.id);
    } catch (e) {
      showToast(`复制失败：${errorMessage(e)}`, { kind: "error" });
    }
  }

  async function onToggleItem(item: ClipboardItem, flag: "favorite" | "pinned") {
    try {
      const updated = await clipboardToggleItem(item.id, flag);
      // 后端返回最新实体：图标就地翻转，不必等整表刷新才确认操作生效
      patchItem(updated);
      const hint = objectHint(item);
      if (flag === "favorite") {
        showToast(
          updated.favorite
            ? `已收藏「${hint}」`
            : filters.favorite
              // 只看收藏下取消收藏会让它离开当前列表：说清是退出筛选，不是删除
              ? `已取消收藏「${hint}」，退出「只看收藏」列表，内容仍保留在历史中`
              : `已取消收藏「${hint}」，内容仍保留在历史中`,
          { kind: "success" },
        );
      } else {
        showToast(
          updated.pinned
            ? `已置顶「${hint}」，将排到列表前面`
            : `已取消置顶「${hint}」，按时间回到原位`,
          { kind: "success" },
        );
      }
      // 置顶会改变排序，仍需静默刷新拿到新的顺序
      void load({ silent: true });
    } catch (e) {
      showToast(`更新剪贴板项收藏/置顶失败：${errorMessage(e)}`, { kind: "error" });
    }
  }

  /** 链接条目：显式用户操作才访问网络（后端二次校验只允许 http/https）。 */
  async function onOpenUrlItem(item: ClipboardItem) {
    try {
      await clipboardOpenUrl(item.id);
      showToast("已在浏览器中打开链接", { kind: "success" });
    } catch (e) {
      showToast(`打开链接失败：${errorMessage(e)}`, { kind: "error" });
    }
  }

  /** 文件条目：在资源管理器中定位（不打开内容，只定位路径）。 */
  async function onRevealLocalFile(path: string) {
    try {
      await clipboardRevealLocalPath(path);
    } catch (e) {
      showToast(`定位文件失败：${errorMessage(e)}`, { kind: "error" });
    }
  }

  async function onCopyGroup(group: ClipboardGroup, mode: "rich" | "files") {
    setBusy(`${mode}-${group.id}`);
    try {
      const r = mode === "rich"
        ? await clipboardCopyGroupRich(group.id)
        : await clipboardCopyGroupFiles(group.id);
      reportCopy(r, showToast);
    } catch (e) {
      showToast(`复制失败：${errorMessage(e)}`, { kind: "error" });
    } finally {
      setBusy(null);
    }
  }

  async function onToggleGroup(group: ClipboardGroup, flag: "favorite" | "pinned") {
    try {
      const updated = await clipboardToggleGroup(group.id, flag);
      patchGroup(updated);
      const action = flag === "favorite"
        ? updated.favorite ? "已收藏" : "已取消收藏"
        : updated.pinned ? "已置顶" : "已取消置顶";
      showToast(`${action}分组「${group.name}」`, { kind: "success" });
      void load({ silent: true });
    } catch (e) {
      showToast(`更新分组收藏/置顶失败：${errorMessage(e)}`, { kind: "error" });
    }
  }

  return {
    onCopyItem,
    onToggleItem,
    onOpenUrlItem,
    onRevealLocalFile,
    onCopyGroup,
    onToggleGroup,
  };
}
