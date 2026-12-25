//! 首页「添加目录 / 移除目录」按钮组（从 FilesLite 拆出，保持主文件不再膨胀）。
//!
//! 只承载按钮外观、无障碍名与提示文案；增删落库逻辑在 `services/filesWorkspace/homeDirs` 内核。
//! 两个按钮都用 `data-tip`（交互控件既定约定），不写 `title`。

import { FolderPlus, Trash2 } from "lucide-react";
import { useLocale } from "../../hooks/useLocale";

interface HomeAddButtonProps {
  busy: boolean;
  onAdd: () => void;
}

/** 首页头部「新增目录」带文字按钮：0 条目录时也常驻可见，文案不写「加入收藏」。 */
export function HomeAddButton({ busy, onAdd }: HomeAddButtonProps) {
  const { t } = useLocale();
  return (
    <button
      type="button"
      className="cap-mini cap-fs-adddir"
      aria-label={t("capsule.files.addDirAria")}
      data-tip={t("capsule.files.addDirTip")}
      data-tip-placement="left"
      disabled={busy}
      onClick={onAdd}
    >
      <FolderPlus size={13} strokeWidth={1.9} aria-hidden="true" />
      {t("capsule.files.addDirLabel")}
    </button>
  );
}

interface HomeRemoveButtonProps {
  /** 首页目录（home）还是仅最近列表（recent）里的行。 */
  kind: "home" | "recent";
  name: string;
  disabled: boolean;
  onRemove: () => void;
}

/** 首页行尾「从列表移除」按钮：只摘除列表数据，不碰磁盘。 */
export function HomeRemoveButton({ kind, name, disabled, onRemove }: HomeRemoveButtonProps) {
  const { t } = useLocale();
  const isHome = kind === "home";
  return (
    <button
      type="button"
      className="cap-mini is-icon cap-fs-trail"
      aria-label={t(
        isHome ? "capsule.files.removeHomeAria" : "capsule.files.removeRecentAria",
        { name },
      )}
      data-tip={t(
        isHome ? "capsule.files.removeHomeTip" : "capsule.files.removeRecentTip",
      )}
      data-tip-placement="left"
      disabled={disabled}
      onClick={onRemove}
    >
      <Trash2 size={13} strokeWidth={1.9} aria-hidden="true" />
    </button>
  );
}
