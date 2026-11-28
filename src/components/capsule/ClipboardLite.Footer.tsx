//! 从 `ClipboardLite.tsx` 拆出：面板底栏（上限说明 + 进入完整剪贴板页入口）。
//!
//! 纯展示 + 回调；不订阅 store、不发起 IPC。

import { useLocale } from "../../hooks/useLocale";
import { CLIPBOARD_LITE_LIMIT } from "../../store/useClipboardStore";

interface ClipboardLiteFooterProps {
  onOpenFull: () => void;
}

export default function ClipboardLiteFooter({ onOpenFull }: ClipboardLiteFooterProps) {
  const { t } = useLocale();

  return (
    <div className="cap-foot">
      <span className="cap-foot-note">
        {t("capsule.clipboard.footNote", { limit: CLIPBOARD_LITE_LIMIT })}
      </span>
      <button type="button" className="cap-link" onClick={onOpenFull}>
        {t("capsule.clipboard.openFullShort")}
      </button>
    </div>
  );
}
