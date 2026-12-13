//! 检查器底部快捷操作：打开、定位、复制路径，以及目录固定 / 文件转暂存架。

import { ClipboardCopy, ExternalLink, FolderSearch, Pin, PinOff, Send } from "lucide-react";
import { useLocale } from "../../../hooks/useLocale";

interface Props {
  isDir: boolean;
  pinned: boolean;
  onOpen: () => void;
  onReveal: () => void;
  onCopyPath: () => void;
  onTogglePin: () => void;
  onToShelf: () => void;
}

export default function PreviewPaneActions(props: Props) {
  const { isDir, pinned, onOpen, onReveal, onCopyPath, onTogglePin, onToShelf } = props;
  const { t } = useLocale();

  return (
    <footer className="fw-preview-pane-actions">
      <button
        type="button"
        className="btn sm"
        onClick={onOpen}
        data-tip={t("fw.inspector.open")}
      >
        <ExternalLink size={12} aria-hidden="true" />
        {t("fw.inspector.open")}
      </button>
      <button
        type="button"
        className="btn sm"
        onClick={onReveal}
        data-tip={t("fw.inspector.reveal")}
      >
        <FolderSearch size={12} aria-hidden="true" />
        {t("fw.inspector.reveal")}
      </button>
      <button
        type="button"
        className="btn sm"
        onClick={onCopyPath}
        data-tip={t("fw.inspector.copyPath")}
      >
        <ClipboardCopy size={12} aria-hidden="true" />
        {t("fw.inspector.copyPath")}
      </button>
      {isDir ? (
        <button
          type="button"
          className="btn sm"
          aria-pressed={pinned}
        onClick={onTogglePin}
          data-tip={pinned ? t("fw.inspector.unpin") : t("fw.inspector.pin")}
        >
          {pinned ? <PinOff size={12} aria-hidden="true" /> : <Pin size={12} aria-hidden="true" />}
          {pinned ? t("fw.inspector.unpin") : t("fw.inspector.pin")}
        </button>
      ) : (
        <button
          type="button"
          className="btn sm"
          onClick={onToShelf}
          data-tip={t("fw.inspector.toShelf")}
        >
          <Send size={12} aria-hidden="true" />
          {t("fw.inspector.toShelf")}
        </button>
      )}
    </footer>
  );
}
