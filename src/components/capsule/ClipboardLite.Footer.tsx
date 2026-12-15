//! 从 `ClipboardLite.tsx` 拆出：面板底栏（上限说明 + 进入完整剪贴板页入口）。
//!
//! 纯展示 + 回调；不订阅 store、不发起 IPC。

import { useLocale } from "../../hooks/useLocale";
import { CLIPBOARD_LITE_LIMIT } from "../../store/useClipboardStore";

interface ClipboardLiteFooterProps {
  onOpenFull: () => void;
  /** 临时内联提示（复制/收藏/置顶/删除的结果）；空则显示固定说明 */
  notice?: string | null;
}

export default function ClipboardLiteFooter({ onOpenFull, notice }: ClipboardLiteFooterProps) {
  const { t } = useLocale();

  return (
    <div className="cap-foot">
      <span className="cap-foot-note" role={notice ? "status" : undefined}>
        {notice ?? t("capsule.clipboard.footNote", { limit: CLIPBOARD_LITE_LIMIT })}
      </span>
      <button type="button" className="cap-link" onClick={onOpenFull}>
        {t("capsule.clipboard.openFullShort")}
      </button>
    </div>
  );
}
