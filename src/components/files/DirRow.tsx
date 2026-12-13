//! 目录行：整行打开，固定按钮是独立的键盘焦点。

import type { ReactNode } from "react";
import { FolderOpen, Pin, PinOff } from "lucide-react";
import { useLocale } from "../../hooks/useLocale";
import { basename } from "../../lib/filesWorkspace/pathUtils";

/** 目录行：整行打开，固定按钮是独立的键盘焦点。 */
export default function DirRow({
  path,
  name,
  pinned,
  detail,
  detailWrap = false,
  disabled = false,
  onOpen,
  onPin,
  trailing,
}: {
  path: string;
  name?: string;
  pinned: boolean;
  detail?: string;
  detailWrap?: boolean;
  disabled?: boolean;
  onOpen: () => void;
  onPin?: () => void;
  trailing?: ReactNode;
}) {
  const { t } = useLocale();
  return (
    <div className="fw-dir-row">
      <button
        type="button"
        className={`fw-dir-row-main${detailWrap ? " fw-dir-row-main-wrap" : ""}`}
        title={detail ? (path ? `${path} · ${detail}` : detail) : path}
        disabled={disabled}
        onClick={onOpen}
      >
        <FolderOpen size={13} aria-hidden="true" />
        {detailWrap ? (
          <span className="fw-dir-row-line">
            <span className="fw-dir-row-name">{name || basename(path) || path}</span>
            {path && <span className="fw-dir-row-path">{path}</span>}
          </span>
        ) : (
          <>
            <span className="fw-dir-row-name">{name || basename(path) || path}</span>
            {path && <span className="fw-dir-row-path">{path}</span>}
          </>
        )}
        {detail && <span className="fw-dir-row-detail">{detail}</span>}
      </button>
      {onPin && !disabled && (
        <button
          type="button"
          className="fw-icon-btn fw-dir-row-pin"
          aria-label={pinned ? t("fw.pane.unpinDir") : t("fw.pane.pinDir")}
          data-tip={pinned ? t("fw.pane.unpinDir") : t("fw.pane.pinDir")}
          onClick={onPin}
        >
          {pinned ? <PinOff size={12} aria-hidden="true" /> : <Pin size={12} aria-hidden="true" />}
        </button>
      )}
      {trailing}
    </div>
  );
}
