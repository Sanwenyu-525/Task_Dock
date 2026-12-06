//! 从 `ClipboardLite.tsx` 拆出：条目 / 分组复制动作、失败归类提示与部分成功文案。
//!
//! 只复用既有 bridge 复制命令与 store toast；不维护复制队列，不刷新列表顺序。

import { useClipboardStore } from "../../store/useClipboardStore";
import { useUiStore } from "../../store/useUiStore";
import { useLocale } from "../../hooks/useLocale";
import {
  clipboardCopyGroupFiles,
  clipboardCopyGroupRich,
  clipboardCopyItem,
  type ClipboardGroup,
  type CopyReport,
} from "../../lib/bridge";
import { groupFamily } from "../../lib/clipboardUi";
import { normalizeError } from "../../lib/errors";

function copyGroupPayload(group: ClipboardGroup) {
  return groupFamily(group) === "image"
    ? clipboardCopyGroupFiles(group.id)
    : clipboardCopyGroupRich(group.id);
}

export function useCopyActions(setCopied: (id: string) => void) {
  const { t } = useLocale();
  const showToast = useUiStore((s) => s.showToast);
  const loadLite = useClipboardStore((s) => s.loadLite);

  /** 复制失败按原因提示：条目不存在（列表需刷新）/ 剪贴板被占用 / 写入失败。 */
  const reportCopyFailure = (e: unknown, what: string) => {
    const err = normalizeError(e);
    if (err.code === "NOT_FOUND") {
      showToast(t("capsule.clipboard.notFoundRefresh", { what }), {
        kind: "error",
        code: err.code,
      });
      void loadLite(undefined, { force: true });
      return;
    }
    if (/占用/.test(err.message)) {
      showToast(t("capsule.clipboard.clipboardBusy"), { kind: "error", code: err.code });
      return;
    }
    showToast(t("capsule.clipboard.copyFailed", { what, message: err.message }), {
      kind: "error",
      code: err.code,
    });
  };

  /**
   * 剪贴板写入成功但统计/降级项未完成时给出「部分成功」提示。
   * 写入本身已成功，因此绝不能回退成「复制失败」。
   */
  const copyPartialText = (r: CopyReport): string | null => {
    const partial = r.warnings.length > 0 || r.stats_recorded === false;
    if (!partial) return null;
    const detail = [
      ...(r.stats_recorded === false ? [t("capsule.clipboard.statsMiss")] : []),
      ...r.warnings,
    ].join("；");
    return detail
      ? t("capsule.clipboard.copyPartialDetail", { detail })
      : t("capsule.clipboard.copyPartial");
  };

  const copyItem = async (id: string) => {
    try {
      const r = await clipboardCopyItem(id);
      setCopied(id); // 写入成功才显示勾选反馈；统计失败不影响勾选
      const partial = copyPartialText(r);
      if (partial) showToast(partial, { kind: "info" });
    } catch (e) {
      reportCopyFailure(e, t("capsule.clipboard.whatItem"));
    }
  };

  const copyGroup = async (group: ClipboardGroup) => {
    try {
      const r = await copyGroupPayload(group);
      setCopied(group.id);
      const partial = copyPartialText(r);
      if (partial) showToast(partial, { kind: "info" });
    } catch (e) {
      reportCopyFailure(e, t("capsule.clipboard.whatGroup"));
    }
  };

  /** 二级视图里的复制：不复用列表勾选态，改为一次性 toast 反馈。 */
  const copyDetailItem = async (id: string, what: string): Promise<boolean> => {
    try {
      const r = await clipboardCopyItem(id);
      const partial = copyPartialText(r);
      showToast(partial ?? t("capsule.clipboard.copiedWhat", { what }), {
        kind: partial ? "info" : "success",
      });
      return true;
    } catch (e) {
      reportCopyFailure(e, t("capsule.clipboard.whatItem"));
      return false;
    }
  };

  const copyDetailGroup = async (group: ClipboardGroup): Promise<boolean> => {
    try {
      const r = await copyGroupPayload(group);
      const partial = copyPartialText(r);
      showToast(
        partial ?? t("capsule.clipboard.copiedWhat", { what: t("capsule.clipboard.whatGroup") }),
        {
          kind: partial ? "info" : "success",
        },
      );
      return true;
    } catch (e) {
      reportCopyFailure(e, t("capsule.clipboard.whatGroup"));
      return false;
    }
  };

  return { copyItem, copyGroup, copyDetailItem, copyDetailGroup };
}
